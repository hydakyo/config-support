import { stackwiseModelProfile } from "./stackwiseCatalog.ts";

export type StackwiseMember = 1 | 2;
export type IosXeBootMode = "INSTALL" | "BUNDLE";

interface StackwiseDeploymentTarget {
  model: string;
  version: string;
  ringGbps: number;
  hostname?: string;
}

export interface StackwiseObservation {
  activeMember: StackwiseMember;
  standbyMember: StackwiseMember;
  verification?: Required<StackwiseDeploymentTarget>;
  uplinkModules?: Partial<Record<StackwiseMember, string>>;
}

export const stackwiseObservationMaxLength = 12_000;
export const stackwiseDeploymentObservationMaxLength = 48_000;
export const catalystInventoryCommand = "show inventory";
export const catalystInventoryLength = 64_000;
export const catalystInventoryHint = "Dán toàn bộ show inventory từ lệnh đầu tiên đến dấu nhắc cuối trên cùng console. Bỏ bộ lọc và phân trang.";
export const stackwiseDeploymentCommands = [
  "show switch detail",
  "show version",
  "show switch stack-ring speed",
  "show redundancy states",
] as const;

const fullOutput = "Dán output đầy đủ của một lần chạy `show switch detail`. Bỏ lọc output và các lệnh khác.";
export const ciscoSwitchMemberHeader = /^Switch ?# Role Mac Address Priority (?:H\/W )?Version (?:Current )?State$/i;
const portCaption = /^Stack Port Status Neighbors$/i;
const portHeader = /^Switch ?# Port 1 Port 2 Port 1 Port 2$/i;
const separator = /^-+(?: -+)*$/;
const echo = /^(?:([\w.-]+)[#>] *)?show switch detail$/i;
const prompt = /^([\w.-]+)[#>]$/;
const stackMac = /^Switch\/Stack Mac Address ?: [\da-f]{4}\.[\da-f]{4}\.[\da-f]{4}(?: - (?:Local|Remote) Mac Address)?$/i;
const persistency = /^Mac persistency wait time ?: (?:Indefinite|\d+ (?:mins?|minutes?|secs?|seconds?))$/i;
const memberRow = /^(?:\* ?)?(\d+) (\w+) ([\da-f]{4}\.[\da-f]{4}\.[\da-f]{4}) (\d{1,2}) (?:(?:[a-z]?\d[a-z\d]*|PP) )?(.+)$/i;
const portRow = /^(\d+) (\S+) (\S+) (\S+) (\S+)$/;

function stackwiseMember(value: string): StackwiseMember | undefined {
  if (value === "1") return 1;
  if (value === "2") return 2;
  return undefined;
}

function readMembers(rows: readonly string[]): StackwiseObservation | { error: string } {
  const members = new Set<StackwiseMember>();
  const macs = new Set<string>();
  let activeMember: StackwiseMember | undefined;
  let standbyMember: StackwiseMember | undefined;

  for (const line of rows) {
    const match = line.match(memberRow);
    if (!match) return { error: `Dòng trong bảng member sai định dạng. ${fullOutput}` };
    const [, id, role, address, priority, state] = match;
    const member = stackwiseMember(id);
    if (!member) return { error: "Bảng member phải có đúng hai member mang số 1 và 2." };
    if (members.has(member)) return { error: `Member ${member} xuất hiện nhiều lần trong bảng member. ${fullOutput}` };
    members.add(member);
    if (state.toLowerCase() !== "ready") {
      return { error: `Member ${member} chưa Ready. Kiểm tra thiết bị và chờ cả hai member Ready rồi thu lại output.` };
    }
    const mac = address.toLowerCase();
    if (mac === "0000.0000.0000" || macs.has(mac) || Number(priority) < 1 || Number(priority) > 15) {
      return { error: `MAC hoặc priority của member ${member} không hợp lệ. Kiểm tra bảng member trên console.` };
    }
    macs.add(mac);
    if (role.toLowerCase() === "active" && !activeMember) {
      activeMember = member;
    } else if (role.toLowerCase() === "standby" && !standbyMember) {
      standbyMember = member;
    } else {
      return { error: `Vai trò của member ${member} chưa nhất quán. Cần một Active và một Standby.` };
    }
  }

  if (!activeMember || !standbyMember) {
    const missingMember = members.has(1) ? 2 : 1;
    return { error: `Thiếu member ${missingMember} trong bảng member. Kiểm tra nguồn và kết nối StackWise.` };
  }
  return { activeMember, standbyMember };
}

function portTableError(rows: readonly string[]): string | undefined {
  const members = new Set<StackwiseMember>();
  for (const line of rows) {
    const match = line.match(portRow);
    if (!match) return `Dòng trong bảng cổng StackWise sai định dạng. ${fullOutput}`;
    const [, id, firstStatus, secondStatus, firstNeighbor, secondNeighbor] = match;
    const member = stackwiseMember(id);
    if (!member) return "Bảng cổng StackWise phải có đúng hai member mang số 1 và 2.";
    if (members.has(member)) return `Member ${member} xuất hiện nhiều lần trong bảng cổng StackWise. ${fullOutput}`;
    members.add(member);
    const neighbor = member === 1 ? 2 : 1;
    const ports = [[firstStatus, firstNeighbor], [secondStatus, secondNeighbor]];
    const badPortIndex = ports.findIndex(([status, adjacent]) => status.toLowerCase() !== "ok" || adjacent !== String(neighbor));
    if (badPortIndex >= 0) {
      return `Cổng StackWise ${member}/${badPortIndex + 1} cần trạng thái OK và neighbor ${neighbor}. Kiểm tra hai cáp nối vòng StackWise.`;
    }
  }

  if (members.size !== 2) {
    const missingMember = members.has(1) ? 2 : 1;
    return `Thiếu member ${missingMember} trong bảng cổng StackWise. ${fullOutput}`;
  }
  return undefined;
}

export function readStackwiseObservation(text: string): StackwiseObservation | { error: string } {
  if (text.length > stackwiseObservationMaxLength) return { error: `Output dài hơn ${stackwiseObservationMaxLength} ký tự. ${fullOutput}` };
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[^\t\n\x20-\x7e]|-- *More *--|\|/i.test(normalized)) return { error: fullOutput };
  const lines = normalized.split("\n").map((line) => line.trim().replace(/[ \t]+/g, " ")).filter(Boolean);
  const opening = lines[0]?.match(echo);
  if (opening) lines.shift();
  const closing = lines.at(-1)?.match(prompt);
  if (closing) lines.pop();
  if (opening?.[1] && closing?.[1] && opening[1].toLowerCase() !== closing[1].toLowerCase()) return { error: fullOutput };

  if (stackMac.test(lines[0] ?? "")) lines.shift();
  if (persistency.test(lines[0] ?? "")) lines.shift();
  if (/^H\/W Current$/i.test(lines[0] ?? "")) lines.shift();
  if (!ciscoSwitchMemberHeader.test(lines.shift() ?? "")) return { error: `Thiếu tiêu đề bảng member. ${fullOutput}` };
  if (separator.test(lines[0] ?? "")) lines.shift();

  const nextTable = lines.findIndex((line) => portCaption.test(line));
  if (nextTable < 0 || !portHeader.test(lines[nextTable + 1] ?? "")) return { error: `Thiếu bảng trạng thái và neighbor StackWise. ${fullOutput}` };
  const observation = readMembers(lines.slice(0, nextTable));
  if ("error" in observation) return observation;

  const ports = lines.slice(nextTable + 2);
  if (separator.test(ports[0] ?? "")) ports.shift();
  const error = portTableError(ports);
  return error ? { error } : observation;
}

const deploymentOutput = "Dán đủ bốn lệnh kiểm tra StackWise theo thứ tự, kèm prompt # của cùng một switch. Tắt phân trang và bỏ lọc output.";
const privilegedPrompt = /^([A-Za-z0-9][\w.-]*)# *(.*)$/;
const otherPrompt = /^[\w.-]+(?:\([^\s#>]+\))*[>#]/;
const versionHeader = /^Switch Ports Model SW Version SW Image Mode$/i;
const versionRow = /^(\* ?)?(\d+) \d+ ([A-Z0-9-]+) (\S+) (\S+) (\S+)$/i;
const versionBanner = /^Cisco IOS XE Software, Version (\S+)$/i;

export function numericIosXeVersion(version: string): string | undefined {
  if (!/^\d{1,2}\.\d{1,2}\.\d{1,2}$/.test(version)) return;
  return version.split(".").map(Number).join(".");
}

export function readCiscoShowCapture(
  text: string,
  commands: readonly string[],
  { maxLength, hint, isTableHeader, requireClosingPrompt = false }: {
    maxLength: number;
    hint: string;
    isTableHeader: (line: string) => boolean;
    requireClosingPrompt?: boolean;
  },
): { hostname: string; sections: string[][] } | { error: string } {
  if (text.length > maxLength) {
    return { error: `Output dài hơn ${maxLength} ký tự. ${hint}` };
  }
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[^\t\n\x20-\x7e]|-- *More *--|\||^\s*%/im.test(normalized)) return { error: hint };
  const lines = normalized.split("\n").map((line) => line.trim().replace(/[ \t]+/g, " ")).filter(Boolean);
  const sections: string[][] = [];
  let hostname: string | undefined;
  let closed = false;
  for (const [index, line] of lines.entries()) {
    // A table header such as Switch# Role, unlike an echoed command, is output.
    const header = isTableHeader(line);
    const match = header ? null : line.match(privilegedPrompt);
    if (match) {
      const [, promptHostname, command] = match;
      if (hostname && hostname.toLowerCase() !== promptHostname.toLowerCase()) return { error: hint };
      if (!command && index === lines.length - 1) {
        closed = true;
        break;
      }
      if (command.toLowerCase() !== commands[sections.length]) return { error: hint };
      hostname ??= promptHostname;
      sections.push([]);
      continue;
    }
    const section = sections.at(-1);
    if (!section || (!header && otherPrompt.test(line))) return { error: hint };
    section.push(line);
  }
  if (!hostname || (requireClosingPrompt && !closed) || sections.length !== commands.length ||
    sections.some((section) => !section.length)) {
    return { error: hint };
  }
  return { hostname, sections };
}

export function readCatalystInventoryRows(lines: readonly string[], model: string, stacked: boolean):
  { modules: Partial<Record<StackwiseMember, string>> } | { error: string } {
  const chassis = new Map<number, string>();
  const modulePids = new Map<number, string>();
  for (let index = 0; index < lines.length; index += 2) {
    const entry = /^NAME: "([^"]+)", DESCR: ".*"$/.exec(lines[index]);
    const udi = /^PID: *([^,]*?), *VID: *[^,]*, *SN: *[^,]*$/.exec(lines[index + 1] ?? "");
    if (!entry || !udi) return { error: catalystInventoryHint };
    const match = /^Switch (\d+)( FRU Uplink Module 1)?$/.exec(entry[1]);
    if (!match) continue;
    const member = Number(match[1]);
    const inventory = match[2] ? modulePids : chassis;
    if (inventory.has(member)) return { error: `Kết quả có mục trùng cho member ${member}. ${catalystInventoryHint}` };
    inventory.set(member, udi[1].trim());
  }
  const expected = stacked ? [1, 2] : [1];
  if (chassis.size !== expected.length || expected.some((member) => chassis.get(member) !== model) ||
    [...modulePids.keys()].some((member) => !chassis.has(member))) {
    return { error: `Cần đúng chassis ${model} cho ${stacked ? "hai member 1 và 2" : "switch độc lập mang số 1"}.` };
  }
  return { modules: Object.fromEntries(modulePids) };
}

export function readIosXeStackVersion(
  lines: readonly string[],
  target: { model: string; version: string; image: string },
  activeMember: StackwiseMember,
  memberCommand: "show switch" | "show switch detail",
  memberCount: 1 | 2 = 2,
): { bootMode: IosXeBootMode } | { error: string } {
  const header = lines.findIndex((line) => versionHeader.test(line));
  const tableError = { error: memberCount === 1
    ? "Bảng `show version` cần đúng một dòng cho member 1."
    : "Bảng `show version` cần đúng một dòng cho member 1 và một dòng cho member 2." };
  if (header < 0 || header !== lines.findLastIndex((line) => versionHeader.test(line)) ||
    !separator.test(lines[header + 1] ?? "")) return tableError;

  const rows = lines.slice(header + 2);
  const members = new Set<StackwiseMember>();
  let mode: IosXeBootMode | undefined;
  let activeInVersion: StackwiseMember | undefined;
  for (const line of rows) {
    if (!/^(?:\* ?)?\d+ /.test(line)) break;
    const match = line.match(versionRow);
    if (!match) return tableError;
    const [, active, id, model, version, image, bootMode] = match;
    const member = stackwiseMember(id);
    if (!member || member > memberCount || members.has(member)) return tableError;
    members.add(member);
    if (model.toUpperCase() !== target.model) return { error: `Member ${member} trong \`show version\` cần đúng model ${target.model}.` };
    if (numericIosXeVersion(version) !== target.version) {
      return { error: `Member ${member} trong \`show version\` cần chạy IOS XE ${target.version}.` };
    }
    if (image.toUpperCase() !== target.image) return { error: `Member ${member} trong \`show version\` cần image ${target.image}.` };
    const observedMode = bootMode.toUpperCase();
    if ((observedMode !== "INSTALL" && observedMode !== "BUNDLE") || (mode && mode !== observedMode)) {
      return { error: memberCount === 1 ? "`show version` cần hiển thị boot mode INSTALL hoặc BUNDLE."
        : "Hai member trong `show version` cần cùng boot mode INSTALL hoặc BUNDLE." };
    }
    mode = observedMode;
    if (active) {
      if (activeInVersion) return { error: "Bảng `show version` có nhiều member được đánh dấu Active." };
      activeInVersion = member;
    }
  }

  if (!mode || members.size !== memberCount || rows.slice(members.size).some((line) => versionRow.test(line))) return tableError;
  if (activeInVersion !== activeMember) return { error: `Member có dấu * trong \`show version\` cần trùng với Active trong \`${memberCommand}\`.` };
  const banners = lines.filter((line) => /^Cisco IOS XE Software,/i.test(line));
  if (banners.length > 1 || (banners.length && numericIosXeVersion(banners[0].match(versionBanner)?.[1] ?? "") !== target.version)) {
    return { error: "Phiên bản IOS XE ở đầu `show version` cần khớp phiên bản trong bảng member." };
  }
  return { bootMode: mode };
}

export function readFields(lines: readonly string[], delimiter: ":" | "="): Map<string, string> | undefined {
  const fields = new Map<string, string>();
  for (const line of lines) {
    const split = line.indexOf(delimiter);
    if (split < 0) return;
    const key = line.slice(0, split).trim().toLowerCase();
    const value = line.slice(split + 1).trim().toLowerCase();
    if (!key || !value || fields.has(key)) return;
    fields.set(key, value);
  }
  return fields;
}

export function hasHealthyIosXeSso(states: Map<string, string>): boolean {
  return /^13\s*-\s*active$/.test(states.get("my state") ?? "") &&
    /^8\s*-\s*standby hot$/.test(states.get("peer state") ?? "") &&
    states.get("redundancy mode (operational)") === "sso" && states.get("redundancy mode (configured)") === "sso" &&
    states.get("communications") === "up" && (!states.has("mode") || states.get("mode") === "duplex") &&
    (!states.has("redundancy state") || states.get("redundancy state") === "sso");
}

export function readStackwiseDeploymentObservation(
  text: string,
  target: StackwiseDeploymentTarget,
  includeInventory = false,
): StackwiseObservation | { error: string } {
  const model = target.model.toUpperCase();
  const version = numericIosXeVersion(target.version);
  const profile = stackwiseModelProfile(model);
  if (!version || !profile?.versions.includes(version) || target.ringGbps !== profile.ringGbps) {
    return { error: "Kiểm tra lại model, phiên bản IOS XE và tốc độ StackWise đã chọn." };
  }

  const commands = includeInventory ? [...stackwiseDeploymentCommands, catalystInventoryCommand] : stackwiseDeploymentCommands;
  const capture = readCiscoShowCapture(text, commands, {
    maxLength: stackwiseDeploymentObservationMaxLength + (includeInventory ? catalystInventoryLength : 0),
    hint: includeInventory ? "Dán đủ nhóm lệnh xác minh StackWise và show inventory đến dấu nhắc cuối từ cùng console." : deploymentOutput,
    requireClosingPrompt: includeInventory,
    isTableHeader: (line) => ciscoSwitchMemberHeader.test(line) || portHeader.test(line),
  });
  if ("error" in capture) return capture;
  const { hostname, sections: [detail, versionInfo, ringInfo, redundancyInfo, inventory] } = capture;
  if (target.hostname && hostname.toLowerCase() !== "switch" && hostname.toLowerCase() !== target.hostname.toLowerCase()) {
    return { error: `Prompt phải là Switch# mặc định hoặc ${target.hostname}# theo thiết kế.` };
  }

  const observation = readStackwiseObservation(detail.join("\n"));
  if ("error" in observation) return observation;
  const image = profile.family === "9200" ? "CAT9K_LITE_IOSXE" : "CAT9K_IOSXE";
  const observedVersion = readIosXeStackVersion(versionInfo, { model, version, image }, observation.activeMember, "show switch detail");
  if ("error" in observedVersion) return observedVersion;

  const ring = readFields(ringInfo, ":");
  if (ring?.get("stack ring speed") !== `${target.ringGbps}g` || ring?.get("stack ring configuration") !== "full" ||
    ring?.get("stack ring protocol") !== "stackwise") {
    return { error: `\`show switch stack-ring speed\` cần hiển thị vòng Full, StackWise và tốc độ ${target.ringGbps}G.` };
  }
  const nextBootSpeed = ring.get("stack ring next-boot speed");
  if (profile.ringGbps === 1000 && !/^1000g\.?$/.test(nextBootSpeed ?? "")) {
    return { error: "StackWise-1T cần Stack Ring Next-boot Speed là 1000G để giữ tốc độ sau lần khởi động tiếp theo." };
  }

  const redundancy = readFields(redundancyInfo, "=");
  if (!redundancy || !hasHealthyIosXeSso(redundancy) ||
    (redundancy.has("unit id") && redundancy.get("unit id") !== String(observation.activeMember))) {
    return { error: "`show redundancy states` cần ACTIVE đúng member, STANDBY HOT, SSO đang cấu hình và vận hành, Communications Up." };
  }

  const uplink = inventory ? readCatalystInventoryRows(inventory, model, true) : undefined;
  if (uplink && "error" in uplink) return uplink;
  return { ...observation, verification: { model, version, ringGbps: target.ringGbps, hostname },
    ...(uplink ? { uplinkModules: uplink.modules } : {}) };
}
