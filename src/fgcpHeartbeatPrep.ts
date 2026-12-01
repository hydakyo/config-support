import type { FactoryPlan } from "./factory.ts";
import { fgcpOobPorts } from "./fgcpOob.ts";
import { fortiRefcountCommands, readFortiRefcount, type FortiRefTarget } from "./fortiRefcount.ts";
import { fortiDiscoveryMaxLength, fortiosStatements, readFortiDiscovery } from "./fortiShowParser.ts";
import { parseFortinetIdentity } from "./identityFirewalls.ts";
import type { DeviceCatalogEntry } from "./model.ts";

export const fgcpHeartbeatPrepMaxLength = fortiDiscoveryMaxLength;

export interface FgcpHeartbeatPrep {
  model: string;
  version: string;
  build: string;
  hardwareRevision?: string;
  serial: string;
  hostname: string;
  ports: readonly [string, string];
  lan: FactoryPlan["lan"];
  heartbeatRefsChecked?: true;
  oobPort?: string;
}

type Result = { checked: FgcpHeartbeatPrep; error?: never } | { error: string; checked?: never };

const systemCommand = "get system status";
const hardwareCommand = "get hardware status";
const membershipCommands = ["show system virtual-switch", "show system switch-interface", "show system interface", "show system dhcp server"];
const prompt = /^([A-Za-z0-9_.-]{1,253})(?: *\(root\))? *# *(.*)$/i;
const unexpectedPrompt = /^(?:[A-Za-z0-9_.-]{1,253}(?: *\([^()\r\n]*\))*)? *#(?: |$)/;
const serialPattern = /^[A-Z0-9]{16}$/;
const interfaceNamePattern = /^[a-z][a-z0-9_.-]{0,14}(?![\s\S])/;
const unsafeCapture = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--[ \t]*more[ \t]*--/iu;
const commandError = /^(?:command fail|command parse error|unknown action|permission denied|access denied|entry is not found|return code|(?:error|warning) *:)/i;
const incomplete = "Dán các kết quả đầy đủ theo thứ tự, có dòng lệnh và hostname từ cùng console FortiGate standalone. Bỏ lọc và phân trang.";

function isDedicatedHeartbeat(name: string): boolean {
  return name === "ha" || name === "ha1" || name === "ha2";
}

function preparationRefTargets(dataPorts: string[], oobPort?: string): FortiRefTarget[] {
  const ports = oobPort ? [...dataPorts, oobPort] : dataPorts;
  return ports.map<FortiRefTarget>((port) => `interface/${port}`);
}

export function fgcpHeartbeatPrepCommands(device: DeviceCatalogEntry, ports: readonly [string, string], oobPort?: string): string[] {
  const targets = preparationRefTargets(ports.filter((name) => !isDedicatedHeartbeat(name)), oobPort);
  return [systemCommand, ...(device.hardwareRevision ? [hardwareCommand] : []),
    ...(targets.length ? membershipCommands : []), ...fortiRefcountCommands(targets)];
}

function readTranscript(text: string, commands: readonly string[]) {
  if (text.length > fgcpHeartbeatPrepMaxLength || unsafeCapture.test(text)) return;
  const statements = fortiosStatements(text.replace(/\r\n?/g, "\n"));
  if (!statements) return;
  const lines = statements.map((line) => line.trim()).filter(Boolean);
  const bodies: string[][] = [];
  const echoes: string[] = [];
  let hostname: string | undefined;
  let closingPrompt: string | undefined;
  for (const [index, line] of lines.entries()) {
    const match = prompt.exec(line.replace(/[ \t]+/g, " "));
    if (!match) {
      const body = bodies.at(-1);
      if (!body || commandError.test(line) || unexpectedPrompt.test(line)) return;
      body.push(line);
      continue;
    }
    const [, host, command] = match;
    if (hostname && hostname.toLowerCase() !== host.toLowerCase()) return;
    hostname ??= host;
    if (!command && index === lines.length - 1) {
      closingPrompt = line;
      break;
    }
    if (command.toLowerCase() !== commands[bodies.length]) return;
    bodies.push([]);
    echoes.push(line);
  }
  if (hostname && bodies.length === commands.length && bodies.every((body) => body.length)) return { hostname, bodies, echoes, closingPrompt };
}

