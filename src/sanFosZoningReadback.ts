import type { SanParsedZoning } from "./sanZoningObservation.ts";

interface EffectiveZones {
  zoneset: string | null;
  zones: { name: string; wwpns: string[] }[];
  noAccess?: true;
}

// Broadcom FOS-92x-Command-RM106, cfgActvShow and defZone.
const cfgRow = /^cfg:[ \t]+([A-Za-z0-9][A-Za-z0-9_$^-]{0,63})$/i;
const zoneRow = /^zone:[ \t]+([A-Za-z0-9][A-Za-z0-9_$^-]{0,63})(?:[ \t]+(.+))?$/i;
const wwpn = /^(?:[0-9a-f]{2}:){7}[0-9a-f]{2}$/i;
// cfgShow can print a peer-zone property as a WWN-shaped member.
const invalidWwpn = /^(?:00:02:00:00:|(?:00(?::00){7}|ff(?::ff){7})$)/i;

function rows(lines?: readonly string[]) {
  return (lines ?? []).map((line) => line.trim()).filter(Boolean);
}

function readEffective(lines: string[]): EffectiveZones | undefined {
  const [heading, config, ...zoneLines] = lines;
  if (!/^Effective configuration:$/i.test(heading ?? "")) return;
  const disabled = /^No Effective configuration(?::[ \t]*\((No Access)\))?$/i.exec(config ?? "");
  if (disabled && !zoneLines.length) {
    return { zoneset: null, zones: [], ...(disabled[1] ? { noAccess: true } : {}) };
  }

  const zoneset = cfgRow.exec(config ?? "")?.[1];
  if (!zoneset || /^d_efault_/i.test(zoneset)) return;
  const membersByZone = new Map<string, Set<string>>();
  let currentMembers: Set<string> | undefined;
  for (const line of zoneLines) {
    const zone = zoneRow.exec(line);
    if (zone) {
      if (membersByZone.has(zone[1]) || /^d_efault_/i.test(zone[1])) return;
      currentMembers = new Set();
      membersByZone.set(zone[1], currentMembers);
    }
    if (!currentMembers) return;
    const printedMembers = zone ? zone[2] : line;
    for (const member of printedMembers?.split(/[ \t]+/) ?? []) {
      const key = member.toLowerCase();
      if (!wwpn.test(key) || invalidWwpn.test(key) || currentMembers.has(key)) return;
      currentMembers.add(key);
    }
  }
  if (!membersByZone.size || [...membersByZone.values()].some((members) => !members.size)) return;
  const zones = Array.from(membersByZone, ([name, members]) => ({ name, wwpns: [...members] }));
  return { zoneset, zones };
}

export function readFosZoning(blocks: ReadonlyMap<string, readonly string[]>): SanParsedZoning {
  const effective = readEffective(rows(blocks.get("cfgactvshow")));
  if (!effective) {
    return { error: "Chưa đọc được zoning có hiệu lực. Dán đầy đủ cfgactvshow với tên zone và các WWPN đã được mở rộng." };
  }
  const [heading, committed, transaction, ...rest] = rows(blocks.get("defzone --show"));
  const mode = /^committed\s+-\s+(No Access|All Access)$/i.exec(committed ?? "")?.[1];
  if (!/^Default Zone Access Mode$/i.test(heading ?? "") || !mode || rest.length) {
    return { error: "Chưa xác định được chế độ default zone. Dán đầy đủ defzone --show." };
  }
  if (!/^transaction\s+-\s+No Transaction$/i.test(transaction ?? "")) {
    return { error: "Chưa xác nhận được default zone khi còn hoặc thiếu trạng thái giao dịch zoning." };
  }
  const defaultDeny = mode.toLowerCase() === "no access";
  if (effective.noAccess && !defaultDeny) {
    return { error: "Kết quả cfgactvshow và defzone --show có chế độ default zone chênh lệch." };
  }
  return { zoning: { zoneset: effective.zoneset, zones: effective.zones, defaultDeny } };
}
