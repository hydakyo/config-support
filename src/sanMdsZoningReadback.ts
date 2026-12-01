import type { SanMdsZoningMode } from "./platforms/sanMds.ts";
import type { SanParsedZoning } from "./sanZoningObservation.ts";

const name = "([A-Za-z][A-Za-z0-9_-]{0,63})";
const vsanNumber = "([1-9][0-9]{0,3})";
const wwpn = "((?:[0-9a-f]{2}:){7}[0-9a-f]{2})";
const zonesetHeader = new RegExp(`^zoneset name ${name} vsan ${vsanNumber}$`, "i");
const zoneHeader = new RegExp(`^zone name ${name} vsan ${vsanNumber}$`, "i");
const aliasComment = "(?:\\s+\\[[A-Za-z0-9_-]{1,64}\\])?";
const portMember = new RegExp(`^pwwn ${wwpn}${aliasComment}$`, "i");
const loggedInMember = new RegExp(`^\\*\\s+fcid 0x[0-9a-f]{6} \\[pwwn ${wwpn}\\]${aliasComment}$`, "i");
const activeSummary = new RegExp(`^Name:\\s+${name}\\s+Zonesets:\\s*1\\s+Zones:\\s*([0-9]+)$`, "i");

type ActiveZoneset = { zoneset: string | null; zones: { name: string; wwpns: string[] }[] };
type ZoneStatus = { zoneset: string | null; count: number; defaultDeny: boolean };

// The active command lists expanded port WWPNs. Configured zonesets and
// unresolved aliases cannot establish effective membership.
function readActiveZoneset(lines: readonly string[], vsan: number): ActiveZoneset | { error: string } {
  if (lines.length === 1 && /^Zoneset not present$/i.test(lines[0])) return { zoneset: null, zones: [] };
  const header = zonesetHeader.exec(lines[0] ?? "");
  if (!header || Number(header[2]) !== vsan) {
    return { error: `Thiếu zoneset active của VSAN ${vsan} trong kết quả MDS.` };
  }

  const zones = new Map<string, { name: string; members: Set<string> }>();
  let members: Set<string> | undefined;
  for (const line of lines.slice(1)) {
    const zone = zoneHeader.exec(line);
    if (zone) {
      const key = zone[1].toLowerCase();
      if (Number(zone[2]) !== vsan || zones.has(key)) return { error: "Kết quả MDS có zone bị trùng hoặc thuộc VSAN khác." };
      members = new Set();
      zones.set(key, { name: zone[1], members });
      continue;
    }
    const address = (portMember.exec(line) ?? loggedInMember.exec(line))?.[1].toLowerCase();
    if (!members || !address || members.has(address) || /^(?:00(?::00){7}|ff(?::ff){7})$/.test(address)) {
      return { error: "Kết quả active phải có WWPN cụ thể, hợp lệ và duy nhất trong mỗi zone MDS." };
    }
    members.add(address);
  }
  if (!zones.size || [...zones.values()].some(({ members: zoneMembers }) => !zoneMembers.size)) {
    return { error: "Kết quả zoneset active thiếu zone hoặc thành viên WWPN." };
  }
  return {
    zoneset: header[1],
    zones: [...zones.values()].map((zone) => ({ name: zone.name, wwpns: [...zone.members] })),
  };
}

