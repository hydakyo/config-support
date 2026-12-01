import type { DeviceCatalogEntry, Issue } from "./model.ts";
import type { SwitchVlan } from "./platform.ts";
import { nxosBlock, nxosRows, nxosSviLimit, nxosSwitchport } from "./platforms/nxos.ts";
import { portNameMap, resolvePortSelection } from "./portRange.ts";
import { integerInRange, parseCidr, type ParsedAddress } from "./validator.ts";
import { supportsVpc, vpcDataPorts, vpcKeepalivePair, vpcLinks, vpcMaxDownstreamGroups, vpcMaxPeerMembers, type VpcLinkSelection } from "./vpcCatalog.ts";

interface VpcDownstreamInput extends VpcLinkSelection {
  vlans: string;
  primaryPorts: string;
  secondaryPorts: string;
  lags: string;
  gateways: string;
  keepalivePrimary: string;
  domainId: string;
  stpRoot: boolean;
}

interface VpcDownstreamOutput {
  issues: Issue[];
  primary: string;
  secondary: string;
  vlans: SwitchVlan[];
  lagIds: Set<string>;
  usedPrimaryPorts: Set<string>;
  usedSecondaryPorts: Set<string>;
}

const maxRpvstPhysical = 48000;
const maxRpvstLogical = 22000;

