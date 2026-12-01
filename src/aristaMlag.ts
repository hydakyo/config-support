import type { AristaMlagInput } from "./deployment.ts";
import type { Generation } from "./generate.ts";
import type { Block, DeviceCatalogEntry, Issue, ProjectInput } from "./model.ts";
import { arista, eosBlock, eosSwitchport } from "./platforms/arista.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "./portRange.ts";
import { preflightFilename } from "./preflight.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from "./validator.ts";

const modelProfiles = [
  { models: ["DCS-7010TX-48", "DCS-7010TX-48C", "DCS-7010TX-48-DC", "DCS-7010TX-48C-DC"],
    speed: "25 GbE", linkMedia: "1/10/25 GbE SFP28", defaultIndex: 2, maxVlans: 1024, maxLags: 52, maxMembers: 8 },
  { models: ["DCS-7050SX3-24YC4C-S", "DCS-7050SX3-48YC8C", "DCS-7050SX3-48C8", "DCS-7050SX3-48C8C",
      "DCS-7050SX3-48YC8", "DCS-7050SX3-48YC12", "DCS-7050TX3-48C8"],
    speed: "100 GbE", linkMedia: "40/100 GbE QSFP28", defaultIndex: 0, maxVlans: 4096, maxLags: 128, maxMembers: 32 },
  { models: ["DCS-7060DX4-32", "DCS-7060PX4-32"],
    speed: "400 GbE", linkMedia: "400 GbE", defaultIndex: 0, maxVlans: 4096, maxLags: 128, maxMembers: 32 },
  { models: ["DCS-7280SR3-40YC6", "DCS-7280SR3-48YC8", "DCS-7280SR3K-48YC8"],
    speed: "100 GbE", linkMedia: "40/100 GbE QSFP28", defaultIndex: 0, maxVlans: 4096, maxLags: 2048, maxMembers: 256 },
];
const version = "4.34.9.2M";
const defaultPeerLink = "100";
const defaultPeerVlan = "4094";
export const mlagMaxId = 2000;
const trunkGroup = "MLAG_PEER";
const guide = "https://www.arista.com/en/um-eos/eos-multi-chassis-link-aggregation";
const advisory = "https://www.arista.com/en/support/advisories-notices/security-advisory/24717-security-advisory-0161";
const labGuide = "https://labguides.testdrive.arista.com/2025.1/automation/ci_avd_l3ls/day0/";
export const aristaMlagSetupFiles = ["01-mlag-peer-a-setup.cli", "02-mlag-peer-b-setup.cli"] as const;
export const aristaMlagCommand = "show mlag detail";
export const aristaMlagChecks = ["show mlag config-sanity", "show port-channel summary", "show lacp neighbor"] as const;
export const aristaMlagObservationMaxLength = 24 * 1024;

export interface AristaMlagLinkSelection {
  peerLinkId?: string;
  peerVlanId?: string;
  peerLinkA1?: string;
  peerLinkA2?: string;
  peerLinkB1?: string;
  peerLinkB2?: string;
}

function mlagEthernetPorts(device: DeviceCatalogEntry) {
  return device.ports.filter(({ physical, vlan, cliNameVerified }) => physical && vlan && cliNameVerified !== false);
}

export function aristaMlagHardware(device?: DeviceCatalogEntry) {
  if (device?.vendor !== "arista" || device.os !== "EOS" || device.version !== version || device.build !== "") return;
  const profile = modelProfiles.find(({ models }) => models.includes(device.model));
  if (!profile) return;
  const inventory = mlagEthernetPorts(device);
  const candidates = inventory.filter(({ role, media, lacp }) => role.startsWith("Uplink ") && lacp && media?.startsWith(profile.linkMedia));
  const first = candidates[profile.defaultIndex];
  const second = candidates[profile.defaultIndex + 1];
  if (!first || !second) return;
  return {
    ports: [first.name, second.name] as const,
    candidates, speed: profile.speed,
    maxVlans: Math.min(4092, profile.maxVlans - 2),
    maxGroups: Math.min(inventory.length - 2, profile.maxLags - 1, mlagMaxId - 1),
    maxMembers: Math.min(profile.maxMembers, inventory.filter(({ lacp }) => lacp).length - 2),
  };
}

export function supportsAristaMlag(device?: DeviceCatalogEntry) {
  return Boolean(aristaMlagHardware(device));
}

type MlagHardware = NonNullable<ReturnType<typeof aristaMlagHardware>>;