// The per-VSAN status command identifies the policy and current active DB.
// Its zone count also catches an omitted zone in the active zoneset capture.
function readZoneStatus(lines: readonly string[], vsan: number, expectedMode: SanMdsZoningMode): ZoneStatus | { error: string } {
  const enhanced = expectedMode === "enhanced";
  const headers = lines.filter((line) => /^VSAN:/i.test(line));
  const header = /^VSAN:\s+([1-9][0-9]{0,3})\s+default-zone:\s+(deny|permit)(?:\s+distribute:\s+(?:active only|full))?(?:\s+Interop:\s+default)?$/i.exec(lines[0] ?? "");
  if (headers.length !== 1 || !header || Number(header[1]) !== vsan) {
    return { error: `Thiếu trạng thái default-zone đúng VSAN ${vsan} trên MDS.` };
  }
  const mode = lines.filter((line) => /^mode:/i.test(line));
  const zoneMode = /^mode:\s+(basic|enhanced)(?:\s+merge-control:\s+(?:allow|restrict))?$/i.exec(mode[0] ?? "")?.[1].toLowerCase();
  if (mode.length !== 1 || zoneMode !== expectedMode) {
    return { error: `Đối chiếu chế độ ${expectedMode} trên đúng VSAN trước khi xác minh zoning MDS.` };
  }
  const sessions = lines.filter((line) => /^session:/i.test(line));
  const statuses = lines.filter((line) => /^status:/i.test(line));
  const completed = enhanced ? /^Status:\s*(?:(?:Activation|Commit) completed(?: successfully)? at\s+.+)?$/i
    : /^Status:\s*(?:Activation completed(?: successfully)? at\s+.+)?$/i;
  if (sessions.length !== 1 || !/^session:\s+none$/i.test(sessions[0]) || statuses.length > 1 ||
    (statuses[0] && !completed.test(statuses[0]))) {
    return { error: "Trạng thái phiên zoning hoặc kích hoạt MDS chưa đủ điều kiện xác minh." };
  }
  const section = /^Active Zoning Database\s*:\s*$/i;
  const start = lines.findIndex((line) => section.test(line));
  if (start < 0 || lines.filter((line) => section.test(line)).length !== 1) {
    return { error: "Thiếu mục Active Zoning Database trong kết quả show zone status." };
  }
  const summaryIndex = /^DB size:\s+\d+ bytes?$/i.test(lines[start + 1] ?? "") ? start + 2 : start + 1;
  const summary = lines[summaryIndex] ?? "";
  if (lines.slice(summaryIndex + 1).some((line) => /^Name:|^Database Not Available$/i.test(line))) {
    return { error: "Kết quả show zone status có nhiều trạng thái Active Zoning Database." };
  }
  if (enhanced) {
    const enforcement = lines.filter((line) => /^hard-zoning:/i.test(line));
    if (enforcement.length !== 1 || !/^hard-zoning:\s+enabled(?:\s+broadcast:\s+(?:disabled|enabled|unsupported))?$/i.test(enforcement[0])) {
      return { error: "Đối chiếu hard-zoning: enabled trên đúng VSAN trước khi mở cổng FC." };
    }
    const pending = lines.filter((line) => /^Pending \(Session\) DB size:/i.test(line));
    const pendingIndex = lines.indexOf(pending[0]);
    const copies = lines.filter((line) => /^(?:Full|Active) DB Copy size:/i.test(line));
    if (statuses.length !== 1 || !/\bInterop:\s+default$/i.test(header[0]) || pending.length !== 1 || pendingIndex <= summaryIndex || copies.length !== 2 ||
      !/^Full DB Copy size:\s+0 bytes?$/i.test(lines[pendingIndex + 1] ?? "") ||
      !/^Active DB Copy size:\s+0 bytes?$/i.test(lines[pendingIndex + 2] ?? "")) {
      return { error: "Đọc đầy đủ Interop mặc định, Status và Pending (Session) DB. Hai mục Full và Active DB Copy phải là 0 bytes." };
    }
  }
  const defaultDeny = header[2].toLowerCase() === "deny";
  if (/^Database Not Available$/i.test(summary)) return { zoneset: null, count: 0, defaultDeny };
  const active = activeSummary.exec(summary);
  if (!active) return { error: "Thiếu tên zoneset và số zone trong Active Zoning Database." };
  return { zoneset: active[1], count: Number(active[2]), defaultDeny };
}

export function readMdsZoning(blocks: ReadonlyMap<string, readonly string[]>, vsan: number, expectedMode: SanMdsZoningMode = "basic"): SanParsedZoning {
  const read = (command: string) => (blocks.get(`${command} vsan ${vsan}`) ?? []).map((line) => line.trim()).filter(Boolean);
  const active = readActiveZoneset(read("show zoneset active"), vsan);
  if ("error" in active) return active;
  const status = readZoneStatus(read("show zone status"), vsan, expectedMode);
  if ("error" in status) return status;
  if (active.zoneset !== status.zoneset || active.zones.length !== status.count) {
    return { error: "Tên zoneset hoặc số zone của hai kết quả MDS không khớp. Dán lại từ cùng lần đọc." };
  }
  return { zoning: { ...active, defaultDeny: status.defaultDeny } };
}
