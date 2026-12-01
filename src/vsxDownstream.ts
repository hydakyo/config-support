import type { DeviceCatalogEntry, Issue } from "./model.ts";
import type { SwitchVlan } from "./platform.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "./portRange.ts";
import { integerInRange, parseCidr, type ParsedAddress } from "./validator.ts";
import {
  isLocallyAdministeredUnicastMac, vsxDataPorts, vsxLinks, vsxMaxLagId, vsxMaxPeerLagMembers, vsxProfile, type VsxLinkSelection,
} from "./vsxCatalog.ts";

interface VsxDownstreamInput extends VsxLinkSelection {
  vlans: string;
  lags: string;
  primaryPorts?: string;
  secondaryPorts?: string;
  activeGateways?: string;
  systemMac?: string;
  keepalivePrimary?: string;
}

interface VsxDownstreamOutput {
  issues: Issue[];
  primary: string;
  secondary: string;
  vlans: SwitchVlan[];
  lagIds: Set<string>;
  usedPrimaryPorts: Set<string>;
  usedSecondaryPorts: Set<string>;
}

export function renderVsxDownstream(device: DeviceCatalogEntry, values: VsxDownstreamInput): VsxDownstreamOutput {
  const issues: Issue[] = [];
  const vlans = new Map([["1", "Mặc định"]]);
  const vlanNames = new Set(["default_vlan_1"]);
  const vlanCommands: string[] = [];
  const primaryCommands: string[] = [];
  const secondaryCommands: string[] = [];
  const usedPrimaryPorts = new Set<string>();
  const usedSecondaryPorts = new Set<string>();
  const lagIds = new Set<string>();
  const portNames = portNameMap(device.ports);
  const links = vsxLinks(device, values);
  const dataPorts = ([0, 1] as const).map((side) => new Map(vsxDataPorts(device, values, side).map((port) => [port.name, port])));

  function finish(): VsxDownstreamOutput {
    const valid = !issues.some(({ severity }) => severity === "error");
    function cli(commands: string[]) {
      return valid && (vlanCommands.length || commands.length)
        ? ["configure terminal", ...vlanCommands, ...commands, "end", ""].join("\n") : "";
    }
    return {
      issues, primary: cli(primaryCommands), secondary: cli(secondaryCommands),
      vlans: [...vlans].map(([id, name]) => ({ id, name })), lagIds, usedPrimaryPorts, usedSecondaryPorts,
    };
  }

  const profile = vsxProfile(device);
  if (!profile) {
    issues.push({ path: "deployment.kind", section: "device", severity: "error", message: "Chọn model Aruba CX trong danh mục VSX và AOS-CX 10.16.1060." });
    return finish();
  }

  type DesignField = "vlans" | "lags" | "primaryPorts" | "secondaryPorts" | "activeGateways";

  function report(field: DesignField, message: string, line?: number, severity: Issue["severity"] = "error") {
    issues.push({
      path: `deployment.${field}`, section: "interfaces", severity,
      message: line === undefined ? message : `Dòng ${line}: ${message}`,
      ...(line === undefined ? {} : { line }),
    });
  }

  function rows(field: DesignField, parse: (tokens: string[], line: number) => void) {
    (values[field] ?? "").split(/\r?\n/).forEach((input, index) => {
      const line = index + 1;
      if (/[^\x09\x20-\x7e]/.test(input)) {
        report(field, "Dùng ký tự ASCII in được và một dòng cho mỗi mục.", line);
        return;
      }
      if (input.trim()) parse(splitPortRow(input.replace(/[ \t]*,[ \t]*/g, ",")), line);
    });
  }

  function switchport(tokens: string[], field: DesignField, line: number): string[] | undefined {
    const [mode, id, tag, allowed] = tokens;
    if (mode === "access" && tokens.length === 2 && vlans.has(id)) return [` vlan access ${id}`];
    if (mode === "trunk" && tokens.length === 4 && vlans.has(id) && (tag === "tagged" || tag === "untagged")) {
      const ids = allowed.split(",");
      if (ids.includes(id) && new Set(ids).size === ids.length && ids.every((vlan) => vlans.has(vlan))) {
        // AOS-CX can widen the list when the native VLAN changes, so apply allowed after native.
        return [` vlan trunk native ${id}${tag === "tagged" ? " tag" : ""}`, ` vlan trunk allowed ${allowed}`];
      }
    }
    report(field, "Chọn VLAN có trong thiết kế. Trunk cần native VLAN nằm trong danh sách allowed và mỗi VLAN chỉ xuất hiện một lần.", line);
  }

  function selectPorts(selection: string, used: Set<string>, field: DesignField, line: number, side: 0 | 1): string[] | undefined {
    const role = side === 0 ? "Primary" : "Secondary";
    const { isl, keepalivePort } = links.peers[side];
    const selected = resolvePortSelection(selection.replaceAll(",", "+"), portNames, device.os);
    if (typeof selected === "string") {
      report(field, `${role}: ${selected}`, line);
      return;
    }
    for (const port of selected.names) {
      if (!dataPorts[side].has(port)) {
        const use = port === keepalivePort ? "keepalive" : isl.includes(port) ? "ISL" : "quản trị";
        report(field, `${role}: Cổng ${port} dành cho ${use}.`, line);
        return;
      }
      if (used.has(port)) {
        report(field, `${role}: Cổng ${port} đã được chọn ở dòng khác hoặc trong LACP.`, line);
        return;
      }
    }
    return selected.names;
  }

  rows("vlans", (tokens, line) => {
    const [id, name] = tokens;
    if (tokens.length !== 2 || !integerInRange(id, 2, profile.maxVlanId) || !/^[A-Za-z0-9_-]{1,32}$/.test(name)) {
      report("vlans", `Nhập ID VLAN từ 2–${profile.maxVlanId} và tên 1–32 ký tự ASCII gồm chữ, số, gạch ngang hoặc gạch dưới.`, line);
      return;
    }
    if (vlans.has(id) || vlanNames.has(name.toLowerCase())) {
      report("vlans", "ID hoặc tên VLAN bị trùng.", line);
      return;
    }
    vlans.set(id, name);
    vlanNames.add(name.toLowerCase());
    vlanCommands.push(`vlan ${id}`, ` name ${name}`, " exit");
  });
  if (vlans.size > profile.maxVlans) report("vlans", `Model hỗ trợ tối đa ${profile.maxVlans} VLAN tính cả VLAN 1.`);

  rows("lags", ([id, mode, first, second, ...membership], line) => {
    if (!integerInRange(id, 1, vsxMaxLagId) || (mode !== "active" && mode !== "passive") || !first || !second) {
      report("lags", "Nhập ID từ 1–256, active/passive, danh sách cổng primary và secondary, rồi chọn access hoặc trunk.", line);
      return;
    }
    if (id === links.id || lagIds.has(id)) {
      report("lags", id === links.id ? `LAG ${id} dành cho ISL.` : `LAG ${id} bị trùng.`, line);
      return;
    }
    const primary = selectPorts(first, usedPrimaryPorts, "lags", line, 0);
    const secondary = selectPorts(second, usedSecondaryPorts, "lags", line, 1);
    if (!primary || !secondary) return;
    if (primary.length > vsxMaxPeerLagMembers || primary.length !== secondary.length) {
      report("lags", `Chọn cùng số lượng cổng trên hai peer, từ 1–${vsxMaxPeerLagMembers} cổng mỗi bên.`, line);
      return;
    }
    const members = [...primary.map((name) => dataPorts[0].get(name)), ...secondary.map((name) => dataPorts[1].get(name))];
    if (members.some((port) => !port?.lacp) || new Set(members.map((port) => port?.media)).size !== 1) {
      report("lags", "Chọn các cổng hỗ trợ LACP cùng loại media trên cả hai peer. Đối chiếu tốc độ thực tế trước khi kết nối.", line);
      return;
    }
    const config = switchport(membership, "lags", line);
    if (!config) return;
    lagIds.add(id);
    const lag = [`interface lag ${id} multi-chassis`, " no routing", ...config, ` lacp mode ${mode}`, " no shutdown", " exit"];
    function addMembers(commands: string[], used: Set<string>, ports: string[]) {
      commands.push(...lag);
      for (const port of ports) {
        used.add(port);
        commands.push(`interface ${port}`, ` lag ${id}`, " no shutdown", " exit");
      }
    }
    addMembers(primaryCommands, usedPrimaryPorts, primary);
    addMembers(secondaryCommands, usedSecondaryPorts, secondary);
  });
  if (profile.maxDownstreamLags !== undefined && lagIds.size > profile.maxDownstreamLags) {
    report("lags", `Tối đa ${profile.maxDownstreamLags} nhóm LAG hai chassis khi dành một LAG cho ISL.`);
  }

  function addPorts(field: "primaryPorts" | "secondaryPorts", side: 0 | 1, commands: string[], used: Set<string>) {
    rows(field, ([selection, ...membership], line) => {
      const ports = selectPorts(selection, used, field, line, side);
      if (!ports) return;
      const shutdown = membership.length === 1 && membership[0] === "shutdown";
      const config = shutdown ? [" shutdown"] : switchport(membership, field, line);
      if (!config) return;
      const portCommands = shutdown ? config : [" no routing", ...config, " no shutdown"];
      for (const port of ports) {
        used.add(port);
        commands.push(`interface ${port}`, ...portCommands, " exit");
      }
    });
  }
  addPorts("primaryPorts", 0, primaryCommands, usedPrimaryPorts);
  addPorts("secondaryPorts", 1, secondaryCommands, usedSecondaryPorts);

  const gatewayNetworks = new Map<string, ParsedAddress>();
  const gatewayMacs = new Set<string>();
  const keepalive = links.management ? undefined : parseCidr(values.keepalivePrimary ?? "");
  const systemMac = values.systemMac?.toLowerCase();
  rows("activeGateways", (tokens, line) => {
    const [id, primaryIp, secondaryIp, vip, macInput] = tokens;
    if (tokens.length !== 5 || id === "1" || !vlans.has(id) || gatewayNetworks.has(id)) {
      report("activeGateways", "Mỗi VLAN đã khai báo dùng một dòng gồm ID, hai IPv4/CIDR, IP ảo và MAC ảo.", line);
      return;
    }
    const prefix = primaryIp.split("/")[1];
    const primaryAddress = parseCidr(primaryIp);
    const secondaryAddress = parseCidr(secondaryIp);
    const virtualAddress = parseCidr(`${vip}/${prefix}`);
    if (!integerInRange(prefix, 1, 29) || !primaryAddress || !secondaryAddress || !virtualAddress ||
        primaryAddress.first !== secondaryAddress.first || primaryAddress.last !== secondaryAddress.last ||
        primaryAddress.first !== virtualAddress.first || new Set([primaryAddress.address, secondaryAddress.address, virtualAddress.address]).size !== 3) {
      report("activeGateways", "IPv4 của hai peer và IP ảo phải là ba địa chỉ host khác nhau trong cùng subnet, cùng prefix tối đa /29.", line);
      return;
    }
    const mac = macInput.toLowerCase();
    if (!isLocallyAdministeredUnicastMac(mac) || mac === systemMac) {
      report("activeGateways", "Dùng MAC ảo unicast quản trị cục bộ khác system MAC của VSX.", line);
      return;
    }
    for (const [otherId, network] of gatewayNetworks) {
      if (network.first <= primaryAddress.last && network.last >= primaryAddress.first) {
        report("activeGateways", `Subnet trùng hoặc chồng lấn VLAN ${otherId} trong VRF default.`, line);
        return;
      }
    }
    if (!gatewayMacs.has(mac) && gatewayMacs.size >= 16) {
      report("activeGateways", "Tối đa 16 MAC ảo khác nhau cho Active Gateway.", line);
      return;
    }
    if (gatewayNetworks.size >= profile.gatewaySvis) {
      report("activeGateways", `Profile dùng tối đa ${profile.gatewaySvis} SVI Active Gateway trên mỗi peer.`, line);
      return;
    }
    if (keepalive && keepalive.first <= primaryAddress.last && keepalive.last >= primaryAddress.first) {
      report("activeGateways", "Subnet SVI chồng lấn subnet keepalive ở VRF riêng. Đối chiếu kế hoạch địa chỉ.", line, "warning");
    }
    gatewayNetworks.set(id, primaryAddress);
    gatewayMacs.add(mac);
    const activeGateway = ` active-gateway ip ${vip} mac ${mac}`;
    primaryCommands.push(`interface vlan ${id}`, ` ip address ${primaryIp}`, activeGateway, " no shutdown", " exit");
    secondaryCommands.push(`interface vlan ${id}`, ` ip address ${secondaryIp}`, activeGateway, " no shutdown", " exit");
  });
  return finish();
}
