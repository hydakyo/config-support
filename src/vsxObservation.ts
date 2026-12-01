export interface VsxObservation {
  primaryLags: number;
  secondaryLags: number;
}

export const vsxBriefCommand = "show vsx brief";
export const vsxBriefPeerCommand = "show vsx brief vsx-peer";
export const vsxObservationMaxLength = 8_000;

const instructions = `Dán đủ hai kết quả \`${vsxBriefCommand}\` và \`${vsxBriefPeerCommand}\` từ cùng một phiên console.`;
const prompt = /^([\w.-]+)(?: ?\([\w-]+\))?[#>]$/;
const command = /^(?:([\w.-]+(?: ?\([\w-]+\))?[#>]) *)?(show vsx brief(?: vsx-peer)?)$/i;
const properties = ["isl state", "device state", "keepalive state", "device role", "number of multi-chassis lag interfaces"];
const field = /^([a-z][a-z -]*?) *: *(\S.*)$/i;

interface BriefResult {
  role: "primary" | "secondary";
  lags: number;
}

function readBrief(rows: string[]): BriefResult | { error: string } {
  if (rows.length !== properties.length) return { error: instructions };
  const fields = rows.map((row) => row.match(field));
  if (fields.some((parts, index) => parts?.[1].toLowerCase() !== properties[index])) return { error: instructions };

  const [isl, device, keepalive, role, count] = fields.map((parts) => parts![2].toLowerCase());
  if (role !== "primary" && role !== "secondary") return { error: "Device Role cần là primary hoặc secondary trên mỗi peer." };
  if (isl !== "in-sync") return { error: `ISL của peer ${role} cần In-Sync.` };
  if (device !== "peer-established") return { error: `Device State của peer ${role} cần Peer-Established.` };
  if (keepalive !== "keepalive-established") return { error: `Keepalive của peer ${role} cần Keepalive-Established.` };
  if (!/^(?:0|[1-9]\d{0,2})$/.test(count) || Number(count) > 256) {
    return { error: `Số nhóm multi-chassis LAG trên peer ${role} chưa hợp lệ.` };
  }
  return { role, lags: Number(count) };
}

export function readVsxObservation(text: string, expectedHosts?: {
  primary: string;
  secondary: string;
}): VsxObservation | { error: string } {
  if (text.length > vsxObservationMaxLength) {
    return { error: `Kết quả dài hơn ${vsxObservationMaxLength} ký tự. ${instructions}` };
  }
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[^\x09\x0a\x20-\x7e\u00a0]|-- *more *--/i.test(normalized)) return { error: instructions };
  const lines = normalized.split("\n").map((line) => line.trim().replace(/[ \t\u00a0]+/g, " ")).filter(Boolean);
  const consoleHosts = new Set<string>();
  function recordPrompt(value?: string) {
    const host = value?.match(prompt)?.[1];
    if (host) consoleHosts.add(host.toLowerCase());
  }
  if (prompt.test(lines.at(-1) ?? "")) recordPrompt(lines.pop());
  const echoes: string[] = [];
  const results: BriefResult[] = [];
  for (let index = 0; index < 2; index++) {
    if (index === 1 && prompt.test(lines[0] ?? "")) recordPrompt(lines.shift());
    const echo = lines[0]?.match(command);
    if (echo) {
      echoes.push(echo[2].toLowerCase());
      recordPrompt(echo[1]);
      lines.shift();
    }
    const result = readBrief(lines.splice(0, properties.length));
    if ("error" in result) return result;
    results.push(result);
  }
  if (lines.length || (echoes.length && (!echoes.includes(vsxBriefCommand) || !echoes.includes(vsxBriefPeerCommand)))) {
    return { error: instructions };
  }
  if (consoleHosts.size > 1) return { error: "Hai kết quả cần đến từ cùng một phiên console của cặp VSX." };
  const [consoleHost] = consoleHosts;
  if (consoleHost && expectedHosts) {
    const role = consoleHost === expectedHosts.primary.toLowerCase() ? "primary"
      : consoleHost === expectedHosts.secondary.toLowerCase() ? "secondary" : undefined;
    if (!role) return { error: "Hostname của console không khớp hai peer đã khai báo." };
    const localIndex = echoes.indexOf(vsxBriefCommand);
    if (localIndex >= 0 && results[localIndex].role !== role) return { error: "Vai trò VSX tại console không khớp peer đã khai báo." };
  }

  const primary = results.find(({ role }) => role === "primary");
  const secondary = results.find(({ role }) => role === "secondary");
  if (!primary || !secondary) return { error: "Kết quả VSX phải có đúng một peer primary và một peer secondary." };
  return { primaryLags: primary.lags, secondaryLags: secondary.lags };
}
