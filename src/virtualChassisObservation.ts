import { virtualChassisProfile, virtualChassisWiring, type VirtualChassisProfile } from "./virtualChassisCatalog.ts";

type MemberId = 0 | 1;

export interface VirtualChassisObservation {
  primaryMember: MemberId;
  backupMember: MemberId;
  uplinkPorts?: readonly string[];
  linkSpeedMbps?: number;
}

export const virtualChassisStatusCommand = "show virtual-chassis status | no-more";
export const virtualChassisLinksCommand = "show virtual-chassis vc-port all-members | no-more";
export const virtualChassisModeAllMembersCommand = "show virtual-chassis mode all-members";
export const virtualChassisObservationMaxLength = 12_000;

const fullOutput = `Dán đầy đủ kết quả \`${virtualChassisStatusCommand}\` từ một Virtual Chassis.`;
const prompt = /^([\w.-]+(?:@[\w.-]+)?>)$/;
const echo = /^(?:([\w.-]+(?:@[\w.-]+)?>) *)?show virtual-chassis(?: status)?(?: *\| *no-more)?$/i;
const context = /^\{(master|primary|backup):([01])\}$/i;
const vcId = /^Virtual Chassis ID: [\da-f]{4}\.[\da-f]{4}\.[\da-f]{4}$/i;
const groups = /^(?:Mstr|Mastership) Mixed Route Neighbor List$/i;
const heading = /^Member ?ID Status Serial No Model (?:prio|priority) Role Mode Mode ID Interface$/i;
const memberRow = /^(\d+) ?\(FPC (\d+)\) (\S+)(?: (.+))?$/i;
const fields = /^(\S+) (\S+) (\d{1,3}) (\w+\*?) ([a-z]+) (\w+)(?: (\S+ \S+))?$/i;
const neighbor = /^(\d+) vcp-(255|[01])\/([01])\/(0|[1-9]\d{0,2})$/i;
const linksEcho = /^([\w.-]+(?:@[\w.-]+)?>) *show virtual-chassis vc-port all-members(?: *\| *no-more)?$/i;
const linksHeader = /^Interface Type Trunk Status Speed Neighbor$/i;
const linksColumns = /^or ID \(mbps\) ID Interface$/i;

interface ParsedMember {
  id: MemberId;
  role: "primary" | "backup";
  lanes: Set<string>;
}

function readMemberId(id: string): MemberId | undefined {
  return id === "0" ? 0 : id === "1" ? 1 : undefined;
}

function matchesVcpOwner(prefix: string, member: string, profile: VirtualChassisProfile) {
  return prefix === "255" || (profile.memberScopedVcpNames === true && prefix === member);
}

function primaryContextMatches(marker: RegExpMatchArray | null | undefined, member: string) {
  return !marker || (marker[1].toLowerCase() !== "backup" && marker[2] === member);
}

