import { parseFortinetIdentity } from "./identityFirewalls.ts";
import { fgcpSelectedHardware, type FgcpHeartbeatSelection } from "./fgcpHardware.ts";
import { readFgcpVmHeartbeatInterface, readFgcpVmResourceLimits, type FgcpVmResources } from "./fgcpVmPreparation.ts";
import type { FgcpVmHeartbeatPort } from "./fgcpVmDesign.ts";
import { fortiosStatements } from "./fortiShowParser.ts";
import { integerInRange, isUnicastIpv4, validHostname } from "./validator.ts";

export const fgcpObservationCommands = ["get system status", "get system ha status"] as const;
export const fgcpObservationMaxLength = 64 * 1024;

export interface FgcpObservation {
  primary: "a" | "b";
  serialA: string;
  serialB: string;
  hostnameA: string;
  hostnameB: string;
  model: string;
  version: string;
  build: string;
  hardwareRevision?: string;
  groupName: string;
  groupId: string;
  sessionPickup: boolean;
  heartbeat?: readonly [string, string];
}

type Target = Omit<FgcpObservation, "primary" | "serialA" | "serialB" | "heartbeat"> & FgcpHeartbeatSelection;
type Result = { observation: FgcpObservation; error?: never } | { error: string; observation?: never };
type VmHeartbeat = { port: FgcpVmHeartbeatPort; addressA: string; addressB: string; mask: string; side: "a" | "b" };
export type FgcpVmNodeObservation = FgcpObservation & {
  port: FgcpVmHeartbeatPort; addressA: string; addressB: string; mask: string; resources?: FgcpVmResources;
};

const fullOutput = "Dán hai kết quả đầy đủ của get system status và get system ha status theo thứ tự từ cùng console Primary. Bỏ lọc và tắt phân trang.";
const prompt = /^(?:([A-Za-z0-9_.-]+)((?: *\([A-Za-z0-9_.-]+\))*) *)?# *(.*)$/;
const unsafeCapture = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--[ \t]*more[ \t]*--/iu;
const cliError = /^(?:command fail|command parse error|unknown action|permission denied|access denied|entry is not found|return code -?\d)/i;
const serialPattern = /^[A-Z0-9]{16}$/;
const memberRow = /^(?:(Primary|Secondary) *: *)?([A-Za-z0-9-]+) *, *([A-Z0-9]{16}) *, *HA cluster index *= *(\d+)$/i;
const memberCount = /^number of members? *: *(\d+)$/i;
const vclusterCount = /^number of vcluster *: *(\d+)$/i;
const vclusterRole = /^(Primary|Secondary) *: *([A-Z0-9]{16}) *, *HA operating index *= *(\d+)$/i;
const updateStamp = "(?: *\\(updated (\\d+) seconds? ago\\))?";
const syncRow = new RegExp(`^([A-Z0-9]{16})${updateStamp} *: *(in-sync|out-of-sync)$`, "i");
const checksumRow = /^([A-Z0-9]{16}) chksum dump *: *((?:[\da-f]{2} ){15}[\da-f]{2})$/i;
const heartbeatNode = new RegExp(`^([A-Z0-9]{16})${updateStamp} *:$`, "i");
const heartbeatPort = /^([a-z][a-z\d_.-]{0,14}) *: *physical\/(\d+)(full|auto)?, *up(?:,|$)/i;
const otherStats = /^(?:System Usage stats|MONDEV stats|SessionSync dev stats) *:?$/i;
// A deployment check should use live peer records. This limit is not an FGCP timer.
const maxPeerRecordAgeSeconds = 300;

export const fgcpReadCommands = (hardwareRevision?: string): readonly string[] => hardwareRevision
  ? [fgcpObservationCommands[0], "get hardware status", fgcpObservationCommands[1]] : fgcpObservationCommands;
export const fgcpVmStatusCommands = (port: string) => [...fgcpObservationCommands, `show system interface ${port}`];