function vlanListChunks(ids: Iterable<string>): string[] {
  const sorted = Array.from(ids, Number).sort((left, right) => left - right);
  const chunks: string[] = [];
  // Leave room for the command prefix, even for sparse lists close to the VLAN limit.
  const maxListLength = 200;
  let chunk = "";
  for (let index = 0; index < sorted.length; index++) {
    const first = sorted[index];
    let last = first;
    while (sorted[index + 1] === last + 1) last = sorted[++index];
    const item = first === last ? String(first) : `${first}-${last}`;
    if (chunk.length + item.length + 1 > maxListLength) {
      chunks.push(chunk);
      chunk = "";
    }
    chunk = chunk ? `${chunk},${item}` : item;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

const descriptionCommands = (text: string) => text ? [` description ${text}`] : [];
const validDescription = (text: string) => /^[A-Za-z0-9_. -]{0,64}(?![\s\S])/.test(text);
const overlaps = (a: ParsedAddress, b: ParsedAddress) => a.first <= b.last && b.first <= a.last;

function peerPlan(role: "Peer A" | "Peer B") {
  return {
    role,
    commands: [] as string[],
    sviCommands: [] as string[],
    enablePorts: [] as string[],
    used: new Set<string>(),
    physicalVlanPorts: 0,
    logicalVlanPorts: 0,
  };
}

export function renderVpcDownstream(device: DeviceCatalogEntry, values: VpcDownstreamInput): VpcDownstreamOutput {
  const issues: Issue[] = [];
  const vlans = new Map<string, string>();
  const names = new Set(["default"]);
  const lagIds = new Set<string>();
  const primary = peerPlan("Peer A");
  const secondary = peerPlan("Peer B");
  const peers = [primary, secondary];
  const shared: string[] = [];

  function finish(): VpcDownstreamOutput {
    const valid = !issues.some(({ severity }) => severity === "error");
    function cli(peer: ReturnType<typeof peerPlan>) {
      const lines = [...shared, ...peer.commands, ...peer.sviCommands,
        ...peer.enablePorts.flatMap((port) => [`interface ${port}`, " no shutdown", " exit"])];
      return valid && lines.length ? nxosBlock(`vPC · ${peer.role}`, lines).cli : "";
    }
    return {
      issues, primary: cli(primary), secondary: cli(secondary),
      vlans: [...vlans].map(([id, name]) => ({ id, name })), lagIds,
      usedPrimaryPorts: primary.used, usedSecondaryPorts: secondary.used,
    };
  }

  const maxSvis = nxosSviLimit(device);
  if (!supportsVpc(device) || maxSvis === undefined) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error", message: "Model hoặc phiên bản NX-OS chưa có profile vPC." });
    return finish();
  }
  const maxGateways = maxSvis - 1;

  type DesignField = "vlans" | "lags" | "primaryPorts" | "secondaryPorts" | "gateways" | "domainId";
  function report(field: DesignField, message: string, line?: number) {
    issues.push({ path: `deployment.${field}`, section: "interfaces", severity: "error",
      message: line === undefined ? message : `Dòng ${line}: ${message}`, ...(line === undefined ? {} : { line }) });
  }
  function rows(field: Exclude<DesignField, "domainId">) {
    return nxosRows(values[field], field, (_, message, line) => report(field, message, line));
  }

  for (const { row, values: [id, name, ...rest] } of rows("vlans")) {
    if (rest.length || !integerInRange(id, 2, 3967) || !/^[A-Za-z0-9]{1,32}$/.test(name ?? "")) {
      report("vlans", "Nhập VLAN 2–3967 và tên gồm 1–32 ký tự chữ hoặc số ASCII.", row);
    } else if (vlans.has(id) || names.has(name.toLowerCase())) {
      report("vlans", "ID hoặc tên VLAN bị trùng hoặc dành riêng.", row);
    } else {
      vlans.set(id, name);
      names.add(name.toLowerCase());
    }
  }

  const portNames = portNameMap(device.ports);
  const links = vpcLinks(values, device);
  const vpcPeerLinkId = links.id;
  const maxLagGroups = vpcMaxDownstreamGroups(device);
  const dataPorts = ([0, 1] as const).map((index) => new Map(vpcDataPorts(device, values, index).map((port) => [port.name, port])));
  function choosePorts(selection: string, peer: ReturnType<typeof peerPlan>, field: DesignField, line: number) {
    const selected = resolvePortSelection(selection, portNames, device.os);
    if (typeof selected === "string") {
      report(field, `${peer.role} · ${selected}`, line);
      return;
    }
    const index = peer === primary ? 0 : 1;
    const { keepalivePort, linkPorts } = links.peers[index];
    for (const port of selected.names) {
      if (!dataPorts[index].has(port)) {
        const role = port === keepalivePort ? "keepalive" : linkPorts.includes(port) ? "peer-link" : "quản trị";
        report(field, `${peer.role} · Cổng ${port} dành cho ${role}.`, line);
        return;
      }
      if (peer.used.has(port)) {
        report(field, `${peer.role} · Cổng ${port} đã được gán ở dòng khác hoặc trong LACP.`, line);
        return;
      }
    }
    return selected.names;
  }

  function membership(mode: string, ids: string, native: string) {
    const config = nxosSwitchport(mode, ids, native, vlans);
    if (!config || mode !== "trunk") return config;
    const allowed = vlanListChunks(ids.split("+"));
    return { vlanCount: config.vlanCount, lines: [...config.lines.slice(0, -1), " switchport trunk allowed vlan none",
      ...allowed.map((chunk) => ` switchport trunk allowed vlan add ${chunk}`)] };
  }

  for (const { row, values: fields } of rows("lags")) {
    const [id, lacpMode, portsPrimary, portsSecondary, l2Mode, ids, native = "", description = ""] = fields;
    const mode = /^(active|passive)(?:\/(non-nexus))?$/.exec(lacpMode);
    if (fields.length < 6 || fields.length > 8 || !integerInRange(id, 1, 4096) || !mode) {
      report("lags", "Nhập ID 1–4096, active/passive, cổng của hai peer, rồi mode access/trunk và VLAN. Với switch phía dưới ngoài dòng Cisco Nexus, dùng active/non-nexus hoặc passive/non-nexus.", row);
      continue;
    }
    if (id === vpcPeerLinkId || lagIds.has(id)) {
      report("lags", id === vpcPeerLinkId ? `Port-channel ${id} dành cho peer-link.` : `ID vPC ${id} bị trùng.`, row);
      continue;
    }
    const config = membership(l2Mode, ids, native);
    if (!config || !validDescription(description)) {
      report("lags", "Chọn VLAN đã khai báo, native nằm trong allowed nếu dùng trunk và mô tả ASCII tối đa 64 ký tự.", row);
      continue;
    }
    const first = choosePorts(portsPrimary, primary, "lags", row);
    const second = choosePorts(portsSecondary, secondary, "lags", row);
    if (!first || !second) continue;
    if (first.length !== second.length || first.length > vpcMaxPeerMembers) {
      report("lags", `Chọn cùng số lượng cổng trên hai peer, từ 1–${vpcMaxPeerMembers} cổng mỗi bên.`, row);
      continue;
    }
    const members = [...first.map((port) => dataPorts[0].get(port)), ...second.map((port) => dataPorts[1].get(port))];
    if (members.some((port) => !port?.lacp) || new Set(members.map((port) => port?.media)).size !== 1) {
      report("lags", "Dùng cổng LACP cùng loại media trên hai peer. Đối chiếu tốc độ thực tế trước khi nối.", row);
      continue;
    }
    if (maxLagGroups !== undefined && lagIds.size >= maxLagGroups) {
      report("lags", `${device.model} với NX-OS ${device.version} hỗ trợ tối đa ${maxLagGroups} nhóm vPC phía dưới theo giới hạn đã đối chiếu.`, row);
      continue;
    }
    lagIds.add(id);
    const portChannel = `port-channel ${id}`;
    for (const [peer, ports] of [[primary, first], [secondary, second]] as const) {
      peer.physicalVlanPorts += config.vlanCount * ports.length;
      peer.logicalVlanPorts += config.vlanCount;
      peer.commands.push(`interface ${portChannel}`, " shutdown", ...descriptionCommands(description), ...config.lines, " exit");
      peer.enablePorts.push(portChannel, ...ports);
      for (const port of ports) {
        peer.used.add(port);
        peer.commands.push(`interface ${port}`, " shutdown", ...config.lines, ` channel-group ${id} mode ${mode[1]}`, " exit");
      }
      peer.commands.push(`interface ${portChannel}`, ...(mode[2] ? [" no lacp graceful-convergence"] : []), ` vpc ${id}`, " exit");
    }
  }

  for (const [field, peer] of [["primaryPorts", primary], ["secondaryPorts", secondary]] as const) {
    for (const { row, values: fields } of rows(field)) {
      const [selection, mode, ids = "", native = "", description = ""] = fields;
      const shutdown = mode === "shutdown" && fields.length === 2;
      const config = shutdown ? { lines: [], vlanCount: 1 } : membership(mode, ids, native);
      if (fields.length > 5 || !config || !validDescription(description)) {
        report(field, "Chọn access, trunk hoặc shutdown. Dùng VLAN đã khai báo và đưa native vào allowed với trunk.", row);
        continue;
      }
      const ports = choosePorts(selection, peer, field, row);
      if (!ports) continue;
      for (const port of ports) {
        peer.used.add(port);
        peer.physicalVlanPorts += config.vlanCount;
        peer.logicalVlanPorts += config.vlanCount;
        peer.commands.push(`interface ${port}`, " shutdown", ...descriptionCommands(description), ...config.lines, " exit");
        if (!shutdown) peer.enablePorts.push(port);
      }
    }
  }

  const keepalive = links.management ? undefined : vpcKeepalivePair(values.keepalivePrimary);
  const gatewayNetworks = new Map<string, ParsedAddress>();
  for (const { row, values: fields } of rows("gateways")) {
    const [id, addressPrimary, addressSecondary, vip] = fields;
    if (fields.length !== 4 || !vlans.has(id) || gatewayNetworks.has(id)) {
      report("gateways", "Mỗi VLAN đã khai báo dùng một dòng gồm ID, IPv4/CIDR của hai peer và IP ảo.", row);
      continue;
    }
    const prefix = addressPrimary.split("/")[1];
    const first = parseCidr(addressPrimary);
    const second = parseCidr(addressSecondary);
    const virtual = parseCidr(`${vip}/${prefix}`);
    if (!integerInRange(prefix, 1, 29) || !first || !second || !virtual || first.first !== second.first ||
        first.last !== second.last || first.first !== virtual.first || new Set([first.address, second.address, virtual.address]).size !== 3) {
      report("gateways", "Hai IP của peer và IP ảo phải là ba địa chỉ host khác nhau trong cùng subnet, cùng prefix tối đa /29.", row);
      continue;
    }
    const collision = [...gatewayNetworks].find(([, network]) => overlaps(network, first));
    if (collision || (keepalive && overlaps(keepalive, first))) {
      report("gateways", collision ? `Subnet chồng lấn VLAN ${collision[0]} trong VRF default.` : "Subnet chồng lấn đường keepalive.", row);
      continue;
    }
    if (gatewayNetworks.size >= maxGateways) {
      report("gateways", `Tối đa ${maxGateways} SVI HSRP trên mỗi peer khi dành một SVI cho VLAN 1.`, row);
      break;
    }
    gatewayNetworks.set(id, first);
    const svi = `vlan ${id}`;
    for (const [peer, address, priority] of [[primary, addressPrimary, 110], [secondary, addressSecondary, 100]] as const) {
      peer.sviCommands.push(`interface ${svi}`, ` ip address ${address}`, " no ip redirects", " hsrp version 2",
        ` hsrp ${id}`, `  priority ${priority}`, `  ip ${vip}`, "  exit", " exit");
      peer.enablePorts.push(svi);
    }
  }

  const linkVlanCount = vlans.size + 1;
  for (const [index, peer] of peers.entries()) {
    const unused = dataPorts[index].size - peer.used.size;
    if (peer.physicalVlanPorts + unused + links.peers[index].linkPorts.length * linkVlanCount > maxRpvstPhysical ||
        peer.logicalVlanPorts + unused + linkVlanCount > maxRpvstLogical) {
      report("vlans", `${peer.role} vượt giới hạn Rapid PVST+ khi tính cả peer-link và các cổng dữ liệu.`);
    }
  }
  for (const [id, name] of [...vlans].sort(([a], [b]) => Number(a) - Number(b))) {
    shared.push(`vlan ${id}`, ` name ${name}`, " exit");
  }
  const vlanChunks = vlanListChunks(vlans.keys());
  if (vlanChunks.length && integerInRange(vpcPeerLinkId, 1, 4096)) {
    shared.push(`interface port-channel ${vpcPeerLinkId}`, ...vlanChunks.map((ids) => ` switchport trunk allowed vlan add ${ids}`), " exit");
  }
  if (values.stpRoot === true) {
    primary.commands.unshift(...vlanChunks.map((ids) => `spanning-tree vlan ${ids} priority 4096`));
    secondary.commands.unshift(...vlanChunks.map((ids) => `spanning-tree vlan ${ids} priority 8192`));
  }
  if (gatewayNetworks.size) {
    if (!integerInRange(values.domainId, 1, 1000)) {
      report("domainId", "Nhập vPC Domain ID từ 1–1000 để cấu hình gateway.");
    } else {
      shared.push("feature interface-vlan", "feature hsrp", `vpc domain ${values.domainId}`, " peer-gateway", " ip arp synchronize", " exit");
    }
  }
  return finish();
}