export function readVirtualChassisObservation(text: string, expected: {
  model: string;
  member0Serial: string;
  member1Serial: string;
  vcpPortA?: string;
  vcpPortB?: string;
  vcpSpeed?: string;
}): VirtualChassisObservation | { error: string } {
  if (text.length > virtualChassisObservationMaxLength) return { error: `Kết quả dài hơn ${virtualChassisObservationMaxLength} ký tự. ${fullOutput}` };
  const target = expected.model.toUpperCase();
  const modelProfile = virtualChassisProfile(target);
  if (!modelProfile) return { error: "Chọn model đã có profile Virtual Chassis." };
  const profile = virtualChassisWiring(modelProfile, expected);
  if (!profile) return { error: modelProfile.cable40g && expected.vcpSpeed !== undefined &&
    expected.vcpSpeed !== "40G" && expected.vcpSpeed !== "100G"
    ? "Chọn tốc độ 40G hoặc 100G cho cả hai VCP."
    : `Chọn hai uplink PIC ${modelProfile.pic0PortCount ? 0 : 1} khác nhau trong danh mục đúng model.` };
  const pic = profile.pic0PortCount ? "0" : "1";
  const serials = [expected.member0Serial, expected.member1Serial];
  if (serials.some((serial) => !/^[A-Za-z0-9-]+$/.test(serial)) || serials[0].toUpperCase() === serials[1].toUpperCase()) {
    return { error: "Khai báo hai serial chassis khác nhau cho member 0 và 1 trước khi đọc kết quả." };
  }
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[^\t\n\x20-\x7e\u00a0]|-- *More *--/i.test(normalized)) return { error: fullOutput };
  const lines = normalized.split("\n").map((line) => line.trim().replace(/[ \t\u00a0]+/g, " ")).filter(Boolean);
  const linksStart = profile.linkSpeedMbps ? lines.findIndex((line) => linksEcho.test(line)) : -1;
  if (profile.linkSpeedMbps && linksStart < 0) {
    return { error: `Dán cả hai lệnh theo thứ tự, kèm prompt của ${virtualChassisLinksCommand}.` };
  }
  const linkLines = linksStart >= 0 ? lines.splice(linksStart) : [];
  const statusStart = lines[0]?.match(context);
  if (statusStart) lines.shift();
  const opening = lines[0]?.match(echo);
  if (opening) lines.shift();
  const closing = lines.at(-1)?.match(prompt);
  if (closing) lines.pop();
  const statusEnd = lines.at(-1)?.match(context);
  if (statusEnd) lines.pop();
  if (opening?.[1] && closing && opening[1] !== closing[1]) return { error: fullOutput };
  if (linkLines.length && !opening?.[1]) return { error: "Dán từ prompt của lệnh show virtual-chassis status để đối chiếu cùng console." };

  if (lines.shift() !== "Preprovisioned Virtual Chassis") {
    return { error: `Cần Virtual Chassis đã preprovisioned. ${fullOutput}` };
  }
  if (!vcId.test(lines.shift() ?? "") || lines.shift() !== "Virtual Chassis Mode: Enabled") {
    return { error: "Cần Virtual Chassis đồng nhất với trạng thái Virtual Chassis Mode: Enabled." };
  }
  if (!groups.test(lines.shift() ?? "") || !heading.test(lines.shift() ?? "")) {
    return { error: `Thiếu tiêu đề bảng member. ${fullOutput}` };
  }
  if (/^Member ID for next new member: 2 \(FPC 2\)$/i.test(lines.at(-1) ?? "")) lines.pop();

  const members = new Map<MemberId, ParsedMember>();
  let current: ParsedMember | undefined;
  let localMember: string | undefined;
  for (const line of lines) {
    const row = line.match(memberRow);
    let link = line;
    if (row) {
      const [, rawId, fpc, state, info] = row;
      const id = readMemberId(rawId);
      if (id === undefined || rawId !== fpc) return { error: "Virtual Chassis phải có đúng member 0 và 1 với đúng số FPC." };
      if (members.has(id)) return { error: `Member ${id} bị lặp trong bảng. ${fullOutput}` };
      if (state.toLowerCase() !== "prsnt") return { error: `Member ${id} chưa Prsnt. Kiểm tra trạng thái ghép Virtual Chassis.` };
      const match = info?.match(fields);
      if (!match) return { error: `Thiếu thông tin của member ${id}. ${fullOutput}` };
      const [, serial, model, priority, reportedRole, mixed, route, firstLink] = match;
      if (model.toUpperCase() !== target && model.toUpperCase() !== profile.statusModel) return { error: `Member ${id} chưa đúng model ${target} đã chọn.` };
      if (serial !== serials[id]) return { error: `Serial của member ${id} chưa khớp với bản thiết kế.` };
      if (!["N", "NA"].includes(mixed.toUpperCase()) || route.toUpperCase() !== "VC") {
        return { error: `Member ${id} cần chạy Virtual Chassis ở chế độ đồng nhất.` };
      }
      const role = reportedRole.toLowerCase().replace(/\*$/, "");
      const isPrimary = role === "master" || role === "primary";
      if ((!isPrimary && role !== "backup") || Number(priority) < 1 || Number(priority) > 255) {
        return { error: `Member ${id} cần ở vai trò Primary hoặc Backup.` };
      }
      if (reportedRole.endsWith("*")) {
        if (localMember !== undefined) return { error: fullOutput };
        localMember = rawId;
      }
      current = { id, role: isPrimary ? "primary" : "backup", lanes: new Set() };
      members.set(id, current);
      if (!firstLink) continue;
      link = firstLink;
    }

    const match = link.match(neighbor);
    if (!current || !match || match[3] !== pic || !matchesVcpOwner(match[2], String(current.id), profile)) {
      return { error: `Bảng neighbor VCP sai định dạng. ${fullOutput}` };
    }
    const [, peer, , , lane] = match;
    if (!profile.logicalPorts.includes(lane)) {
      return { error: `VCP vcp-255/${pic}/${lane} nằm ngoài profile ${target}. Kiểm tra sơ đồ VCP ở ${profile.panel}.` };
    }
    if (peer !== String(1 - current.id)) return { error: `VCP vcp-255/${pic}/${lane} của member ${current.id} cần kết nối tới member ${1 - current.id}.` };
    if (current.lanes.has(lane)) return { error: `VCP vcp-255/${pic}/${lane} bị lặp ở member ${current.id}. ${fullOutput}` };
    current.lanes.add(lane);
  }

  const member0 = members.get(0);
  const member1 = members.get(1);
  if (!member0 || !member1) return { error: "Virtual Chassis phải có đủ member 0 và 1 ở trạng thái Prsnt." };
  if (member0.role === member1.role) return { error: "Virtual Chassis cần đúng một Primary và một Backup." };
  if (profile.pic0PortCount && (localMember === undefined || localMember !== String(member0.role === "primary" ? 0 : 1) ||
    !primaryContextMatches(statusStart, localMember) || !primaryContextMatches(statusEnd, localMember))) {
    return { error: "Dán kết quả từ console của Primary hiện tại. Dấu * phải nằm trên member Primary." };
  }
  // EX4400 HiGig exposes two 50G logical VCPs per physical 100G QSFP28 port.
  // 0/1 belong to physical port 0, and 2/3 belong to physical port 1.
  // https://networkingdocs.hpe.com/documentation/us/en/software/junos/virtual-chassis/topics/concept/virtual-chassis-overview.html
  for (const member of [member0, member1]) {
    const missing = profile.logicalPorts.filter((lane) => !member.lanes.has(lane));
    if (missing.length) {
      return { error: `Member ${member.id} thiếu VCP ${missing.map((lane) => `vcp-255/${pic}/${lane}`).join(", ")}. Kiểm tra cả hai cáp ${profile.media} ${profile.physicalSpeed} và chạy lại lệnh.` };
    }
  }
  if (linkLines.length) {
    const linkError = verifyHardwareLinks(linkLines, opening?.[1] ?? "", profile, pic, localMember);
    if (linkError) return { error: linkError };
  }
  return {
    primaryMember: member0.role === "primary" ? 0 : 1,
    backupMember: member0.role === "backup" ? 0 : 1,
    ...(profile.configurableUplinks ? { uplinkPorts: profile.logicalPorts } : {}),
    ...(profile.cable40g || profile.pic0PortCount ? { linkSpeedMbps: profile.linkSpeedMbps } : {}),
  };
}

