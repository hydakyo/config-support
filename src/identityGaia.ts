import type { IdentityParse } from "./deviceIdentityTypes.ts";

const productMarker = /^Product version\s+Check Point Gaia\b/i;
const platformMarker = /^Platform:\s*Check Point\b/i;
const assets = /^Platform:\s*Check Point\s+(\d{4,5})$/i;
const product = /^Product version\s+Check Point Gaia\s+(R\d+(?:\.\d+)?)$/i;
const build = /^OS build\s+(\d{1,8})$/i;
const prompt = /^([a-z0-9][\w.-]*)>\s*(.*)$/i;
const identifyCommands = new Set(["show version all", "show asset system"]);

export function parseGaiaIdentity(text: string): IdentityParse {
  const lines = text.split("\n").map((line) => line.trim());
  if (!lines.some((line) => productMarker.test(line) || platformMarker.test(line))) return;
  if (lines.some((line) => /^\[(?:Global|Local)\]\s|^CLINFR\d+\b/i.test(line))) {
    return { error: "Dùng Gaia Clish của từng Security Gateway và dán kết quả hai lệnh hoàn chỉnh." };
  }

  const versions = lines.filter((line) => /^Product version\b/i.test(line));
  const models = lines.filter((line) => /^Platform:/i.test(line));
  const builds = lines.filter((line) => /^OS build\b/i.test(line));
  const version = product.exec(versions[0] ?? "")?.[1];
  const model = assets.exec(models[0] ?? "")?.[1];
  const osBuild = build.exec(builds[0] ?? "")?.[1];
  if (versions.length !== 1 || models.length !== 1 || builds.length !== 1 || !version || !model || !osBuild) {
    return { error: "Dán một dòng Product version, OS build và Platform từ show version all và show asset system của cùng Check Point Gateway." };
  }

  const prompts = lines.flatMap((line) => {
    const match = prompt.exec(line);
    return match ? [{ host: match[1].toLowerCase(), command: match[2].toLowerCase().replace(/[ \t]+/g, " ") }] : [];
  });
  const echoes = prompts.flatMap(({ command }) => command ? [command] : []);
  if (new Set(prompts.map(({ host }) => host)).size > 1 || (echoes.length &&
    (echoes.length !== 2 || new Set(echoes).size !== 2 || echoes.some((command) => !identifyCommands.has(command))))) {
    return { error: "Kết quả Gaia có nhiều hostname hoặc nhóm lệnh chưa đúng. Dùng hai lệnh nhận diện từ cùng một console." };
  }
  return { identity: { os: "Gaia", model, version: version.toUpperCase(), observedOsBuild: osBuild } };
}
