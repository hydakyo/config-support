import { integerInRange } from "./validator.ts";

export interface SrxClusterObservation {
  clusterId: number;
  primary: 0 | 1;
  key: string;
}

type Readback = { observation: SrxClusterObservation; error?: never } | { observation?: never; error: string };

export const srxClusterObservationCommands = [
  "show chassis cluster status redundancy-group 0 | no-more",
  "show chassis cluster interfaces | no-more",
] as const;
export const srxClusterObservationMaxLength = 32_000;

const marker = /^\{(primary|secondary):node([01])\}[ \t]*(.*)$/i;
const prompt = /^([a-z0-9][a-z0-9_.-]*(?:@[a-z0-9][a-z0-9_.-]*)?)>[ \t]*(.*)$/i;
const invalidOutput = /^(?:error:|warning:|syntax error\b|invalid command\b|permission denied\b|unknown command\b|[\[{])/i;
const rgRow = /^node([01])\s+(\d+)\s+(primary|secondary)\s+no\s+no\s+None$/i;

function readTranscript(text: string) {
  if (text.length > srxClusterObservationMaxLength) return;
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|-{2,}\(?[ \t]*more\)?[ \t]*-{2,}/iu.test(clean)) return;
  const output: string[][] = [];
  let node: 0 | 1 | undefined;
  let consoleName: string | undefined;
  let expectingPrompt = false;
  let complete = false;

  for (const raw of clean.split("\n")) {
    let line = raw.trim();
    if (!line) continue;
    if (complete) return;
    const role = marker.exec(line);
    if (role) {
      const localNode = role[2] === "0" ? 0 : 1;
      if (expectingPrompt || role[1].toLowerCase() !== "primary" || (node !== undefined && localNode !== node)) return;
      node = localNode;
      expectingPrompt = true;
      line = role[3];
      if (!line) continue;
    }
    const echo = prompt.exec(line);
    if (echo) {
      const localName = echo[1].toLowerCase();
      if (!expectingPrompt || (consoleName !== undefined && localName !== consoleName)) return;
      consoleName = localName;
      expectingPrompt = false;
      if (echo[2] === srxClusterObservationCommands[output.length]) output.push([]);
      else if (!echo[2] && output.length === srxClusterObservationCommands.length) complete = true;
      else return;
    } else {
      if (expectingPrompt || !output.length || invalidOutput.test(line)) return;
      output.at(-1)!.push(line);
    }
  }
  if (complete && node !== undefined) return { node, output };
}

function rg0Primary(status: readonly string[], clusterId: number) {
  const ids = status.filter((line) => /^Cluster ID\b/i.test(line));
  if (ids.length !== 1 || /^Cluster ID:\s*(\d+)$/i.exec(ids[0])?.[1] !== String(clusterId)) return;
  const group = status.findIndex((line) => /^Redundancy[ -]group\b/i.test(line));
  if (group < 0 || !/^Redundancy[ -]group:\s*0\s*,\s*Failover count:\s*\d+$/i.test(status[group])) return;
  const rows = status.slice(group + 1);
  if (rows.length !== 2) return;
  const [first, second] = rows.map((line) => rgRow.exec(line));
  if (!first || !second || first[1] === second[1] || first[3].toLowerCase() === second[3].toLowerCase() ||
    !integerInRange(first[2], 1, 254) || !integerInRange(second[2], 1, 254)) return;
  const primary = first[3].toLowerCase() === "primary" ? first : second;
  return primary[1] === "0" ? 0 : 1;
}

function controlIsUp(interfaces: readonly string[]) {
  const statuses = interfaces.filter((line) => /^Control link status\b/i.test(line));
  if (statuses.length !== 1 || !/^Control link status:\s*Up$/i.test(statuses[0])) return false;
  const named = interfaces.filter((line) => /^Control link \d+ name\b/i.test(line));
  if (named.length && (named.length !== 1 || !/^Control link 0 name:\s*fxp1$/i.test(named[0]))) return false;
  const sections = interfaces.flatMap((line, index) => /^Control interfaces\b/i.test(line) ? [index] : []);
  if (!sections.length) return named.length === 1;
  if (sections.length !== 1) return false;
  const [section] = sections;
  const remaining = interfaces.slice(section + 1);
  const next = remaining.findIndex((line) => /^[A-Za-z].*:/i.test(line));
  const rows = next === -1 ? remaining : remaining.slice(0, next);
  return /^Control interfaces:$/i.test(interfaces[section]) && rows.length === 2 &&
    /^Index\s+Interface\s+Monitored-Status(?:\s+Internal-SA)?(?:\s+Security)?$/i.test(rows[0]) &&
    /^0\s+fxp1\s+Up(?:\s+(?:Enabled|Disabled)){0,2}$/i.test(rows[1]) &&
    rows[0].split(/\s+/).length === rows[1].split(/\s+/).length;
}

export function readSrxClusterObservation(text: string, expected: { clusterId: number; key: string }): Readback {
  if (!integerInRange(String(expected.clusterId), 1, 255) || !expected.key.trim()) {
    return { error: "Hoàn tất thông số cụm SRX và kiểm tra Cluster ID trước khi đọc console." };
  }
  const capture = readTranscript(text);
  if (!capture) return { error: "Dán đủ hai kết quả từ cùng console Primary, gồm các dòng {primary:node…} và dấu nhắc cuối." };
  const [status, interfaces] = capture.output;
  const primary = rg0Primary(status, expected.clusterId);
  if (primary === undefined || primary !== capture.node) {
    return { error: "Đối chiếu đúng Cluster ID. RG0 cần có một Primary, một Secondary khỏe và console đang ở node Primary." };
  }
  if (!controlIsUp(interfaces)) return { error: "Đọc lại control link fxp1. Control link và trạng thái theo dõi của cổng phải là Up." };
  return { observation: { clusterId: expected.clusterId, primary, key: expected.key } };
}