export function mlagLinks(settings: AristaMlagLinkSelection, hardware?: MlagHardware) {
  const [first = "", second = ""] = hardware?.ports ?? [];
  const id = settings.peerLinkId ?? defaultPeerLink;
  return {
    id, vlan: settings.peerVlanId ?? defaultPeerVlan, iface: `Port-Channel${id}`,
    ports: [[settings.peerLinkA1 ?? first, settings.peerLinkA2 ?? second],
      [settings.peerLinkB1 ?? first, settings.peerLinkB2 ?? second]] as const,
  };
}

export function mlagVerificationCommands(settings: AristaMlagLinkSelection) {
  const { id } = mlagLinks(settings);
  return [aristaMlagCommand, ...(integerInRange(id, 1, mlagMaxId) ? [`show port-channel ${id} all-ports`] : [])];
}

export function mlagDataPorts(device: DeviceCatalogEntry, settings: AristaMlagLinkSelection, side: 0 | 1) {
  const hardware = aristaMlagHardware(device);
  const reserved = mlagLinks(settings, hardware).ports[side];
  return hardware ? mlagEthernetPorts(device).filter(({ name }) => !reserved.includes(name)) : [];
}

export function mlagAddressPair(value: string) {
  const address = value.endsWith("/30") ? parseCidr(value) : undefined;
  if (!address || address.address.startsWith("169.254.")) return;
  const first = address.first + 1;
  const last = address.last - 1;
  const format = (ip: number) => [24, 16, 8, 0].map((shift) => (ip >>> shift) & 255).join(".");
  return { a: address.address, b: format(address.address === format(first) ? last : first), first: address.first, last: address.last };
}

export interface AristaMlagObservation {
  systemId: string;
  binding: string;
}

export function mlagBinding(device: DeviceCatalogEntry, hostname: string, settings: AristaMlagInput) {
  const { id, vlan, ports } = mlagLinks(settings, aristaMlagHardware(device));
  return JSON.stringify([device.model, device.version, device.build, hostname, settings.peerHostname, settings.domainId, settings.peerAddress,
    id, vlan, ports, settings.heartbeatA, settings.heartbeatB, settings.heartbeatVrf]);
}

function mlagLinkProblems(links: ReturnType<typeof mlagLinks>, hardware: MlagHardware) {
  const problems: { field: keyof AristaMlagLinkSelection; message: string }[] = [];
  if (!integerInRange(links.id, 1, mlagMaxId)) problems.push({ field: "peerLinkId", message: "Nhập Port-channel ID từ 1 đến 2000." });
  if (!integerInRange(links.vlan, 2, 4094)) problems.push({ field: "peerVlanId", message: "Nhập VLAN ID từ 2 đến 4094 cho peer-link." });
  const candidates = new Set(hardware.candidates.map(({ name }) => name));
  const fields = [["peerLinkA1", "peerLinkA2"], ["peerLinkB1", "peerLinkB2"]] as const;
  for (const [side, ports] of links.ports.entries()) {
    for (const [index, port] of ports.entries()) {
      if (!candidates.has(port)) problems.push({ field: fields[side][index], message: `Chọn cổng native ${hardware.speed} của model.` });
    }
    if (ports[0] && ports[0] === ports[1]) {
      problems.push({ field: fields[side][1], message: "Hai đường peer-link trên cùng chassis cần hai cổng khác nhau." });
    }
  }
  return problems;
}

function mlagDetailFields(lines: readonly string[]) {
  const fields = new Map<string, string>();
  let detailed = false;
  for (const line of lines) {
    if (/^MLAG (Configuration|Status|Ports):$/i.test(line)) continue;
    if (/^MLAG Detailed Status:$/i.test(line)) {
      detailed = true;
      continue;
    }
    const field = /^([A-Za-z][A-Za-z0-9 ()/.-]*?)\s*:\s*(.*?)$/.exec(line);
    if (!field) return;
    const key = (detailed ? "detail." : "") + field[1].toLowerCase();
    if (fields.has(key)) return;
    fields.set(key, field[2]);
  }
  return fields;
}