function verifyHardwareLinks(lines: string[], statusPrompt: string, profile: VirtualChassisProfile, pic: string, localMember?: string): string | undefined {
  const invalid = `Kiểm tra hai VCP ${profile.media} ${profile.physicalSpeed} Up, cùng nhóm trunk trên mỗi member, rồi dán đủ bảng vc-port all-members.`;
  const opening = lines.shift()?.match(linksEcho)?.[1];
  const closing = lines.at(-1)?.match(prompt)?.[1];
  if (opening !== statusPrompt || (closing && opening !== closing)) {
    return "Lấy hai kết quả Virtual Chassis từ cùng một console.";
  }
  if (closing) lines.pop();
  const linkEnd = lines.at(-1)?.match(context);
  if (linkEnd) lines.pop();
  if (profile.pic0PortCount && localMember !== undefined && !primaryContextMatches(linkEnd, localMember)) {
    return "Vai trò Primary có thể đã thay đổi. Chạy lại hai lệnh từ cùng console Primary.";
  }
  const members = new Map<string, Map<string, string>>();
  const trunks = new Map<string, string>();
  let current: Map<string, string> | undefined;
  let member: string | undefined;
  while (lines.length) {
    let line = lines.shift()!;
    const section = /^fpc([01]):$/i.exec(line)?.[1] ?? (profile.pic0PortCount ? /^member([01]):$/i.exec(line)?.[1] : undefined);
    const isLocalSection = profile.pic0PortCount && /^local-?re:$/i.test(line);
    if (section !== undefined || isLocalSection) {
      member = isLocalSection ? localMember : section;
      if (member === undefined) return invalid;
      if (members.has(member)) return invalid;
      if (/^-+$/.test(lines[0] ?? "")) lines.shift();
      if (!linksHeader.test(lines.shift() ?? "")) return invalid;
      const columns = lines.shift() ?? "";
      if (linksColumns.test(columns)) {
        if (!/^PIC *\/ *Port$/i.test(lines.shift() ?? "")) return invalid;
      } else if (!/^or PIC *\/ *Port ID \(mbps\) ID Interface$/i.test(columns)) return invalid;
      current = new Map();
      members.set(member, current);
      continue;
    }
    if (!current || member === undefined) return invalid;
    const localVcp = /^vcp-(255|[01])\/(1\/[0-3])(?= )/i.exec(line);
    if (localVcp) {
      if (!profile.memberScopedVcpNames || !matchesVcpOwner(localVcp[1], member, profile)) return invalid;
      line = localVcp[2] + line.slice(localVcp[0].length);
    }
    // Unused cages may show Absent, or Down with no peer and a trunk ID of -1.
    if (!line.startsWith(pic + "/")) return invalid;
    const value = line.slice(2);
    const spare = /^(\d+) (?:Configured|Dedicated|Auto-Configured) Absent$/i.exec(value)?.[1]
      ?? /^(\d+) (?:(?:Configured|Dedicated|Auto-Configured) )?-1 Down (?:\d+|-)$/i.exec(value)?.[1];
    if (spare && profile.sparePorts?.includes(spare)) {
      if (current.has(spare)) return invalid;
      current.set(spare, "");
      continue;
    }
    const port = /^(0|[1-9]\d{0,2}) (Configured|Dedicated|Auto-Configured) ([1-9]\d*) Up (\d+) ([01]) vcp-(255|[01])\/([01])\/(0|[1-9]\d{0,2})$/i.exec(value);
    if (!port) return invalid;
    const [, local, type, trunk, speed, peer, prefix, remotePic, remote] = port;
    const validType = profile.pic0PortCount ? /^(?:Auto-)?Configured$/i.test(type)
      : profile.configurableUplinks ? /^Configured$/i.test(type) : !/^Auto-/i.test(type);
    if (!profile.logicalPorts.includes(local) || !profile.logicalPorts.includes(remote) ||
        !validType || remotePic !== pic ||
        !matchesVcpOwner(prefix, peer, profile) ||
        current.has(local) || Number(speed) !== profile.linkSpeedMbps || peer === member ||
        (trunks.has(member) && trunks.get(member) !== trunk)) return invalid;
    if (profile.sameNumberCabling && local !== remote) {
      return `Đấu ${profile.logicalPorts.map((port) => `VCP ${port} ↔ ${port}`).join(" và ")} theo sơ đồ rồi đọc lại hai member.`;
    }
    trunks.set(member, trunk);
    current.set(local, remote);
  }
  const a = members.get("0");
  const b = members.get("1");
  if (!a || !b || profile.logicalPorts.some((local) => {
    const remote = a.get(local);
    return !remote || b.get(remote) !== local;
  })) return invalid;
}
