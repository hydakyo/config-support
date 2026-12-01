import type { IdentityParse } from "./deviceIdentityTypes.ts";
import { sanFosModelsForSwitchType, sanFosOs } from "./platforms/sanFos.ts";

export { sanFosModelsForSwitchType };

const prompt = /^([\w.-]+):(?:(FID\d+|AD\d+):)?[\w.-]+(?:#?>|#)\s*(.*)$/i;
const versionField = /^Fabric OS\s*:\s*(.*)$/i;
const typeField = /^switchType\s*:\s*(.*)$/i;
const switchTypePattern = /^(\d+)\.\d+$/;
const modeField = /^switchMode\s*:\s*(.*)$/i;
const nameField = /^switchName\s*:/i;

export function parseSanFosIdentity(text: string): IdentityParse {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim());
  if (!lines.some((line) => versionField.test(line) || typeField.test(line) ||
    prompt.exec(line)?.[3].toLowerCase() === "switchshow")) return;

  const fields = (pattern: RegExp) => lines.flatMap((line, index) => {
    const match = pattern.exec(line);
    return match ? [{ value: match[1], index }] : [];
  });
  const versions = fields(versionField);
  const types = fields(typeField);
  const modes = fields(modeField);
  const prompts = lines.flatMap((line, index) => {
    const match = prompt.exec(line);
    return match ? [{ context: `${match[1]}:${match[2] ?? ""}`.toLowerCase(), command: match[3].toLowerCase(), index }] : [];
  });
  if ([versions, types, modes, fields(nameField)].some((entries) => entries.length > 1) ||
    new Set(prompts.map(({ context }) => context)).size > 1) {
    return { error: "Kết quả có nhiều khối hoặc nhiều ngữ cảnh Fabric OS. Dán lệnh từ cùng một console." };
  }

  const version = /^v?(\d+\.\d+\.\d+(?:[a-z]\d*)?)$/i.exec(versions[0]?.value ?? "")?.[1].toLowerCase();
  const type = types[0]?.value ?? "";
  if (!version || !switchTypePattern.test(type) || !modes[0]?.value) {
    return { error: "Dán version và switchshow của cùng switch, có trường Fabric OS, switchType và switchMode." };
  }

  const echoes = prompts.filter(({ command }) => command);
  if (echoes.length) {
    const commandFor = (index: number) => prompts.findLast((entry) => entry.index < index)?.command;
    if (echoes.length !== 2 || commandFor(versions[0].index) !== "version" ||
      commandFor(types[0].index) !== "switchshow" || commandFor(modes[0].index) !== "switchshow") {
      return { error: "Dán đủ hai lệnh version và switchshow từ cùng console, hoặc dán hai khối kết quả đã bỏ dấu nhắc." };
    }
  }

  const candidates = sanFosModelsForSwitchType(type);
  if (!candidates) {
    return { identity: { os: sanFosOs, model: `switchType ${type}`, version,
      scopeIssue: `Mã switchType ${type} chưa có profile SAN trong danh mục.` } };
  }
  return { identity: { os: sanFosOs, model: candidates.join(" / "), version, candidates,
    ...(modes[0].value.toLowerCase() !== "native" ? { scopeIssue: "Profile SAN này dùng switchMode Native. Đối chiếu chế độ trên console." } : {}) } };
}