function mlagActiveMembers(lines: readonly string[], expected: readonly string[], id: string) {
  const [heading, section, columns, separator, ...entries] = lines;
  if (!heading || ![`port channel port-channel${id}`, `port channel port-channel${id}:`].includes(heading.toLowerCase())) return false;
  const emptyInactive = /^(?:No inactive ports\.?|Configured, but (?:inactive|not active) ports:\s*None)$/i;
  const normalized = (port: string | undefined) => port?.replace(/^Et(?:hernet)?/i, "Ethernet");
  const inline = /^Active Ports:\s+(\S.+)$/i.exec(section ?? "");
  if (inline && (lines.length === 2 || lines.length === 3 && emptyInactive.test(columns))) {
    const ports = inline[1].split(/\s+/).map(normalized);
    return ports.length === expected.length && expected.every((port) => ports.includes(port));
  }
  if (!/^Active Ports:$/i.test(section ?? "") ||
    !/^Port\s+Time became active\s+Protocol\s+Mode$/i.test(columns ?? "") ||
    !/^-{3,}$/.test(separator ?? "")) return false;
  const rows = emptyInactive.test(entries.at(-1) ?? "") ? entries.slice(0, -1) : entries;
  const member = /^((?:Ethernet|Et)[1-9]\d*(?:\/[1-9]\d*)?)\s+.+?\s+LACP\s+Active$/i;
  const active = new Set(rows.map((line) => normalized(member.exec(line)?.[1])));
  return rows.length === expected.length && active.size === expected.length && expected.every((port) => active.has(port));
}

export function readAristaMlag(text: string, device: DeviceCatalogEntry, hostname: string, settings: AristaMlagInput): AristaMlagObservation | { error: string } {
  const hardware = aristaMlagHardware(device);
  const links = mlagLinks(settings, hardware);
  const pair = mlagAddressPair(settings.peerAddress);
  if (!pair || !validHostname(hostname) || !validHostname(settings.peerHostname) ||
    hostname.toLowerCase() === settings.peerHostname.toLowerCase() || !hardware || mlagLinkProblems(links, hardware).length) {
    return { error: "Hoàn tất hostname, IPv4, VLAN và các cổng peer-link theo model trước khi đọc trạng thái." };
  }
  if (text.length > aristaMlagObservationMaxLength || /[^\t\r\n\x20-\x7e\u00a0]/.test(text) || /--More--|<--- More/i.test(text)) {
    return { error: "Kết quả quá dài hoặc còn phân trang. Dán đầy đủ cả hai lệnh từ từng peer, kèm prompt." };
  }

  const commands = mlagVerificationCommands(settings);
  const captures = new Map([[hostname, new Map<string, string[]>()], [settings.peerHostname, new Map<string, string[]>()]]);
  let current: string[] | undefined;
  let currentHost = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const prompt = /^([A-Za-z0-9-]+)[#>]\s*(.*)$/.exec(line);
    if (prompt) {
      const [, host, command] = prompt;
      if (!command) {
        if (host !== currentHost) return { error: "Dấu nhắc cuối không khớp hostname của kết quả MLAG." };
        current = undefined;
        continue;
      }
      const peer = captures.get(host);
      const key = command.toLowerCase().replace(/\s+/g, " ");
      if (!peer || !commands.includes(key) || peer.has(key)) {
        return { error: "Dán mỗi lệnh đối chiếu đúng một lần từ từng hostname trong thiết kế." };
      }
      current = [];
      currentHost = host;
      peer.set(key, current);
      continue;
    }
    if (!current) return { error: "Chép kết quả bắt đầu từ dòng lệnh có hostname của từng peer. Bỏ dòng không thuộc hai lệnh đối chiếu." };
    current.push(line);
  }
  const checks = { "local-interface": `Vlan${links.vlan}`, "peer-link": links.iface, "peer-config": "consistent",
    state: "Active", "negotiation status": "Connected", "peer-link status": "Up", "local-int status": "Up",
    "dual-primary interface errdisabled": "False", disabled: "0", configured: "0", inactive: "0", "active-partial": "0", "active-full": "0",
    "detail.udp heartbeat alive": "True", "detail.dual-primary action": "errdisable-all", "detail.hardware ready": "True" };
  let systemId: string | undefined;
  const roles = new Set<string>();
  for (const [name, remote, heartbeat, ports] of [
    [hostname, pair.b, settings.heartbeatB, links.ports[0]],
    [settings.peerHostname, pair.a, settings.heartbeatA, links.ports[1]],
  ] as const) {
    const peer = captures.get(name)!;
    const details = peer.get(aristaMlagCommand);
    const portChannel = peer.get(commands[1]);
    if (!details || !portChannel) return { error: `Thiếu kết quả show mlag detail hoặc Port-channel của ${name}.` };
    const fields = mlagDetailFields(details);
    if (!fields) return { error: `${name} có dòng lạ hoặc trường bị lặp trong show mlag detail.` };
    if (fields.get("domain-id") !== settings.domainId || fields.get("peer-address") !== remote || fields.get("hb-peer-address") !== heartbeat ||
      Object.entries(checks).some(([key, value]) => fields.get(key)?.toLowerCase() !== value.toLowerCase())) {
      return { error: `${name} chưa khớp domain, peer-link, heartbeat hoặc trạng thái cặp mới (Active, Connected, consistent và 0 MLAG downstream).` };
    }
    if (!mlagActiveMembers(portChannel, ports, links.id)) {
      return { error: `${name} cần đúng hai member LACP đang hoạt động trên ${links.iface} theo thiết kế.` };
    }
    const id = fields.get("system-id")?.toLowerCase();
    const dualPrimary = fields.get("dual-primary detection")?.toLowerCase();
    const role = fields.get("detail.state")?.toLowerCase();
    const peerRole = fields.get("detail.peer state")?.toLowerCase();
    if (!id || !/^(?:[\da-f]{2}:){5}[\da-f]{2}$/.test(id) || id === "00:00:00:00:00:00" || (systemId && systemId !== id) ||
      (parseInt(id.slice(0, 2), 16) & 1) || !dualPrimary || !/^configured(?: \(dual primary resolved\))?$/.test(dualPrimary) ||
      !role || !["primary", "secondary"].includes(role) || roles.has(role) ||
      (peerRole !== undefined && peerRole !== (role === "primary" ? "secondary" : "primary"))) {
      return { error: "Kiểm tra system-id chung, vai trò Primary/Secondary và dual-primary detection trên hai peer." };
    }
    roles.add(role);
    systemId = id;
  }
  return { systemId: systemId!, binding: mlagBinding(device, hostname, settings) };
}

