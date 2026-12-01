import type { DeviceCatalogEntry } from "./model.ts";
import type { SanFabricDesign } from "./platforms/san.ts";
import { sanFosModelsForSwitchType } from "./identitySanFos.ts";
import { sanFosOs } from "./platforms/sanFos.ts";
import { sanMdsOs, type SanMdsZoningMode } from "./platforms/sanMds.ts";
import { readFosZoning } from "./sanFosZoningReadback.ts";
import { readMdsZoning } from "./sanMdsZoningReadback.ts";
import { integerInRange } from "./validator.ts";

interface SanActiveZoning {
  zoneset: string | null;
  zones: { name: string; wwpns: string[] }[];
  defaultDeny: boolean;
}

export type SanParsedZoning = { zoning: SanActiveZoning } | { error: string };
export type SanZoningObservation = { targetKey: string; zoning: SanActiveZoning };
export type SanZoningReview = Partial<Record<"A" | "B", { findings: string[] }>>;

const fosPrompt = /^(([\w.-]+):(?:(FID\d+|AD\d+):)?[\w.-]+(?:#?>|#))\s*(.*)$/i;
const mdsPrompt = /^(([\w.-]+)[#>])\s*(.*)$/;
const clippedOutput = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u2028\u2029]|--\s*more\s*--|^[^\S\r\n]*(?:\.\.\.|…|%.*(?:error|invalid|ambiguous|incomplete|denied))[^\S\r\n]*$/im;
const maxZoningCaptureLength = 4 * 1024 * 1024;

export function sanActiveZoningCommands(os: string | undefined, vsan: string) {
  if (os === sanFosOs) return ["switchshow", "cfgactvshow", "defzone --show"];
  if (os === sanMdsOs && integerInRange(vsan.trim(), 2, 4093)) {
    return [`show zoneset active vsan ${vsan.trim()}`, `show zone status vsan ${vsan.trim()}`];
  }
  return [];
}

function readPrompt(line: string, fos: boolean) {
  const match = (fos ? fosPrompt : mdsPrompt).exec(line);
  if (!match) return;
  return { token: match[1].toLowerCase(), hostname: match[2].toLowerCase(),
    context: fos ? match[3]?.toLowerCase() : undefined, command: fos ? match[4] : match[3] };
}

function fosScopeIssue(lines: readonly string[], hostname: string, model: string, context?: string) {
  const names = lines.filter((line) => /^switchName:/i.test(line));
  const modes = lines.filter((line) => /^switchMode:/i.test(line));
  const switchName = /^switchName:\s*([\w.-]+)$/i.exec(names[0] ?? "")?.[1].toLowerCase();
  if (names.length !== 1 || switchName !== hostname) {
    return "Tên switch trong switchshow thiếu hoặc khác dấu nhắc của fabric.";
  }
  if (modes.length !== 1 || !/^switchMode:\s+Native$/i.test(modes[0])) {
    return "Kết quả switchshow cần xác nhận switchMode Native.";
  }
  const types = lines.filter((line) => /^switchType\s*:/i.test(line));
  const switchType = /^switchType\s*:\s*(.+)$/i.exec(types[0] ?? "")?.[1];
  if (types.length > 1 || (types.length === 1 && !sanFosModelsForSwitchType(switchType ?? "")?.includes(model))) {
    return `Mã switchType trong switchshow chưa khớp model ${model}.`;
  }
  const attributes = lines.filter((line) => /^LS Attributes:/i.test(line));
  if (!context && !attributes.length) return;
  const scope = /^LS Attributes:\s*\[FID:\s*(\d+),\s*Base Switch:\s*No,\s*Default Switch:\s*Yes,\s*(?:Ficon Switch:\s*No,\s*)?Address Mode\s*:?\s*\d+\s*\]/i
    .exec(lines.slice(lines.indexOf(attributes[0])).join(" "));
  if (attributes.length !== 1 || !scope || !integerInRange(scope[1], 1, 128) || (context && context !== `fid${scope[1]}`)) {
    return "Kết quả switchshow cần xác nhận đúng logical switch mặc định của fabric.";
  }
}

export function sanZoningTargetKey(device: DeviceCatalogEntry, hostname: string, vsan: string, mode: SanMdsZoningMode = "basic") {
  return JSON.stringify([device.vendor, device.model, device.version, device.build, device.hardwareRevision,
    hostname.trim().toLowerCase(), ...(device.os === sanMdsOs ? [vsan.trim(), mode] : [])]);
}

export function readSanZoning(text: string, device: DeviceCatalogEntry, hostname: string, vsan: string, mode: SanMdsZoningMode = "basic"):
  { observation: SanZoningObservation } | { error: string } {
  const commands = sanActiveZoningCommands(device.os, vsan);
  if (commands.length === 0 || !hostname.trim()) return { error: "Hoàn tất hostname và các tham số fabric trước khi đối chiếu." };
  if (text.length > maxZoningCaptureLength) {
    return { error: "Kết quả zoning vượt giới hạn 4.194.304 ký tự của wizard. Đối chiếu trực tiếp trên console." };
  }
  if (clippedOutput.test(text)) {
    return { error: "Dán kết quả đầy đủ. Bỏ lọc, phân trang và ký tự điều khiển." };
  }
  const fos = device.os === sanFosOs;
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean);
  const first = readPrompt(lines[0] ?? "", fos);
  const last = readPrompt(lines.at(-1) ?? "", fos);
  if (!first || !last || last.command || first.token !== last.token) {
    return { error: "Giữ dòng lệnh và dấu nhắc cuối từ cùng console của fabric." };
  }
  if (first.hostname !== hostname.trim().toLowerCase()) {
    return { error: `Dấu nhắc chưa khớp hostname ${hostname}. Đối chiếu đúng console và hostname đã đặt.` };
  }
  if (first.context?.startsWith("ad")) return { error: "Đọc từ console Native của logical switch mặc định." };

  const blocks = new Map<string, string[]>();
  let body: string[] | undefined;
  for (const line of lines.slice(0, -1)) {
    const entry = readPrompt(line, fos);
    if (entry) {
      if (entry.token !== first.token) {
        return { error: "Kết quả có nhiều dấu nhắc console hoặc nhiều ngữ cảnh fabric." };
      }
      const command = entry.command.toLowerCase().replace(/\s+/g, " ");
      if (!commands.includes(command) || blocks.has(command)) {
        return { error: "Dán đúng nhóm lệnh đối chiếu của fabric, mỗi lệnh một lần." };
      }
      body = [];
      blocks.set(command, body);
    } else if (body) {
      body.push(line);
    }
  }
  if (commands.some((command) => !blocks.get(command)?.length)) {
    return { error: "Kết quả còn thiếu lệnh đối chiếu. Dán đủ các bảng từ cùng console." };
  }
  if (fos) {
    const scopeIssue = fosScopeIssue(blocks.get("switchshow")!, first.hostname, device.model, first.context);
    if (scopeIssue) return { error: scopeIssue };
  }
  const parsed = fos ? readFosZoning(blocks) : readMdsZoning(blocks, Number(vsan), mode);
  if ("error" in parsed) return parsed;
  const zones = parsed.zoning.zones.map(({ name, wwpns }) => ({ name, wwpns: wwpns.toSorted() }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return { observation: { targetKey: sanZoningTargetKey(device, hostname, vsan, mode), zoning: { ...parsed.zoning, zones } } };
}

export function compareSanZoning(design: SanFabricDesign, zoning: SanActiveZoning) {
  const findings: string[] = [];
  if (zoning.zoneset !== design.zoneset) {
    findings.push(zoning.zoneset
      ? `Zoning active đang là ${zoning.zoneset}. Thiết kế dùng ${design.zoneset}.`
      : `Chưa thấy ${design.zoneset} ở trạng thái active.`);
  }
  if (!zoning.defaultDeny) findings.push("Chính sách default zone trong kết quả chưa xác nhận từ chối truy cập.");

  const observed = new Map(zoning.zones.map(({ name, wwpns }) => [name, new Set(wwpns)]));
  const expected = new Set(design.zones.map(({ name }) => name));
  const aliases = new Map(design.endpoints.map(({ name, wwpn }) => [name, wwpn]));
  for (const zone of design.zones) {
    const members = observed.get(zone.name);
    if (!members) {
      findings.push(`Thiếu zone ${zone.name} trong cấu hình active.`);
      continue;
    }
    const desired = new Set([zone.initiator, ...zone.targets].map((name) => aliases.get(name)!));
    const missing = [...desired].filter((wwpn) => !members.has(wwpn));
    const extra = [...members].filter((wwpn) => !desired.has(wwpn));
    if (missing.length) findings.push(`Zone ${zone.name} thiếu WWPN ${missing.join(", ")}.`);
    if (extra.length) findings.push(`Zone ${zone.name} có WWPN ngoài thiết kế ${extra.join(", ")}.`);
  }
  for (const name of observed.keys()) {
    if (!expected.has(name)) findings.push(`Zone ${name} nằm ngoài thiết kế.`);
  }
  return findings;
}