function readTranscript(text: string, hardwareRevision?: string, vm?: VmHeartbeat) {
  if (text.length > fgcpObservationMaxLength || unsafeCapture.test(text)) return;
  const normalized = text.replace(/\r\n?/g, "\n");
  const statements = vm ? fortiosStatements(normalized) : normalized.split("\n");
  if (!statements) return;
  const lines = statements.map((line) => line.trim().replace(/[ \t\u00a0]+/g, " ")).filter(Boolean);
  const system: string[] = [];
  const hardware: string[] = [];
  const ha: string[] = [];
  const heartbeatConfig: string[] = [];
  const prompts = new Set<string>();
  const promptRoles = new Set<string>();
  let block = system;
  let systemCommand = false;
  let hardwareCommand = false;
  let haCommand = false;
  let closed = false;

  for (const [index, line] of lines.entries()) {
    if (cliError.test(line)) return;
    const match = prompt.exec(line);
    const command = match ? match[3].toLowerCase() : line.toLowerCase();
    if (match) {
      const [, host, suffix = ""] = match;
      if (vm && !host) return;
      if (host) prompts.add(host.toLowerCase());
      const qualifiers = Array.from(suffix.matchAll(/\(([^)]+)\)/g), ([, value]) => value.toLowerCase());
      if (qualifiers.some((value) => value !== "primary" && value !== "root" && !(vm && value === "secondary")) ||
        new Set(qualifiers).size !== qualifiers.length || (qualifiers.includes("primary") && qualifiers.includes("secondary"))) return;
      if (vm) for (const value of qualifiers) if (value !== "root") promptRoles.add(value);
      if (!command && index === lines.length - 1) closed = true;
      if (!command && (index === 0 || closed || (vm && block !== heartbeatConfig))) continue;
    }
    if (/^get sys(?:tem)? stat(?:us)?$/.test(command)) {
      if (systemCommand || system.length || block !== system || ((hardwareRevision || vm) && !match?.[1])) return;
      systemCommand = true;
    } else if (hardwareRevision && /^get hardware stat(?:us)?$/.test(command)) {
      if (!systemCommand || !system.length || block !== system || !match?.[1]) return;
      hardwareCommand = true;
      block = hardware;
    } else if (/^get sys(?:tem)? ha stat(?:us)?$/.test(command)) {
      if (haCommand || !system.length || block === ha || (hardwareRevision && (!hardware.length || !match?.[1])) ||
        (vm && (!systemCommand || !match?.[1]))) return;
      haCommand = true;
      block = ha;
    } else if (vm && command === `show system interface ${vm.port}` && match?.[1] && haCommand && ha.length > 0 && block === ha) {
      block = heartbeatConfig;
    } else if (match || (/^(?:get|show|diagnose|execute|config)\b/i.test(line) && block !== heartbeatConfig)) {
      return;
    } else {
      if (block === system && /^HA Health Status *:/i.test(line)) block = ha;
      block.push(line);
    }
  }
  return system.length && ha.length && (!vm || (closed && systemCommand && haCommand && heartbeatConfig.length)) &&
    (!hardwareRevision || (systemCommand && hardwareCommand && haCommand && hardware.length))
    ? { system, hardware, ha, heartbeatConfig, prompts, promptRoles } : undefined;
}

function oneValue(lines: string[], key: string) {
  let value: string | undefined;
  for (const line of lines) {
    const split = line.indexOf(":");
    if (split < 0 || line.slice(0, split).trim().toLowerCase() !== key) continue;
    if (value !== undefined) return;
    value = line.slice(split + 1).trim();
  }
  return value;
}

function singleHeading(lines: string[], heading: RegExp) {
  const index = lines.findIndex((line) => heading.test(line));
  return index >= 0 && lines.findLastIndex((line) => heading.test(line)) === index ? index : -1;
}

interface ClusterMember {
  hostname: string;
  serial: string;
  index: string;
  role?: string;
}

function readMembers(lines: string[], vclusterAt: number, target: Target) {
  const members: ClusterMember[] = [];
  for (const [index, line] of lines.entries()) {
    const member = memberRow.exec(line);
    if (!member) continue;
    if (index < vclusterAt - 2 || index >= vclusterAt) return;
    const [, role, hostname, serial, clusterIndex] = member;
    if (!serialPattern.test(serial)) return;
    members.push({ hostname: hostname.toLowerCase(), serial, index: clusterIndex, role: role?.toLowerCase() });
  }
  if (members.length !== 2 || members[0].serial === members[1].serial || members[0].index === members[1].index) return;
  const countRows = lines.flatMap((line, index) => /^number of members? *:/i.test(line) ? [index] : []);
  if (countRows.length && (countRows.length !== 1 || countRows[0] !== vclusterAt - 3 || memberCount.exec(lines[countRows[0]])?.[1] !== "2")) return;
  if (!countRows.length && !members.every(({ role }) => Boolean(role))) return;
  const a = members.find(({ hostname }) => hostname === target.hostnameA.toLowerCase());
  const b = members.find(({ hostname }) => hostname === target.hostnameB.toLowerCase());
  if (a && b) return { a, b, start: vclusterAt - (countRows.length ? 3 : 2) };
}