export function planAristaMlagNetwork(device: DeviceCatalogEntry, settings: AristaMlagInput) {
  const issues: Issue[] = [];
  const vlans = new Map<string, string>();
  const names = new Set(device.reservedNames);
  const lagIds = new Set<string>();
  const makePeer = () => ({ used: new Set<string>(), commands: [] as string[], enable: [] as string[] });
  const a = makePeer();
  const b = makePeer();
  const hardware = aristaMlagHardware(device);
  const links = mlagLinks(settings, hardware);
  const dataPorts = ([0, 1] as const).map((side) => new Map(mlagDataPorts(device, settings, side).map((port) => [port.name, port])));
  const portNames = portNameMap(device.ports);
  type Key = "vlans" | "lags" | "primaryPorts" | "secondaryPorts";
  function report(field: Key, message: string, line?: number) {
    issues.push({ path: `deployment.${field}`, severity: "error", section: "interfaces",
      message: line === undefined ? message : `Dòng ${line}: ${message}`, ...(line === undefined ? {} : { line }) });
  }
  function rows(key: Key) {
    if (/[^\x09\x0a\x0d\x20-\x7e]/.test(settings[key]) || /\r(?!\n)/.test(settings[key])) {
      report(key, "Chỉ nhập ký tự ASCII in được, mỗi mục một dòng.");
      return [];
    }
    return settings[key].split(/\r?\n/).flatMap((raw, index) =>
      raw.trim() ? [{ line: index + 1, fields: splitPortRow(raw) }] : []);
  }
  for (const { line, fields: [id, name, ...extra] } of rows("vlans")) {
    if (id === links.vlan) {
      report("vlans", `VLAN ${id} dành cho peer-link.`, line);
      continue;
    }
    if (!integerInRange(id, 2, 4094) || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name ?? "") ||
      extra.length || vlans.has(id) || names.has(name.toLowerCase())) {
      report("vlans", "Dùng VLAN ID 2–4094 và tên ASCII duy nhất. Nhập mỗi dòng ID và tên VLAN.", line);
      continue;
    }
    vlans.set(id, name);
    names.add(name.toLowerCase());
  }
  if (hardware && vlans.size > hardware.maxVlans) {
    report("vlans", `Tối đa ${hardware.maxVlans} VLAN dữ liệu khi dành VLAN 1 và VLAN điều khiển MLAG.`);
  }

  function select(value: string, peer: typeof a, key: Key, line: number, label: string) {
    const selected = resolvePortSelection(value, portNames);
    if (typeof selected === "string") {
      report(key, `Peer ${label} · ${selected}`, line);
      return;
    }
    const allowedPorts = dataPorts[peer === a ? 0 : 1];
    const invalid = selected.names.find((port) => !allowedPorts.has(port) || peer.used.has(port));
    if (invalid) {
      report(key, `Peer ${label} · Cổng ${invalid} đã được gán hoặc dành cho peer-link.`, line);
      return;
    }
    return selected.names;
  }

  function membership(fields: string[]) {
    const config = eosSwitchport(fields, (id) => vlans.has(id));
    const last = config?.at(-1);
    if (!config || !last || last.length <= 240) return config;
    const allowed = fields[2].split(",").sort((x, y) => Number(x) - Number(y));
    const chunks: string[] = [];
    for (let index = 0; index < allowed.length; index += 40) {
      chunks.push(` switchport trunk allowed vlan add ${allowed.slice(index, index + 40).join(",")}`);
    }
    return [...config.slice(0, -1), " switchport trunk allowed vlan none", ...chunks];
  }

  for (const { line, fields: [id, mode, first, second, ...tokens] } of rows("lags")) {
    const config = membership(tokens);
    if (id === links.id) {
      report("lags", `Port-channel ${id} dành cho peer-link.`, line);
      continue;
    }
    if (!integerInRange(id, 1, mlagMaxId) || lagIds.has(id) || !["active", "passive"].includes(mode) || !first || !second || !config) {
      report("lags", "Dùng ID 1–2000 duy nhất, active/passive, cổng từng peer và VLAN hợp lệ.", line);
      continue;
    }
    const portsA = select(first, a, "lags", line, "A");
    const portsB = select(second, b, "lags", line, "B");
    if (!portsA || !portsB) continue;
    const members = [...portsA.map((port) => dataPorts[0].get(port)), ...portsB.map((port) => dataPorts[1].get(port))];
    const maxMembers = hardware?.maxMembers ?? 0;
    if (portsA.length !== portsB.length || portsA.length > maxMembers || members.some((port) => !port?.lacp) ||
      new Set(members.map((port) => port?.media)).size !== 1) {
      report("lags", `Mỗi peer cần 1–${maxMembers} cổng LACP cùng số lượng và cùng loại media. Đối chiếu tốc độ cả nhóm.`, line);
      continue;
    }
    lagIds.add(id);
    const lag = `Port-Channel${id}`;
    for (const [peer, ports] of [[a, portsA], [b, portsB]] as const) {
      peer.commands.push(`interface ${lag}`, " shutdown", ...config, " no port-channel lacp fallback", ` mlag ${id}`, " exit");
      for (const port of ports) {
        peer.used.add(port);
        peer.commands.push(`interface ${port}`, " shutdown", " switchport", ` channel-group ${id} mode ${mode}`, " exit");
      }
      peer.enable.push(...ports, lag);
    }
  }
  if (hardware && lagIds.size > hardware.maxGroups) {
    report("lags", `Tối đa ${hardware.maxGroups} nhóm downstream ngoài Port-channel dành cho peer-link.`);
  }

  for (const [key, peer, label] of [["primaryPorts", a, "A"], ["secondaryPorts", b, "B"]] as const) {
    for (const { line, fields: [selection, ...tokens] } of rows(key)) {
      const disabled = tokens.length === 1 && tokens[0] === "shutdown";
      const config = disabled ? [] : membership(tokens);
      if (!config) {
        report(key, "Chọn access, trunk hoặc shutdown. Với trunk, native VLAN phải nằm trong danh sách cho phép.", line);
        continue;
      }
      const ports = select(selection, peer, key, line, label);
      if (!ports) continue;
      for (const port of ports) {
        peer.used.add(port);
        peer.commands.push(`interface ${port}`, " shutdown", ...config, " exit");
        if (!disabled) peer.enable.push(port);
      }
    }
  }
  const common = [...vlans].flatMap(([id, name]) => [`vlan ${id}`, ` name ${name}`, " exit"]);
  return { issues, vlans: [...vlans].map(([id, name]) => ({ id, name })), lagIds,
    a: { ...a, commands: [...common, ...a.commands] }, b: { ...b, commands: [...common, ...b.commands] } };
}

