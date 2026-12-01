import { integerInRange, validHostname } from "./validator.ts";

export interface VpcObservation {
  primary: "a" | "b";
  aCount: number;
  bCount: number;
}

interface ExpectedPair {
  hostname: string;
  peerHostname: string;
  domainId: string;
  peerLinkId: string;
}

interface Capture {
  hostname?: string;
  lines: string[];
  echoed?: boolean;
}

type Role = "primary" | "secondary";

interface Brief {
  electedRole: Role;
  operationalRole: Role;
  count: number;
}

export const vpcBriefCommand = "show vpc brief";
export const vpcObservationMaxLength = 16_000;

const fullOutput = `Dán hai kết quả đầy đủ của \`${vpcBriefCommand}\`, mỗi Nexus một kết quả. Tắt phân trang và bỏ lọc trước khi sao chép.`;
const command = /^(?:(?:([\w.-]+)(?: ?\([\w-]+\))?)?[#>] *)?(?:show|sh) vpc (?:brief|bri)$/i;
const prompt = /^(?:([\w.-]+)(?: ?\([\w-]+\))?)?[#>]$/;
const legend = /^Legend: *(?:\(\*\)(?: *[-–—] local vPC is down, forwarding via vPC peer-link)?)?$/i;
const legendNote = /^(?:\(\*\) *)?[-–—] local vPC is down, forwarding via vPC peer-link$/i;
const peerLinkHeading = /^vPC Peer-link status$/i;
const peerLinkHeader = /^id Port Status Active vlans$/i;
const vpcHeading = /^vPC status$/i;
const vpcHeader = /^id Port Status Consistency Reason Active vlans$/i;
const separator = /^[-–—]+(?: [-–—]+)*$/;
const vpcAdvice = /^Please check "show vpc consistency-parameters vpc(?: <vpc-num>| )?" for the consistency reason of down vpc and for type-2 consistency reasons for any vpc\.$/i;
const summaryField = /^([a-z][a-z0-9 -]*?) *: *(.*)$/i;
const requiredFields = [
  "vpc domain id", "peer status", "vpc keep-alive status", "configuration consistency status",
  "per-vlan consistency status", "type-2 consistency status", "vpc role", "number of vpcs configured",
];
const inconsistencyReasons = [
  "configuration consistency reason", "configuration inconsistency reason",
  "per-vlan inconsistency reason", "type-2 consistency reason", "type-2 inconsistency reason",
];
const optionalFields = new Set([
  "peer gateway", "peer gateway excluded vlans", "peer gateway excluded bridge-domains",
  "dual-active excluded vlans", "dual-active excluded vlans and bds", "graceful consistency check",
  "auto-recovery status", "delay-restore status", "delay-restore svi status", "delay-restore orphan-port status",
  "delay-restore orphan ports status", "operational layer3 peer-router", "virtual-peerlink mode", "track object",
  "self-isolation", ...inconsistencyReasons,
]);

function summaryKey(key: string): string {
  return key.toLowerCase()
    .replace("number of vpc configured", "number of vpcs configured")
    .replace("vpc keepalive status", "vpc keep-alive status");
}

function readCaptures(lines: readonly string[]): [Capture, Capture] | { error: string } {
  const captures: Capture[] = [];
  let current: Capture | undefined;
  let inTable = false;

  for (const line of lines) {
    if (captures.length === 2) return { error: fullOutput };
    const echo = line.match(command);
    if (echo) {
      const hostname = echo[1]?.toLowerCase();
      if (current && !current.lines.length) {
        if (current.echoed) return { error: fullOutput };
        if (current.hostname && hostname && current.hostname !== hostname) {
          return { error: "Hostname trong prompt và lệnh của một kết quả vPC phải trùng nhau." };
        }
        current.hostname ??= hostname;
      } else {
        if (current) captures.push(current);
        current = { hostname, lines: [] };
      }
      current.echoed = true;
      inTable = false;
      continue;
    }

    const end = line.match(prompt);
    if (end) {
      const hostname = end[1]?.toLowerCase();
      if (!current) {
        current = { hostname, lines: [] };
        continue;
      }
      if (!current.lines.length) return { error: fullOutput };
      if (current.hostname && hostname && current.hostname !== hostname) {
        return { error: "Hostname trong prompt đầu và cuối một kết quả vPC phải trùng nhau." };
      }
      current.hostname ??= hostname;
      captures.push(current);
      current = undefined;
      inTable = false;
      continue;
    }

    const field = inTable ? summaryField.exec(line) : null;
    if (current && inTable && (legend.test(line) || (field && requiredFields.includes(summaryKey(field[1]))))) {
      captures.push(current);
      current = undefined;
      inTable = false;
    }
    current ??= { lines: [] };
    current.lines.push(line);
    inTable ||= peerLinkHeading.test(line);
  }

  if (current) captures.push(current);
  return captures.length === 2 ? [captures[0], captures[1]] : { error: fullOutput };
}

function readSummary(lines: readonly string[]): Map<string, string> | undefined {
  const fields = new Map<string, string>();
  let firstField = 0;
  if (legend.test(lines[0] ?? "")) {
    firstField = legendNote.test(lines[1] ?? "") ? 2 : 1;
  }

  for (const line of lines.slice(firstField)) {
    const field = summaryField.exec(line);
    if (!field) return;
    const key = summaryKey(field[1]);
    if (fields.has(key) || (!requiredFields.includes(key) && !optionalFields.has(key))) return;
    fields.set(key, field[2].toLowerCase());
  }
  if (requiredFields.every((key) => fields.get(key))) return fields;
}

function validVlanList(value: string): boolean {
  return value.split(",").every((part) => {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part);
    return range && integerInRange(range[1], 1, 4094) &&
      (!range[2] || integerInRange(range[2], Number(range[1]) + 1, 4094));
  });
}

function readTable(lines: readonly string[], header: RegExp): string[] | undefined {
  const rows = [...lines];
  if (separator.test(rows[0] ?? "")) rows.shift();
  if (!header.test(rows.shift() ?? "")) return;
  if (separator.test(rows[0] ?? "")) rows.shift();
  return rows;
}

function validVpcTable(lines: readonly string[], count: number): boolean {
  const advice = lines.findIndex((line) => line.startsWith('Please check "show vpc'));
  if (advice >= 0 && !vpcAdvice.test(lines.slice(advice).join(" "))) return false;
  const rows = lines.slice(0, advice < 0 ? undefined : advice);
  if (!rows.length) return count === 0;
  if (/^No vPCs configured\.?$/i.test(rows[0])) return count === 0 && rows.length === 1;
  const data = readTable(rows, vpcHeader);
  if (!data) return false;
  if (count === 0) return !data.length || (data.length === 1 && /^No vPCs configured\.?$/i.test(data[0]));

  const ids = new Set<string>();
  for (const row of data) {
    const entry = /^(\d+) Po(\d+) (?:up|down)\*? (?:success|failed) .+$/i.exec(row);
    if (entry && integerInRange(entry[1], 1, 4096) && integerInRange(entry[2], 1, 4096) && !ids.has(entry[1])) {
      ids.add(entry[1]);
    } else if (!ids.size || !/^(?:configuration(?: [-\d,]+)?|[-\d,]+)$/i.test(row)) {
      return false;
    }
  }
  return ids.size === count;
}

function readBrief(capture: Capture, expected: ExpectedPair, peer: "A" | "B"): Brief | { error: string } {
  const { lines } = capture;
  const peerLink = lines.findIndex((line) => peerLinkHeading.test(line));
  if (peerLink < 0) return { error: `Thiếu bảng vPC Peer-link status của Nexus ${peer}. ${fullOutput}` };
  const fields = readSummary(lines.slice(0, peerLink));
  if (!fields) return { error: `Phần trạng thái vPC của Nexus ${peer} thiếu hoặc trùng trường. ${fullOutput}` };
  if (fields.get("vpc domain id") !== expected.domainId) return { error: `vPC domain ID của Nexus ${peer} không khớp khai báo.` };
  if (fields.get("peer status") !== "peer adjacency formed ok") return { error: `Peer adjacency của Nexus ${peer} chưa hình thành.` };
  if (fields.get("vpc keep-alive status") !== "peer is alive") return { error: `Keepalive của Nexus ${peer} chưa báo peer is alive.` };
  for (const [key, label] of [
    ["configuration consistency status", "Configuration"], ["per-vlan consistency status", "Per-VLAN"],
    ["type-2 consistency status", "Type-2"],
  ]) {
    if (fields.get(key) !== "success") return { error: `${label} consistency của Nexus ${peer} cần báo success.` };
  }
  if (inconsistencyReasons.some((key) => fields.has(key))) {
    return { error: `Output Nexus ${peer} còn báo lý do không đồng nhất cấu hình vPC.` };
  }
  if (fields.has("virtual-peerlink mode") && fields.get("virtual-peerlink mode") !== "disabled") {
    return { error: `Nexus ${peer} cần dùng peer-link vật lý và tắt Virtual-peerlink.` };
  }
  const role = /^(primary|secondary)(?:, operational (primary|secondary))?$/.exec(fields.get("vpc role")!);
  if (!role) return { error: `Vai trò vPC của Nexus ${peer} cần là primary hoặc secondary.` };
  const count = fields.get("number of vpcs configured")!;
  if (!integerInRange(count, 0, 4096)) return { error: `Số nhóm vPC đã cấu hình trên Nexus ${peer} không hợp lệ.` };

  const details = lines.findIndex((line) => vpcHeading.test(line));
  if (details >= 0 && (details <= peerLink || !validVpcTable(lines.slice(details + 1), Number(count)))) {
    return { error: `Bảng vPC status của Nexus ${peer} thiếu hoặc không khớp số nhóm đã khai báo. ${fullOutput}` };
  }
  const rows = readTable(lines.slice(peerLink + 1, details < 0 ? undefined : details), peerLinkHeader);
  const entry = /^1 Po(\d+) (\S+) (.+)$/i.exec(rows?.[0] ?? "");
  if (!rows || !entry || entry[1] !== expected.peerLinkId) {
    return { error: `Bảng peer-link của Nexus ${peer} cần đúng group 1 và Po${expected.peerLinkId}.` };
  }
  if (entry[2].toLowerCase() !== "up") return { error: `Peer-link của Nexus ${peer} chưa up.` };
  const vlanLines = [entry[3], ...rows.slice(1)];
  const activeVlans = vlanLines.join("").replace(/ *(,|-) */g, "$1");
  if (vlanLines.slice(0, -1).some((line) => !/[,\-]$/.test(line)) ||
      rows.slice(1).some((line) => !/^[\d, -]+$/.test(line)) || !validVlanList(activeVlans)) {
    return { error: `Peer-link của Nexus ${peer} thiếu danh sách VLAN đang active. ${fullOutput}` };
  }
  if (count === "0" && activeVlans !== "1") {
    return { error: `Peer-link của Nexus ${peer} cần có duy nhất VLAN 1 active ở bước thiết lập cặp mới.` };
  }
  return { electedRole: role[1] as Role, operationalRole: (role[2] ?? role[1]) as Role, count: Number(count) };
}

export function readVpcObservation(raw: string, expected: ExpectedPair): VpcObservation | { error: string } {
  if (raw.length > vpcObservationMaxLength) {
    return { error: `Output dài hơn ${vpcObservationMaxLength} ký tự. ${fullOutput}` };
  }
  const hostname = expected.hostname.toLowerCase();
  const peerHostname = expected.peerHostname.toLowerCase();
  if (!validHostname(hostname) || !validHostname(peerHostname) || hostname === peerHostname ||
      !integerInRange(expected.domainId, 1, 1000) || !integerInRange(expected.peerLinkId, 1, 4096)) {
    return { error: "Khai báo hai hostname, vPC domain ID và peer-link hợp lệ trước khi kiểm tra output." };
  }
  const normalized = raw.replace(/\r\n/g, "\n");
  if (/[^\t\n\x20-\x7e\u00a0\u2013\u2014]|-- *more *--|\|/i.test(normalized)) return { error: fullOutput };
  const lines = normalized.split("\n").map((line) => line.trim().replace(/[ \t\u00a0]+/g, " ")).filter(Boolean);
  const captures = readCaptures(lines);
  if ("error" in captures) return captures;
  let [a, b] = captures;
  if (a.hostname === peerHostname && b.hostname === hostname) [a, b] = [b, a];
  if ((a.hostname && a.hostname !== hostname) || (b.hostname && b.hostname !== peerHostname)) {
    return { error: "Hostname trong prompt không khớp cặp Nexus đã khai báo. Nếu thiếu prompt, dán kết quả Nexus A trước Nexus B." };
  }

  const resultA = readBrief(a, expected, "A");
  if ("error" in resultA) return resultA;
  const resultB = readBrief(b, expected, "B");
  if ("error" in resultB) return resultB;
  if (resultA.electedRole === resultB.electedRole || resultA.operationalRole === resultB.operationalRole) {
    return { error: "Kết quả vPC của hai Nexus cần có đúng một peer primary và một peer secondary ở cả vai trò bầu chọn và vận hành." };
  }
  return { primary: resultA.operationalRole === "primary" ? "a" : "b", aCount: resultA.count, bCount: resultB.count };
}