function checksumsInSync(lines: string[], serials: ReadonlySet<string>) {
  const synced = new Set<string>();
  const checksums = new Map<string, string>();
  for (const line of lines) {
    const sync = syncRow.exec(line);
    if (sync) {
      const [, serial, age, state] = sync;
      if (Number(age ?? "0") > maxPeerRecordAgeSeconds || state.toLowerCase() !== "in-sync" || !serials.has(serial) || synced.has(serial)) return false;
      synced.add(serial);
      continue;
    }
    const checksum = checksumRow.exec(line);
    if (!checksum || !serials.has(checksum[1]) || checksums.has(checksum[1])) return false;
    const value = checksum[2].toLowerCase();
    if (!/[1-9a-f]/.test(value)) return false;
    checksums.set(checksum[1], value);
  }
  return synced.size === 2 && (!checksums.size || (checksums.size === 2 && new Set(checksums.values()).size === 1));
}

function heartbeatsUp(lines: string[], serials: ReadonlySet<string>, expected: ReadonlyMap<string, readonly number[] | undefined>) {
  const members = new Map<string, Set<string>>();
  let ports: Set<string> | undefined;
  for (const line of lines) {
    const node = heartbeatNode.exec(line);
    if (node) {
      const [, serial, age] = node;
      if (Number(age ?? "0") > maxPeerRecordAgeSeconds || !serials.has(serial) || members.has(serial)) return false;
      ports = new Set();
      members.set(serial, ports);
    } else {
      const row = heartbeatPort.exec(line);
      const port = row?.[1].toLowerCase();
      const rates = port ? expected.get(port) : undefined;
      if (!ports || !row || !port || !expected.has(port) || (rates && (!row[3] || !rates.includes(Number(row[2])))) || ports.has(port)) return false;
      ports.add(port);
    }
  }
  return members.size === 2 && Array.from(members.values()).every((links) => links.size === expected.size);
}

export function readFgcpObservation(text: string, target: Target): Result {
  return readJoined(text, target);
}

export function readFgcpVmNode(text: string, target: Target, vm: VmHeartbeat):
  { observation: FgcpVmNodeObservation; error?: never } | { error: string; observation?: never } {
  const result = readJoined(text, target, vm);
  if (result.error !== undefined) return { error: result.error };
  return { observation: { ...result.observation, port: vm.port, addressA: vm.addressA, addressB: vm.addressB,
    mask: vm.mask, ...(result.resources ? { resources: result.resources } : {}) } };
}

