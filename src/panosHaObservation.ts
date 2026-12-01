import { integerInRange, isUnicastIpv4, validHostname } from "./validator.ts";

type Node = "a" | "b";
type Role = "active" | "passive";

export interface PanosHaObservation {
  active: Node;
  vm?: { key: string; serialA: string; serialB: string };
}

interface Target {
  hostname: string;
  management: string;
}

interface ExpectedPair {
  groupId: string;
  model: string;
  version: string;
  a: Target;
  b: Target;
  branchPorts?: { backup: string; data: string };
  ha2Transport?: "ethernet" | "udp";
  pa800Links?: { ha1: Record<Node, string> };
  vmLinks?: { backupPort: string; dataPort: string; backupIp: Record<Node, string> };
}

interface OutputLine {
  indent: number;
  text: string;
}

interface Prompt {
  host?: string;
  role?: string;
}

interface Capture {
  groupId: string;
  indent: number;
  opening?: Prompt;
  closing?: Prompt;
  lines: OutputLine[];
}

interface OutputField {
  key: string;
  value: string;
  lines: OutputLine[];
}

export const panosHaStateCommand = "show high-availability all";
export const panosHaObservationMaxLength = 32 * 1024;

const fullOutput = `Dán hai kết quả đầy đủ của \`${panosHaStateCommand}\`, mỗi firewall một kết quả. Bỏ lọc và tắt phân trang ở phiên CLI trước khi sao chép.`;
const groupHeading = /^Group +(\d+) *:/i;
const cliPrompt = /^(?:[\w.-]+@)?(?<host>[\w.-]+)(?: ?\((?<role>[a-z-]+)\))? *(?<mode>[>#]) *(?<command>.*)$/i;
const unsafeOutput = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|-- *more *--/iu;

function splitOutput(text: string): [Capture, Capture] | undefined {
  const captures: Capture[] = [];
  let current: Capture | undefined;
  let opening: Prompt | undefined;

  for (const raw of text.split("\n")) {
    const line = raw.replace(/\t/g, "  ").replace(/\u00a0/g, " ").trimEnd();
    const content = line.trimStart();
    if (!content) continue;
    const indent = line.length - content.length;
    const prompt = cliPrompt.exec(content)?.groups;
    const command = (prompt?.command ?? content).replace(/ +/g, " ").toLowerCase();
    if (prompt?.mode === "#") return;
    if (command === panosHaStateCommand) {
      if (opening) return;
      opening = { host: prompt?.host, role: prompt?.role };
      continue;
    }
    if (prompt) {
      if (command || opening || !current?.opening?.host || current.closing) return;
      current.closing = { host: prompt.host, role: prompt.role };
      continue;
    }
    if (command.startsWith("show high-availability ")) return;

    const group = groupHeading.exec(content);
    if (group && (opening || !current || indent <= current.indent)) {
      if (captures.length === 2) return;
      current = { groupId: group[1], indent, opening, lines: [] };
      captures.push(current);
      opening = undefined;
    } else {
      if (opening || !current || current.closing || indent <= current.indent) return;
      current.lines.push({ indent, text: content });
    }
  }

  if (opening || captures.length !== 2) return;
  const [first, second] = captures;
  if (Boolean(first.opening) !== Boolean(second.opening) || Boolean(first.opening?.host) !== Boolean(second.opening?.host)) return;
  return [first, second];
}

// Keep each field in its own section so a link state cannot supply a node state.
function directFields(lines: OutputLine[]): OutputField[] {
  const indent = lines.reduce((minimum, line) => Math.min(minimum, line.indent), Infinity);
  const fields: OutputField[] = [];
  let current: OutputField | undefined;
  for (const line of lines) {
    if (line.indent > indent) {
      current?.lines.push(line);
      continue;
    }
    const separator = line.text.indexOf(":");
    current = undefined;
    if (separator < 0) continue;
    const key = line.text.slice(0, separator).trimEnd().replace(/ +/g, " ").toLowerCase();
    current = { key, value: line.text.slice(separator + 1).trim().toLowerCase(), lines: [] };
    fields.push(current);
  }
  return fields;
}

function singleField(fields: OutputField[], key: string): OutputField | undefined {
  const candidates = fields.filter((field) => field.key === key);
  return candidates.length === 1 ? candidates[0] : undefined;
}

function managementIp(value: string | undefined): string | undefined {
  const [address, prefix, extra] = (value ?? "").split("/");
  if (extra !== undefined || !isUnicastIpv4(address) || (prefix !== undefined && !integerInRange(prefix, 1, 32))) return;
  return address;
}

function matchesObservedAddress(observed: string | undefined, configured: string): boolean {
  const address = managementIp(observed);
  return address !== undefined && address === managementIp(configured) &&
    (!observed?.includes("/") || observed === configured);
}

function readNode(section: OutputField) {
  const fields = directFields(section.lines);
  const identity = directFields(singleField(fields, "device information")?.lines ?? []);
  const version = directFields(singleField(fields, "version information")?.lines ?? []);
  const state = singleField(fields, "state")?.value;
  const role = /^(active|passive)(?: \(last [^()]+\))?$/.exec(state ?? "")?.[1] as Role | undefined;
  return {
    role,
    mode: singleField(fields, "mode")?.value,
    connection: singleField(fields, "connection status")?.value,
    model: singleField(identity, "model")?.value,
    managementCidr: singleField(identity, "management ipv4 address")?.value,
    build: singleField(version, "build release")?.value,
  };
}

const primaryLinks = new Map([
  ["ha1 control link information", "HA1"],
  ["ha1 backup control link information", "HA1 Backup"],
  ["ha2 data link information", "HA2"],
]);

function downLink(section: OutputField) {
  for (const field of directFields(section.lines)) {
    const name = primaryLinks.get(field.key);
    if (name && field.lines.some(({ text }) => /^(?:link state *: *down\b|connection down\b)/i.test(text))) return name;
  }
}

function downHa2Keepalive(fields: OutputField[]) {
  const link = singleField(fields, "ha2 data link information");
  return link?.lines.some(({ text }) => /^keep-alive\b.*\bstatus\s*:?\s*(?:down|off|unknown)\b/i.test(text));
}

function readPa800Links(local: OutputField, peer: OutputField, node: Node,
  targets: Record<Node, Target>, ha1: Record<Node, string>): string | undefined {
  const localFields = directFields(local.lines);
  const peerFields = directFields(peer.lines);
  const backupHeading = "ha1 backup control link information";
  const peerNode = node === "a" ? "b" : "a";
  for (const [heading, port, cidr] of [
    ["ha1 control link information", "dedicated-ha1", `${ha1[node]}/30`],
    [backupHeading, "management", targets[node].management],
    ["ha2 data link information", "dedicated-ha2"],
  ]) {
    const link = directFields(singleField(localFields, heading)?.lines ?? []);
    const label = primaryLinks.get(heading);
    if (singleField(link, "interface")?.value !== port ||
        !/^up(?:\s*;.*)?$/.test(singleField(link, "link state")?.value ?? "")) {
      return `Node ${node.toUpperCase()} cần cổng ${port} và Link State Up trong bảng ${label}.`;
    }
    const shownIp = singleField(link, "ip address")?.value.split(";", 1)[0].trim();
    if (cidr && !matchesObservedAddress(shownIp, cidr)) {
      return `Node ${node.toUpperCase()} có IP ${label} khác thiết kế đã nhập.`;
    }
  }

  const backup = singleField(peerFields, backupHeading);
  const report = backup?.lines ?? [];
  const indent = report.reduce((minimum, line) => Math.min(minimum, line.indent), Infinity);
  const connections = report.filter((line) => line.indent === indent && /^connection\s/i.test(line.text));
  const backupIp = singleField(directFields(report), "ip address")?.value.split(";", 1)[0].trim();
  if (connections.length !== 1 || !/^connection up(?:\s*;.*)?$/i.test(connections[0].text) ||
      !matchesObservedAddress(backupIp, targets[peerNode].management)) {
    return "HA1 Backup cần báo Connection up và đúng IP MGT của peer trong cả hai kết quả.";
  }
  if (!/^complete\s*;\s*type\s*:\s*ethernet$/.test(singleField(localFields, "state synchronization")?.value ?? "")) {
    return "HA2 cần đồng bộ phiên hoàn tất qua Ethernet. Đối chiếu State Synchronization và loại transport.";
  }
  if (downHa2Keepalive(localFields) || downHa2Keepalive(peerFields)) {
    return "HA2 keepalive chưa Up. Kiểm tra trạng thái trên hai node rồi đọc lại.";
  }
}

function readCapture(capture: Capture, expected: ExpectedPair, addresses: Record<Node, string>): { node: Node; role: Role } | { error: string } {
  if (capture.groupId !== expected.groupId) return { error: "Group ID trong hai kết quả cần khớp Group ID của cặp đã nhập." };
  const fields = directFields(capture.lines);
  const localSection = singleField(fields, "local information");
  const peerSection = singleField(fields, "peer information");
  const synchronization = singleField(fields, "configuration synchronization");
  if (!localSection || !peerSection || !synchronization) return { error: fullOutput };

  const local = readNode(localSection);
  const peer = readNode(peerSection);
  const link = downLink(localSection) ?? downLink(peerSection);
  if (link) return { error: `${link} đang báo Down. Kiểm tra đường HA và đọc lại hai node trước khi xuất cấu hình dùng chung.` };
  const groupModes = fields.filter(({ key }) => key === "mode");
  if (groupModes.length > 1 || groupModes.some(({ value }) => value !== "active-passive") ||
      local.mode !== "active-passive" || peer.mode !== "active-passive") {
    return { error: "Local Information và Peer Information cần có Mode Active-Passive trên cả hai kết quả." };
  }
  if (peer.connection !== "up") return { error: "Peer Information cần báo Connection status up. Kiểm tra HA1 và thu lại kết quả từ cả hai node." };
  if (!local.role || !peer.role || local.role === peer.role) {
    return { error: "Mỗi kết quả cần có một node active và một node passive. Chờ vai trò ổn định rồi chạy lại lệnh trên cả hai." };
  }
  const model = expected.model.toLowerCase();
  const release = expected.version.toLowerCase();
  if (local.model !== model || peer.model !== model || local.build !== release || peer.build !== release) {
    return { error: "Model và Build Release của cả hai node cần khớp model và firmware đã chọn, gồm cả hậu tố hotfix." };
  }
  const localIp = managementIp(local.managementCidr);
  const node = localIp === addresses.a ? "a" : localIp === addresses.b ? "b" : undefined;
  if (!node || managementIp(peer.managementCidr) !== addresses[node === "a" ? "b" : "a"]) {
    return { error: "Địa chỉ Management IPv4 của local và peer cần khớp hai IP quản trị đã nhập." };
  }
  for (const prompt of [capture.opening, capture.closing]) {
    if (prompt?.host && (prompt.host.toLowerCase() !== expected[node].hostname.toLowerCase() || (prompt.role && prompt.role.toLowerCase() !== local.role))) {
      return { error: "Hostname hoặc vai trò ở dấu nhắc CLI chưa khớp node local. Sao chép lại sau khi kiểm tra đúng console và vai trò." };
    }
  }

  if (expected.branchPorts) {
    const localFields = directFields(localSection.lines);
    for (const [heading, port] of [
      ["ha1 control link information", "management"],
      ["ha1 backup control link information", expected.branchPorts.backup],
      ["ha2 data link information", expected.branchPorts.data],
    ]) {
      const reported = localFields.filter(({ key }) => key === heading).flatMap(({ lines }) => directFields(lines))
        .filter(({ key }) => key === "interface");
      if (reported.length && (reported.length !== 1 || reported[0].value !== port)) {
        return { error: `Node ${node.toUpperCase()} báo cổng ${primaryLinks.get(heading)} khác thiết kế. Đối chiếu cổng ${port} rồi đọc lại.` };
      }
    }
  }

  if (expected.ha2Transport) {
    const accept = new RegExp(`^complete(?:\\s*;\\s*type\\s*:\\s*${expected.ha2Transport})?$`);
    const transport = expected.ha2Transport === "ethernet" ? "Ethernet" : "UDP";
    for (const section of [localSection, peerSection]) {
      const states = directFields(section.lines).filter(({ key }) => key === "state synchronization");
      if (states.some(({ value }) => value && !accept.test(value))) {
        return { error: `HA2 cần đồng bộ phiên hoàn tất qua ${transport}. Đối chiếu State Synchronization và loại transport.` };
      }
    }
  }

  if (expected.pa800Links) {
    if (!capture.opening?.host) {
      return { error: `Giữ dấu nhắc có hostname và lệnh ${panosHaStateCommand} ở đầu mỗi kết quả PA-800.` };
    }
    const peerNode = node === "a" ? "b" : "a";
    if (!matchesObservedAddress(local.managementCidr, expected[node].management) ||
        !matchesObservedAddress(peer.managementCidr, expected[peerNode].management)) {
      return { error: "Prefix Management IPv4 của local hoặc peer khác thiết kế đã nhập." };
    }
    const error = readPa800Links(localSection, peerSection, node, expected, expected.pa800Links.ha1);
    if (error) return { error };
  }

  if (expected.vmLinks) {
    const { backupPort, dataPort, backupIp } = expected.vmLinks;
    const peerNode = node === "a" ? "b" : "a";
    for (const [seen, target] of [[local, expected[node]], [peer, expected[peerNode]]] as const) {
      if (seen.managementCidr?.includes("/") && seen.managementCidr !== target.management) {
        return { error: "Prefix của Management IPv4 trên VM khác thiết kế đã nhập." };
      }
    }
    const localFields = directFields(localSection.lines);
    for (const [heading, port] of [
      ["ha1 control link information", "management"],
      ["ha1 backup control link information", backupPort],
      ["ha2 data link information", dataPort],
    ]) {
      const link = directFields(singleField(localFields, heading)?.lines ?? []);
      const shown = singleField(link, "interface")?.value;
      if (shown !== port || !/^up\b/.test(singleField(link, "link state")?.value ?? "")) {
        return { error: `Kết quả của node ${node.toUpperCase()} cần cổng ${port} và Link State Up trong bảng ${primaryLinks.get(heading)}.` };
      }
      if (heading === "ha1 backup control link information" &&
          singleField(link, "ip address")?.value.split(";", 1)[0].trim() !== backupIp[node]) {
        return { error: "Địa chỉ HA1 Backup của VM khác địa chỉ /30 đã khai báo." };
      }
    }
    const peerFields = directFields(peerSection.lines);
    const backupLink = singleField(peerFields, "ha1 backup control link information");
    if (!backupLink || !backupLink.lines.some(({ text }) => /^connection up(?:;.*)?$/i.test(text)) ||
        managementIp(singleField(directFields(backupLink.lines), "ip address")?.value) !== managementIp(backupIp[peerNode])) {
      return { error: "HA1 Backup cần báo Connection up và đúng IP của peer trên cả hai VM. Kiểm tra mạng ảo HA1 Backup." };
    }
    const state = singleField(localFields, "state synchronization")?.value;
    if (!state || !/^complete\s*;\s*type\s*:\s*ethernet$/.test(state)) {
      return { error: "HA2 cần đồng bộ phiên hoàn tất qua Ethernet. Đối chiếu State Synchronization và loại transport." };
    }
    if (downHa2Keepalive(peerFields)) {
      return { error: "HA2 keepalive chưa Up. Kiểm tra Dashboard hoặc show high-availability ha2_keepalive trên cả hai VM." };
    }
  }

  const sync = directFields(synchronization.lines);
  if (singleField(sync, "enabled")?.value !== "yes" || singleField(sync, "running configuration")?.value !== "synchronized") {
    return { error: "Configuration Synchronization cần báo Enabled yes và Running Configuration synchronized trên cả hai node." };
  }
  return { node, role: local.role };
}

export function readPanosHaObservation(text: string, expected: ExpectedPair): PanosHaObservation | { error: string } {
  const a = managementIp(expected.a.management);
  const b = managementIp(expected.b.management);
  if (!a || !b || a === b || !validHostname(expected.a.hostname) || !validHostname(expected.b.hostname) ||
      expected.a.hostname.toLowerCase() === expected.b.hostname.toLowerCase() || !integerInRange(expected.groupId, 1, 63)) {
    return { error: "Hoàn thành Group ID, hostname và IP quản trị riêng của hai node trước khi đọc trạng thái HA." };
  }
  if (expected.pa800Links) {
    const { ha1 } = expected.pa800Links;
    if (!isUnicastIpv4(ha1.a) || !isUnicastIpv4(ha1.b) || new Set([a, b, ha1.a, ha1.b]).size !== 4) {
      return { error: "Hoàn thành cặp IP riêng của đường HA1 trước khi đọc trạng thái HA." };
    }
  }
  if (text.length > panosHaObservationMaxLength) return { error: `Output dài hơn ${panosHaObservationMaxLength} ký tự. ${fullOutput}` };
  const normalized = text.replace(/\r\n/g, "\n");
  if (unsafeOutput.test(normalized)) return { error: fullOutput };
  const captures = splitOutput(normalized);
  if (!captures) return { error: fullOutput };

  const first = readCapture(captures[0], expected, { a, b });
  if ("error" in first) return first;
  const second = readCapture(captures[1], expected, { a, b });
  if ("error" in second) return second;
  if (first.node === second.node || first.role === second.role) {
    return { error: "Cần một kết quả từ node A và một từ node B với vai trò đối ứng tại cùng thời điểm." };
  }
  return { active: first.role === "active" ? first.node : second.node };
}