function statusValue(lines: readonly string[], key: string): string | undefined {
  const values = lines.flatMap((line) => {
    const separator = line.indexOf(":");
    return separator > 0 && line.slice(0, separator).trim().toLowerCase() === key ? [line.slice(separator + 1).trim()] : [];
  });
  if (values.length === 1) return values[0];
}

export function readFgcpHeartbeatPrep(text: string, device: DeviceCatalogEntry, ports: readonly [string, string], oobPort?: string): Result {
  if (device.os !== "FortiOS" || !device.fortios || device.cloudProvider || device.hypervisor || new Set(ports).size !== 2 ||
    !ports.every((name) => interfaceNamePattern.test(name) && device.ports.some((port) =>
      port.name === name && (isDedicatedHeartbeat(name) ? port.role === "HA riêng" : port.physical && port.cliNameVerified !== false)))) {
    return { error: "Chọn hai cổng heartbeat riêng theo danh mục của FortiGate." };
  }
  if (oobPort && (!fgcpOobPorts(device).some(({ name }) => name === oobPort) || ports.includes(oobPort))) {
    return { error: "Chọn cổng OOB riêng có trong danh mục của FortiGate." };
  }
  const commands = fgcpHeartbeatPrepCommands(device, ports, oobPort);
  const capture = readTranscript(text, commands);
  if (!capture) return { error: incomplete };
  const { hostname, bodies, echoes, closingPrompt } = capture;
  const identityCount = device.hardwareRevision ? 2 : 1;
  const [system] = bodies;
  const identity = parseFortinetIdentity(bodies.slice(0, identityCount).flat().join("\n"));
  if (identity && "error" in identity) return { error: identity.error };
  const detected = identity?.identity;
  if (!detected || detected.os !== "FortiOS" || detected.model !== device.model || detected.version !== device.version ||
    detected.build !== device.build || detected.hardwareRevision !== device.hardwareRevision ||
    !/\(GA(?:\.[MF])?\)$/i.test(statusValue(system, "version") ?? "")) {
    const hardware = device.hardwareRevision ? ` · ${device.hardwareRevision}` : "";
    return { error: `Kết quả cần đúng ${device.model} · FortiOS ${device.version} build ${device.build} GA${hardware}.` };
  }
  const serial = statusValue(system, "serial-number");
  if (!serial || !serialPattern.test(serial) || statusValue(system, "hostname")?.toLowerCase() !== hostname.toLowerCase()) {
    return { error: "Kiểm tra serial và hostname trong get system status của đúng node." };
  }
  if (detected.scopeIssue || !/^standalone$/i.test(statusValue(system, "current ha mode") ?? "") ||
    !/^nat$/i.test(statusValue(system, "operation mode") ?? "") || !/^root$/i.test(statusValue(system, "current virtual domain") ?? "") ||
    !/^disable$/i.test(statusValue(system, "virtual domain configuration") ?? "") ||
    !/^1 in NAT mode, *0 in TP mode$/i.test(statusValue(system, "virtual domains status") ?? "")) {
    return { error: "Cần FortiGate standalone ở chế độ NAT, VDOM root và tắt multi-VDOM trước khi chuẩn bị heartbeat." };
  }
  const checked: FgcpHeartbeatPrep = { model: device.model, version: device.version, build: device.build,
    ...(device.hardwareRevision ? { hardwareRevision: device.hardwareRevision } : {}),
    serial, hostname, ports: [ports[0], ports[1]], lan: [] };
  const dataPorts = ports.filter((name) => !isDedicatedHeartbeat(name));
  const targets = preparationRefTargets(dataPorts, oobPort);
  if (!targets.length) return { checked };
  if (!closingPrompt) return { error: incomplete };

  const refStart = identityCount + membershipCommands.length;
  const discovery = readFortiDiscovery(bodies.slice(identityCount, refStart).flatMap((body, index) =>
    [echoes[identityCount + index], ...body]).join("\n"), { allowEmptyFortiLink: true });
  if (discovery.error) return { error: discovery.error };
  if (!discovery.hasBothLanTables || !discovery.hasFullInterfaceTable || !discovery.hasDhcpTable) {
    return { error: "Đọc đủ hai bảng LAN switch, bảng interface và bảng DHCP server từ cùng FortiGate." };
  }
  const refs = readFortiRefcount([
    ...bodies.slice(refStart).flatMap((body, index) => [echoes[refStart + index], ...body]), closingPrompt,
  ].join("\n"), hostname, targets, true);
  if ("error" in refs) return { error: refs.error.replace("Primary ", "node ") };
  if (oobPort) {
    const physical = discovery.physicalInterfaces?.find(({ name }) => name === oobPort);
    if (physical?.mode !== "static" || physical.hasDhcpRelay || physical.hasSecondaryIpv4 || physical.hasIpv6 ||
      discovery.switches.some(({ members }) => members.includes(oobPort)) ||
      discovery.otherMembership?.some(({ members }) => members.includes(oobPort)) ||
      discovery.fortilinkObject?.members.includes(oobPort) || discovery.dhcp.some(({ interface: name }) => name === oobPort) ||
      discovery.interfaceParents?.some(({ parent }) => parent === oobPort) || refs.reports[`interface/${oobPort}`]?.length !== 0) {
      return { error: `Cổng ${oobPort} cần là cổng vật lý riêng trong root, IPv4 tĩnh, refcnt bằng 0 và không có DHCP, IPv6 hay interface con.` };
    }
    checked.oobPort = oobPort;
  }
  for (const port of dataPorts) {
    const physical = discovery.physicalInterfaces?.find(({ name }) => name === port);
    const membership = discovery.otherMembership?.find(({ members }) => members.includes(port));
    if (membership || discovery.fortilinkObject?.members.includes(port)) {
      return { error: `Cổng ${port} còn thuộc ${membership?.name ?? "FortiLink"}. Giải phóng cổng qua console rồi đọc lại.` };
    }
    if (discovery.interfaceParents?.some(({ parent }) => parent === port) ||
      discovery.dhcp.some(({ interface: name }) => name === port)) {
      return { error: `Cổng ${port} còn interface con hoặc DHCP server. Xử lý tham chiếu rồi đọc lại.` };
    }
    if (physical?.mode !== "static" || physical.hasIpv4 || physical.hasSecondaryIpv4 || physical.hasIpv6 || physical.hasDhcpRelay) {
      return { error: `Cổng ${port} cần là interface vật lý ở root, IP tĩnh chưa cấp địa chỉ và không bật DHCP relay. Đọc lại sau khi đối chiếu qua console.` };
    }
  }
  const lan: FactoryPlan["lan"] = [];
  for (const { name, type, members } of discovery.switches) {
    const remove = members.filter((member) => dataPorts.includes(member)).sort();
    if (!remove.length) continue;
    if ((name !== "lan" && name !== "internal") || remove.length === members.length ||
      members.some((member) => !device.ports.some((port) => port.physical && port.name === member)) ||
      !discovery.interfaceObjects?.includes(name)) {
      return { error: `Kiểm tra switch ${name} và các member theo danh mục. Giữ ít nhất một member trong switch sau khi tháo các cổng heartbeat.` };
    }
    lan.push({ name, type, remove, deleteSwitch: false });
  }
  for (const port of dataPorts) {
    const rows = refs.reports[`interface/${port}`];
    const link = lan.find(({ remove }) => remove.includes(port));
    if (!rows?.length) {
      if (link || !rows) return { error: `Refcnt của ${port} chưa khớp bảng member LAN. Đọc lại cả hai trên cùng node.` };
      continue;
    }
    // FortiOS can report a software switch member through the virtual-switch table alias.
    const other = rows.find(({ kind, id, table }) => !link || kind !== "membership" || id !== link.name ||
      (table !== "system.virtual-switch" && (link.type !== "software" || table !== "system.switch-interface")));
    if (other) return { error: `Refcnt của ${port} còn tham chiếu ${other.table} ngoài membership LAN đã đọc. Xử lý trên đúng node rồi đọc lại.` };
  }
  return { checked: { ...checked, lan, ...(dataPorts.length ? { heartbeatRefsChecked: true } : {}) } };
}