export function generateAristaMlag(input: ProjectInput, settings: AristaMlagInput, result: Generation): Generation {
  const { device, issues, blocks, files, previewBlocks } = result;
  const hardware = aristaMlagHardware(device);
  if (!device || !hardware) {
    issues.push({ path: "deployment.kind", severity: "error", section: "device", message: "Model hoặc phiên bản EOS chưa có profile Arista MLAG." });
    return result;
  }
  const { hostname } = input.device;
  const links = mlagLinks(settings, hardware);
  const lagLabel = integerInRange(links.id, 1, mlagMaxId) ? links.iface : "Port-channel TBD";
  const vlanLabel = integerInRange(links.vlan, 2, 4094) ? `VLAN ${links.vlan}` : "VLAN TBD";
  const pair = mlagAddressPair(settings.peerAddress);
  function report(field: string, message: string, pending = false) {
    issues.push({ path: `deployment.${field}`, severity: "error", section: "interfaces", message, ...(pending ? { pending: true } : {}) });
  }
  if (!validHostname(settings.peerHostname) || hostname.toLowerCase() === settings.peerHostname.toLowerCase()) {
    report("peerHostname", "Nhập hostname riêng của peer B.");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}(?![\s\S])/.test(settings.domainId)) {
    report("domainId", "Nhập tên miền MLAG gồm 1–32 ký tự ASCII.");
  }
  if (!pair) report("peerAddress", "Nhập địa chỉ host unicast IPv4/30 của peer A theo sơ đồ đã cấp.");
  if (settings.heartbeatVrf && !/^[A-Za-z][A-Za-z0-9_-]{0,31}(?![\s\S])/.test(settings.heartbeatVrf)) {
    report("heartbeatVrf", "Nhập tên VRF quản trị hiện có hoặc để trống nếu dùng default VRF.");
  }
  for (const key of ["heartbeatA", "heartbeatB"] as const) {
    const address = settings[key];
    const number = address.split(".").reduce((sum, octet) => sum * 256 + Number(octet), 0);
    if (!isUnicastIpv4(address) || address.startsWith("169.254.") || (pair && number >= pair.first && number <= pair.last) ||
      (key === "heartbeatB" && settings.heartbeatA === address)) {
      report(key, "Nhập IPv4 OOB riêng đã cấu hình, ngoài subnet peer-link.");
    }
  }
  for (const { field, message } of mlagLinkProblems(links, hardware)) report(field, message);
  const designReady = validHostname(hostname) && !issues.some(({ severity }) => severity === "error");
  const observed = designReady && settings.observation?.binding === mlagBinding(device, hostname, settings);
  const setupReady = designReady && settings.prepReviewed === true;
  if (designReady && !setupReady) report("prepReviewed", "Đối chiếu hai switch, cổng và đường OOB trước khi tải setup.", true);
  if (setupReady && !observed) report("observation", "Đọc trạng thái MLAG và member Port-channel trên cả hai peer trước khi tải baseline và cấu hình mạng.", !settings.observation);
  if (observed && settings.reviewed !== true) report("reviewed", "Xác minh các link LACP, heartbeat OOB và cấu hình trên cả hai peer.", true);
  const baselineA = arista.generate({ ...input, platform: { dns: input.platform?.dns ?? "", ntp: input.platform?.ntp ?? "" } }, device);
  issues.push(...baselineA.issues);
  const network = planAristaMlagNetwork(device, settings);
  issues.push(...network.issues);
  const pairReady = setupReady && observed && settings.reviewed === true;
  const baselineReady = pairReady && !baselineA.issues.length;
  const networkReady = pairReady && !network.issues.length;
  const baselineFiles = ["03-mlag-peer-a-baseline.cli", "04-mlag-peer-b-baseline.cli"] as const;
  const networkFiles = ["05-mlag-peer-a-network.cli", "06-mlag-peer-b-network.cli"] as const;
  function addConfiguration(name: NonNullable<Block["file"]>, title: string, cli: string, detail: string, ready: boolean) {
    previewBlocks.push({ file: name, title, cli, detail });
    if (ready) {
      blocks.push({ title, file: name, cli });
      files.push({ name, text: cli, detail });
    }
  }

  if (designReady && !observed && pair) {
    for (const [index, name, local, remote, remoteHeartbeat] of [
      [0, hostname, pair.a, pair.b, settings.heartbeatB], [1, settings.peerHostname, pair.b, pair.a, settings.heartbeatA],
    ] as const) {
      const title = `Arista MLAG · Dựng ${name}`;
      const vrf = settings.heartbeatVrf ? ` vrf ${settings.heartbeatVrf}` : "";
      const commands = [
        `hostname ${name}`, `vlan ${links.vlan}`, ` trunk group ${trunkGroup}`, " exit", `no spanning-tree vlan-id ${links.vlan}`,
        `interface ${links.iface}`, " shutdown", " switchport", " switchport mode trunk", " switchport trunk allowed vlan all",
        ` switchport trunk group ${trunkGroup}`, " no port-channel lacp fallback", " exit",
        ...links.ports[index].flatMap((port) => [`interface ${port}`, " shutdown", " switchport", ` channel-group ${links.id} mode active`, " no shutdown", " exit"]),
        `interface Vlan${links.vlan}`, ` ip address ${local}/30`, " no autostate", " no shutdown", " exit",
        "mlag configuration", ` domain-id ${settings.domainId}`, ` local-interface Vlan${links.vlan}`, ` peer-address ${remote}`,
        ` peer-link ${links.iface}`, ` peer-address heartbeat ${remoteHeartbeat}${vrf}`,
        " dual-primary detection delay 5 action errdisable all-interfaces",
        " dual-primary recovery delay mlag 60 non-mlag 0", " exit",
        `interface ${links.iface}`, " no shutdown", " exit",
      ];
      addConfiguration(aristaMlagSetupFiles[index], title, eosBlock(title, commands, aristaMlagSetupFiles[index]).cli,
        `Nạp qua console ${name} khi cáp peer-link và cáp dữ liệu còn rời.`, setupReady);
    }
  }
  for (const [index, name, plan] of [[0, hostname, network.a], [1, settings.peerHostname, network.b]] as const) {
    if (designReady && !baselineA.issues.length) {
      const baseline = index === 0 ? baselineA : arista.generate({ ...input, device: { ...input.device, hostname: name },
        platform: { dns: input.platform?.dns ?? "", ntp: input.platform?.ntp ?? "" } }, device);
      const cli = baseline.blocks[0]?.cli;
      if (cli) addConfiguration(baselineFiles[index], `Arista EOS · Baseline ${name}`, cli, `Nạp baseline quản trị riêng trên ${name}.`, baselineReady);
    }
    if (designReady && !network.issues.length && plan.commands.length) {
      const title = `Arista MLAG · VLAN và cổng ${name}`;
      addConfiguration(networkFiles[index], title, eosBlock(title, plan.commands, networkFiles[index]).cli,
        `Nạp trên ${name}. Giữ cổng dữ liệu shutdown để đối chiếu hai peer.`, networkReady);
    }
  }
  result.baselineItems = (baselineA.controls ?? []).map((item) => ({ ...item,
    ...(item.id === "hostname" ? { value: `${hostname || "Peer A"} / ${settings.peerHostname || "Peer B"}` } : {}),
    status: item.status === "emit" && !baselineReady ? "missing" : item.status,
  }));
  result.baselineItems.push({ id: "eos-mlag", code: "EOS-MLAG-01", group: "MLAG", label: "Peer-link và dual-primary detection",
    value: `${lagLabel} · ${vlanLabel} · heartbeat OOB`, source: "Baseline đề xuất",
    status: setupReady && !observed ? "emit" : observed ? "manual" : "missing", criterion: "Hai đường LACP trực tiếp, heartbeat quản trị qua đường độc lập.",
    evidence: "show mlag detail, show port-channel summary", url: guide });

  files.unshift({ name: preflightFilename, detail: "Đối chiếu trên cả hai peer.", text: [
    ...new Set([...baselineA.preflight, "show mlag", ...mlagVerificationCommands(settings), ...aristaMlagChecks, "show mlag interfaces",
      "show interfaces trunk", "show port-channel limits", "show vlan internal usage", "show vrf"]),
  ].join("\n") + "\n" });
  const eligiblePorts = new Set(hardware.candidates.map(({ name }) => name));
  const wire = [0, 1].map((index) => {
    const [portA, portB] = links.ports.map((ports) =>
      eligiblePorts.has(ports[index]) && (index === 0 || ports[0] !== ports[1]) ? ports[index] : "TBD");
    return `| Peer-link ${index + 1} · ${hardware.speed} | ${portA} | ${portB} |`;
  });
  files.push({ name: "review-checklist.md", detail: "Đấu dây, kiểm tra, kích hoạt và thử failover.", text: [
    "# Review triển khai Arista MLAG", "",
    `- Hai ${device.model} mới cùng EOS ${device.version}. Mỗi peer có hostname và console riêng.`,
    ...(designReady ? [`- Peer A **${hostname}**, peer B **${settings.peerHostname}**. Domain **${settings.domainId}**. ${vlanLabel} dùng ${pair?.a}/30 ↔ ${pair?.b}/30. OOB dùng ${settings.heartbeatA} ↔ ${settings.heartbeatB}${settings.heartbeatVrf ? ` trong VRF ${settings.heartbeatVrf}` : " trong default VRF"}.`] : []),
    "", "## Dựng cặp và xác minh", "",
    `- [ ] Xác minh SKU, serial, EOS, cấu hình mới, ZTP, console và backup riêng từng peer. Đối chiếu ${lagLabel}, ${vlanLabel}, mạng /30 và trunk group MLAG_PEER đều sẵn sàng. Kiểm tra VLAN nội bộ bằng show vlan internal usage và khả năng ghép cổng bằng show port-channel limits.`,
    `- [ ] Chọn cáp hoặc transceiver ${hardware.speed} native tương thích đúng SKU. So tốc độ, FEC và MTU ở hai đầu mỗi đường bằng show interfaces status và show interfaces.`,
    ...(device.model === "DCS-7280SR3-40YC6" ? ["- [ ] Đối chiếu từng cặp cổng QSFP28 lẻ/chẵn. Cổng chẵn có thể bị vô hiệu nếu cổng lẻ liền kề đang chạy breakout 4×10/25G."] : []),
    "", "| Đường | Peer A | Peer B |", "| --- | --- | --- |", ...wire, "",
    "- [ ] Chuẩn bị quản trị OOB độc lập với peer-link và mạng dữ liệu. Kiểm tra đúng địa chỉ nguồn, VRF, đường hai chiều và UDP MLAG. Chỉ cho phép heartbeat từ peer được chỉ định theo thiết kế. Xác minh quyền quản trị sau mọi thay đổi ACL.",
    `- [ ] Nạp ${aristaMlagSetupFiles[0]} và ${aristaMlagSetupFiles[1]} qua console tương ứng. Giữ cáp peer-link và cáp dữ liệu rời khi nạp. Dừng khi CLI có lỗi rồi đối chiếu running-config từng khối.`,
    `- [ ] Nối hai đường peer-link theo bảng. Dán show mlag detail và kết quả Port-channel của từng peer kèm prompt. Wizard kiểm tra trạng thái cặp, UDP heartbeat, dual-primary action và đúng hai cổng đang hoạt động trên ${lagLabel}. Đối chiếu LACP, VRF và cấu hình consistency trên console.`,
    `- [ ] Kiểm tra ${vlanLabel} chỉ đi qua ${lagLabel} và được tắt STP riêng. Giữ STP cho các VLAN dữ liệu và đối chiếu root với thiết bị bên dưới.`,
    "", "## Baseline và kích hoạt cổng", "",
    ...(baselineReady ? [`- [ ] Review và nạp ${baselineFiles.join(" và ")}. Xác nhận quy trình quản trị không phụ thuộc eAPI hoặc Telnet trước khi nạp.`] : []),
    ...(networkReady && network.a.commands.length ? [`- [ ] Nạp ${networkFiles[0]} qua console ${hostname}.`] : []),
    ...(networkReady && network.b.commands.length ? [`- [ ] Nạp ${networkFiles[1]} qua console ${settings.peerHostname}.`] : []),
    ...(networkReady && (network.a.commands.length || network.b.commands.length)
      ? ["- [ ] Sau khi nạp cấu hình mạng trên cả hai peer, đối chiếu show mlag config-sanity và trạng thái STP trước khi kích hoạt cổng."] : []),
    ...([network.a, network.b] as const).flatMap((plan, index) => networkReady && plan.enable.length
      ? [`- [ ] Peer ${index === 0 ? "A" : "B"} · Sau khi đối chiếu cả hai đầu và cáp, dùng no shutdown lần lượt trên ${plan.enable.join(", ")}.`] : []),
    "- [ ] Mỗi thiết bị đấu vào cả hai peer phải dùng một nhóm LACP duy nhất, với ít nhất một đầu Active. Kiểm tra native/allowed VLAN hai đầu, LACP và show mlag interfaces báo active-full, up/up. Cổng nối riêng một peer cần kiểm tra STP và phương án khi mất peer.",
    "- [ ] Thử mất một member, toàn bộ peer-link khi OOB còn, và mất từng switch trong lab. Thử dual-primary sau khi có ít nhất một Port-Channel downstream được gán MLAG. Kiểm tra cổng của Secondary bị errdisable. Khi mất đồng thời peer-link và OOB, cô lập một peer bằng console trước khi nối lại mạng dữ liệu.",
    "- [ ] Nếu cần quay lui, tháo cáp dữ liệu, giữ console, phục hồi backup riêng từng peer theo quy trình và kiểm tra quản trị. Lưu startup-config thủ công sau nghiệm thu.",
    "", "## Tài liệu chính hãng", "", `- [EOS MLAG](${guide})`, `- [Arista SA0161 và UDP heartbeat](${advisory})`,
    `- [Arista ATD · Ví dụ kiểm tra trạng thái](${labGuide})`, ...device.sources.map(({ label, url }) => `- [${label}](${url})`), "",
  ].join("\n") });
  return result;
}