function readJoined(text: string, target: Target, vm?: VmHeartbeat): Result & { resources?: FgcpVmResources } {
  const { hostnameA, hostnameB, model, version, build, hardwareRevision, groupName, groupId, sessionPickup } = target;
  const profile = vm ? undefined : fgcpSelectedHardware(target, target);
  if (!validHostname(hostnameA) || !validHostname(hostnameB) || hostnameA.toLowerCase() === hostnameB.toLowerCase() ||
    (!profile && !vm) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(groupName) || !integerInRange(groupId, 0, 1023) ||
    typeof sessionPickup !== "boolean") {
    return { error: "Khai báo hai hostname riêng, model, firmware và nhóm FGCP hợp lệ trước khi đọc trạng thái." };
  }
  const capture = readTranscript(text, hardwareRevision, vm);
  const vmOutput = `Dán đúng nhóm lệnh trên cùng console node ${vm?.side.toUpperCase()}, kèm dấu nhắc # cuối.`;
  if (!capture) return { error: vm ? vmOutput : hardwareRevision
    ? "Dán ba lệnh get system status, get hardware status và get system ha status kèm prompt của cùng Primary theo đúng thứ tự."
    : fullOutput };
  const { system, hardware, ha, heartbeatConfig, prompts, promptRoles } = capture;
  const localHostname = oneValue(system, "hostname")?.toLowerCase();
  const localSerial = oneValue(system, "serial-number");
  const localRole = /^a-p, *(primary|secondary)$/i.exec(oneValue(system, "current ha mode") ?? "")?.[1].toLowerCase();
  if (!localHostname || !localSerial || !serialPattern.test(localSerial) ||
    (prompts.size && (prompts.size !== 1 || !prompts.has(localHostname))) ||
    !localRole || (!vm && localRole !== "primary") ||
    (vm && (localHostname !== (vm.side === "a" ? hostnameA : hostnameB).toLowerCase() ||
      Array.from(promptRoles).some((role) => role !== localRole)))) {
    return { error: vm ? vmOutput : "Đối chiếu hostname, serial và vai trò Primary của cùng FortiGate trong cả hai kết quả." };
  }
  const detected = parseFortinetIdentity([...system, ...hardware].join("\n"));
  // Reuse version recognition, then check the HA-specific scope below.
  if (detected && "error" in detected) return { error: detected.error };
  const identity = detected?.identity;
  if (identity?.os !== "FortiOS" || identity.model !== model || identity.version !== version || identity.build !== build ||
    !/\(GA(?:\.[MF])?\)$/i.test(oneValue(system, "version") ?? "")) {
    return { error: `${vm ? "Kết quả trên từng node" : "Kết quả trên Primary"} phải khớp ${model}, FortiOS ${version} build ${build} bản GA.` };
  }
  if (vm && (!/^FGVM[A-Z0-9]{12}$/.test(localSerial) || /^FGVM(?:00|EV)/.test(localSerial) ||
    oneValue(system, "license status")?.toLowerCase() !== "valid")) {
    return { error: "Mỗi VM cần serial riêng và License Status: Valid của license triển khai." };
  }
  const resources = vm ? readFgcpVmResourceLimits(system) : undefined;
  if (resources === false) return { error: "CPU hoặc RAM của VM nằm ngoài giới hạn license. Đối chiếu VM Resources trên console." };
  if (identity.hardwareRevision !== hardwareRevision) {
    return { error: `Revision trên Primary phải khớp ${hardwareRevision ?? "phần cứng đã chọn"}.` };
  }
  if (oneValue(system, "operation mode")?.toLowerCase() !== "nat" ||
    oneValue(system, "current virtual domain")?.toLowerCase() !== "root" ||
    oneValue(system, "virtual domain configuration")?.toLowerCase() !== "disable" ||
    !/^1 in NAT mode, *0 in TP mode$/i.test(oneValue(system, "virtual domains status") ?? "")) {
    return { error: "Dùng FortiGate ở chế độ NAT, VDOM root và tắt multi-VDOM." };
  }

  const configAt = singleHeading(ha, /^configuration status *:$/i);
  const heartbeatAt = singleHeading(ha, /^hbdev stats *:$/i);
  const vclusterAt = singleHeading(ha, /^number of vcluster *:/i);
  if (configAt < 0 || heartbeatAt <= configAt || vclusterAt <= heartbeatAt) return { error: vm ? vmOutput : fullOutput };
  if (oneValue(ha, "ha health status")?.toLowerCase() !== "ok" || ha.some((line) => /^(?:WARNING|ERROR) *:/i.test(line))) {
    return { error: "Cụm phải báo HA Health Status OK. Xử lý lỗi HA trước khi xuất cấu hình." };
  }
  if (oneValue(ha, "model")?.toLowerCase() !== model.replace(/^FG-/, "FortiGate-").toLowerCase() ||
    oneValue(ha, "mode")?.toLowerCase() !== "ha a-p" ||
    oneValue(ha, "group name") !== groupName || oneValue(ha, "group id") !== groupId) {
    return { error: "Model, chế độ Active/Passive hoặc group trong kết quả HA khác thiết kế." };
  }
  const pickupLine = singleHeading(ha, /^ses_pickup *:/i);
  const overrideLine = singleHeading(ha, /^override *:/i);
  const pickupState = /^ses_pickup *: *(enable|disable)(?: *, *ses_pickup_delay=(?:enable|disable))?$/i.exec(ha[pickupLine] ?? "")?.[1];
  if (pickupLine < 0 || pickupLine >= configAt || pickupState?.toLowerCase() !== (sessionPickup ? "enable" : "disable")) {
    return { error: "Đối chiếu dòng ses_pickup trong kết quả HA với lựa chọn đồng bộ phiên." };
  }
  if (overrideLine < 0 || overrideLine >= configAt || !/^override *: *disable$/i.test(ha[overrideLine])) {
    return { error: "Cần dòng override: disable trong kết quả HA theo cấu hình dựng cặp." };
  }
  const systemChange = oneValue(system, "cluster state change time");
  const haChange = oneValue(ha, "cluster state change time");
  if (systemChange && haChange && systemChange !== haChange) {
    return { error: "Thời điểm đổi trạng thái HA khác nhau. Chạy lại hai lệnh liên tiếp trên Primary hiện tại." };
  }
  const vcluster = /^vcluster 1 *: *(work|standby) ([0-9.]+)$/i.exec(ha[vclusterAt + 1] ?? "");
  const expectedState = localRole === "primary" ? "work" : "standby";
  if (vclusterCount.exec(ha[vclusterAt])?.[1] !== "1" || vcluster?.[1].toLowerCase() !== expectedState ||
    !isUnicastIpv4(vcluster[2]) || ha.length !== vclusterAt + 4) {
    return { error: vm ? "Cần một vcluster. Đối chiếu trạng thái work trên Primary và standby trên Secondary."
      : "Chạy lệnh trên node Primary. Kết quả phải có một vcluster và vcluster 1 ở trạng thái work." };
  }
  if (vm) {
    const header = singleHeading(ha, /^unicast_hb *:/i);
    const unicast = /^unicast_hb: *peerip=([0-9.]+), *myip=([0-9.]+), *hasync_port='([a-z0-9]+)'$/i.exec(ha[header] ?? "");
    const localAddress = vm.side === "a" ? vm.addressA : vm.addressB;
    const peerAddress = vm.side === "a" ? vm.addressB : vm.addressA;
    if (header < 0 || header >= configAt || unicast?.[1] !== peerAddress || unicast[2] !== localAddress || unicast[3] !== vm.port) {
      return { error: "Dòng unicast_hb chưa khớp. Kiểm tra IP hai đầu và vNIC heartbeat rồi đọc lại." };
    }
    const { error } = readFgcpVmHeartbeatInterface(heartbeatConfig, vm.port, { address: localAddress, mask: vm.mask }, true);
    if (error) return { error };
  }
  const members = readMembers(ha, vclusterAt, target);
  const roles = ha.slice(vclusterAt + 2).map((line) => vclusterRole.exec(line));
  const primarySerial = roles.find((row) => row?.[1].toLowerCase() === "primary" && row[3] === "0")?.[2];
  const secondarySerial = roles.find((row) => row?.[1].toLowerCase() === "secondary" && row[3] === "1")?.[2];
  if (!members || !primarySerial || !secondarySerial || (localRole === "primary" ? primarySerial : secondarySerial) !== localSerial) {
    return { error: "Cần đúng hai member của thiết kế và vai trò nhất quán theo serial trên console." };
  }
  const serials = new Set([members.a.serial, members.b.serial]);
  if (!serials.has(primarySerial) || !serials.has(secondarySerial) || primarySerial === secondarySerial ||
    ![members.a, members.b].every(({ hostname, serial, role }) =>
      (!role || role === (serial === primarySerial ? "primary" : "secondary")) &&
      ((hostname === localHostname) === (serial === localSerial)))) {
    return { error: "Đối chiếu serial, hostname và vai trò hai member trong danh sách HA." };
  }

  const config = ha.slice(configAt + 1, heartbeatAt);
  const localStats = config.findIndex((line) => otherStats.test(line));
  if (!checksumsInSync(localStats === -1 ? config : config.slice(0, localStats), serials)) {
    return { error: "Cần cả hai serial in-sync và checksum khớp nếu có. Chạy lại lệnh nếu trạng thái member đã quá 5 phút." };
  }
  const heartbeat = ha.slice(heartbeatAt + 1, members.start);
  const other = heartbeat.findIndex((line) => otherStats.test(line));
  const expectedLinks = new Map<string, readonly number[] | undefined>(profile?.heartbeat.map((name, index) =>
    [name, profile.heartbeatMbps[index]]) ?? [[vm!.port, undefined]]);
  if (!heartbeatsUp(other === -1 ? heartbeat : heartbeat.slice(0, other), serials, expectedLinks)) {
    const links = [...expectedLinks].map(([name, rates]) => rates ? `${name} ở ${rates.join("/")} Mbps` : name).join(" và ");
    return { error: `Cần ${links} cùng Up trên cả hai member. Chạy lại lệnh nếu HBDEV stats đã quá 5 phút.` };
  }

  return { observation: { primary: members.a.serial === primarySerial ? "a" : "b",
    serialA: members.a.serial, serialB: members.b.serial, hostnameA, hostnameB, model, version, build, groupName, groupId, sessionPickup,
    ...(hardwareRevision ? { hardwareRevision } : {}),
    ...(profile && (target.heartbeat1 !== undefined || target.heartbeat2 !== undefined) ? { heartbeat: profile.heartbeat } : {}) },
    ...(resources ? { resources } : {}) };
}
