import {
  ciscoSwitchMemberHeader,
  numericIosXeVersion,
  readCiscoShowCapture,
  readFields,
  readIosXeStackVersion,
  type IosXeBootMode,
  type StackwiseMember,
} from "./stackwiseObservation.ts";

export const svlPrepCommands = [
  "show version",
  "show switch",
  "show stackwise-virtual",
  "show license summary",
  "show sdm prefer",
] as const;

export const svlJoinedCommands = [
  "show version",
  "show switch",
  "show license udi",
  "show stackwise-virtual",
  "show stackwise-virtual link",
  "show stackwise-virtual neighbors",
  "show stackwise-virtual dual-active-detection",
  "show redundancy",
] as const;

export const svlObservationMaxLength = 48_000;

interface SvlEndpointPair {
  a: string;
  b: string;
}

interface SvlIdentity {
  model: string;
  version: string;
}

export interface SvlStandaloneObservation extends SvlIdentity {
  hostname: string;
  serial: string;
  bootMode: IosXeBootMode;
  sdmTemplate: string;
}

export interface SvlJoinedTarget extends SvlIdentity {
  domainId: string;
  links: readonly SvlEndpointPair[];
  dad: SvlEndpointPair;
  serials?: Partial<SvlEndpointPair>;
  bootMode?: IosXeBootMode;
}

export interface SvlJoinedObservation {
  hostname: string;
  activeMember: StackwiseMember;
  standbyMember: StackwiseMember;
  serials: SvlEndpointPair;
  bootMode: IosXeBootMode;
  verification: Omit<SvlJoinedTarget, "serials" | "bootMode">;
}

const separator = /^-+(?: -+)*$/;
const switchMemberRow = /^(\* ?)?([12]) (Active|Standby) ([\da-f]{4}\.[\da-f]{4}\.[\da-f]{4}) (\d{1,2}) (?:\S+ )?Ready$/i;
const configHeader = /^Switch Stackwise Virtual Link Ports$/i;
const linkHeader = /^Switch SVL Ports? Link-Status Protocol-Status$/i;
const neighborHeader = /^(?:Switch SVL Local Port Remote Port|Switch Number Local Interface Remote Interface)$/i;
const dadHeader = /^Switch Dad port Status$/i;
const dadPendingHeader = /^Switch (?:Dad port(?: Status)?|Number Dual-Active-Detection Interface)$/i;
const configAfterReboot = /^Stackwise Virtual Configuration After Reboot:$/i;
const dadAfterReboot = /^(?:Distributed Stack DAD|Stackwise Virtual Dual-Active-Detection \(DAD\)) Configuration After Reboot:$/i;
const ciscoPort = /^([a-z]+)([12])\/0\/([1-9]\d?)$/i;
const ciscoPortPrefixes = new Map([
  ["hu", "Hu"], ["hundredgige", "Hu"], ["hundredgigabitethernet", "Hu"],
  ["twe", "Twe"], ["twentyfivegige", "Twe"],
  ["fif", "Fif"], ["fiftygige", "Fif"], ["fiftygigabitethernet", "Fif"],
  ["fou", "Fou"], ["fourhundredgig", "Fou"], ["fourhundredgige", "Fou"],
]);
const ciscoSerial = /^[A-Z0-9]{11}$/i;

function readSvlCapture(text: string, commands: readonly string[], stage: string) {
  return readCiscoShowCapture(text, commands, {
    maxLength: svlObservationMaxLength,
    hint: `Dán đủ lệnh kiểm tra ${stage} theo thứ tự, gồm lệnh đã gõ và prompt # cuối của cùng một switch. Tắt phân trang và bỏ lọc output.`,
    isTableHeader: (line) => ciscoSwitchMemberHeader.test(line),
    requireClosingPrompt: true,
  });
}

function normalizedIdentity(target: SvlIdentity) {
  const model = target.model.trim().toUpperCase();
  const version = numericIosXeVersion(target.version.trim());
  return /^[A-Z0-9-]+$/.test(model) && version ? { model, version } : undefined;
}

function tableIndex(lines: readonly string[], heading: RegExp): number {
  const index = lines.findIndex((line) => heading.test(line));
  return index === lines.findLastIndex((line) => heading.test(line)) ? index : -1;
}

function tableRows(lines: readonly string[], heading: RegExp): string[] | undefined {
  const index = tableIndex(lines, heading);
  if (index >= 0) return lines.slice(index + 1).filter((line) => !separator.test(line));
}

function readSwitchMembers(lines: readonly string[], count: 1 | 2): { activeMember: StackwiseMember } | { error: string } {
  const rows = tableRows(lines, ciscoSwitchMemberHeader);
  const error = { error: count === 1
    ? "`show switch` cần đúng một member số 1 ở trạng thái Active/Ready."
    : "`show switch` cần hai member 1 và 2 Ready, gồm một Active và một Standby." };
  if (!rows || rows.length !== count) return error;

  const members = new Set<string>();
  const macs = new Set<string>();
  let activeMember: StackwiseMember | undefined;
  for (const row of rows) {
    const match = row.match(switchMemberRow);
    if (!match) return error;
    const [, marked, id, role, address, priority] = match;
    const mac = address.toLowerCase();
    const active = role.toLowerCase() === "active";
    if (Number(id) > count || members.has(id) || macs.has(mac) || mac === "0000.0000.0000" ||
      Number(priority) < 1 || Number(priority) > 15 || Boolean(marked) !== active || (active && activeMember)) return error;
    members.add(id);
    macs.add(mac);
    if (active) activeMember = id === "1" ? 1 : 2;
  }
  return activeMember ? { activeMember } : error;
}

function systemSerials(lines: readonly string[]): string[] | undefined {
  const serials = lines.filter((line) => /^System Serial Number *:/i.test(line))
    .map((line) => line.slice(line.indexOf(":") + 1).trim().toUpperCase());
  if (new Set(serials).size === serials.length && serials.every((serial) => ciscoSerial.test(serial))) return serials;
}

const iosXeBanner = /^Cisco IOS XE Software, Version (\S+)$/i;
const softwareBanner = /^Cisco IOS Software(?: \[[\w.-]+\])?,/i;
const runtimeImage = /^Cisco IOS Software(?: \[[\w.-]+\])?, [^()]+ \(CAT9K_IOSXE\), Version ([^, ]+), RELEASE SOFTWARE(?: |$)/i;

function runningImageVersion(lines: readonly string[], index: number): string | undefined {
  const description = lines.slice(index, index + 3).join(" ").replace(/^Image Version *= */i, "");
  return numericIosXeVersion(description.match(runtimeImage)?.[1] ?? "");
}

function bootModeForImage(path: string): IosXeBootMode | undefined {
  if (/^(?:(?:boot)?flash)(?:-\d+)?:\/?(?:[\w.-]+\/)*packages\.conf$/i.test(path)) return "INSTALL";
  if (/^(?:(?:boot)?flash(?:-\d+)?|usbflash\d+|tftp):\S+\.bin$/i.test(path)) return "BUNDLE";
}

function reportsNetworkEssentials(lines: readonly string[]): boolean {
  const header = lines.findIndex((line) => /^(?:Current Type )?Next reboot$/i.test(line));
  if (header < 0) return false;
  const firstRow = header + (separator.test(lines[header + 1] ?? "") ? 2 : 1);
  for (const line of lines.slice(firstRow)) {
    // IOS XE can wrap the Smart License column and put the next license on its own line.
    if (!/^(?:network-\S+|dna-\S+|Smart|Subscription|License|None)(?: |$)/i.test(line)) break;
    if (/(?:^| )network-essentials(?: |$)/i.test(line)) return true;
  }
  return false;
}

function readSvlVersion(
  lines: readonly string[], identity: SvlIdentity, activeMember: StackwiseMember, count: 1 | 2,
): { bootMode: IosXeBootMode; hasMemberTable: boolean } | { error: string } {
  if (lines.some((line) => /\b(?:cat9k_iosxe_npe|no payload encryption)\b/i.test(line))) {
    return { error: "StackWise Virtual cần image CAT9K_IOSXE có mã hóa payload. Kiểm tra phiên bản image trên hai switch." };
  }
  if (reportsNetworkEssentials(lines)) {
    return { error: "Network Advantage cần hoạt động ngay và sau lần reboot. `show version` đang báo Network Essentials trong bảng license hiện tại hoặc lần reboot kế tiếp." };
  }
  const hasMemberTable = lines.some((line) => /^Switch Ports\b|^Switch .*\bSW (?:Version|Image)\b|^(?:\* ?)?\d+ \d+ C\d[\w-]* /i.test(line));
  const peerHeading = /^Switch (\d+)$/i;
  const peer = lines.findIndex((line) => peerHeading.test(line));
  const standbyMember = activeMember === 1 ? 2 : 1;
  if (peer >= 0 && (count !== 2 || peer !== tableIndex(lines, peerHeading) ||
    Number(lines[peer].match(peerHeading)?.[1]) !== standbyMember)) {
    return { error: "Mục chassis standby trong `show version` cần trùng member Standby trong `show switch`." };
  }
  const chassis = peer >= 0 ? [lines.slice(0, peer), lines.slice(peer + 1)] : [lines];
  for (const section of chassis) {
    const models = section.filter((line) => /^Model Number *:/i.test(line));
    if ((!hasMemberTable && models.length !== 1) || models.length > 1 ||
      models.some((line) => line.slice(line.indexOf(":") + 1).trim().toUpperCase() !== identity.model)) {
      return { error: `Model Number trong \`show version\` cần đúng model ${identity.model}.` };
    }
  }

  const imagePath = /^System image file is "([^" ]+)"$/i;
  const paths = lines.filter((line) => /^System image file\b/i.test(line));
  const fileMode = bootModeForImage(paths[0]?.match(imagePath)?.[1] ?? "");
  const bannerIndex = tableIndex(lines, softwareBanner);
  const bannerPresent = lines.some((line) => softwareBanner.test(line));

  if (hasMemberTable) {
    const table = readIosXeStackVersion(lines, { ...identity, image: "CAT9K_IOSXE" }, activeMember, "show switch", count);
    if ("error" in table) return table;
    if (paths.length > 1 || (paths.length && fileMode !== table.bootMode)) {
      return { error: "Boot mode trong bảng member cần khớp System image file trong `show version`." };
    }
    if (bannerPresent && (bannerIndex < 0 || runningImageVersion(lines, bannerIndex) !== identity.version)) {
      return { error: `Image CAT9K_IOSXE và IOS XE ${identity.version} trong \`show version\` cần khớp bảng member.` };
    }
    return { ...table, hasMemberTable };
  }

  // Catalyst 9500 High Performance may report hardware blocks without a per-member version table.
  const xeIndex = tableIndex(lines, /^Cisco IOS XE Software,/i);
  if (numericIosXeVersion(lines[xeIndex]?.match(iosXeBanner)?.[1] ?? "") !== identity.version ||
    bannerIndex < 0 || runningImageVersion(lines, bannerIndex) !== identity.version) {
    return { error: `\`show version\` cần hiện image CAT9K_IOSXE đang chạy IOS XE ${identity.version}.` };
  }
  if (paths.length !== 1 || !fileMode) {
    return { error: "System image file trong `show version` cần xác định được boot mode INSTALL hoặc BUNDLE." };
  }
  return { bootMode: fileMode, hasMemberTable };
}

function splitNextBoot(lines: readonly string[], heading: RegExp) {
  const index = lines.findIndex((line) => heading.test(line));
  return index < 0 ? { current: lines, pending: undefined } : {
    current: lines.slice(0, index),
    pending: lines.slice(index + 1),
  };
}

function isSvlDisabled(lines: readonly string[], stateRequired: boolean): boolean {
  const fields = lines.filter((line) => !separator.test(line) && !configHeader.test(line) &&
    !/^Stackwise Virtual Configuration:$/i.test(line));
  const state = fields.filter((line) => /^Stackwise Virtual *: Disabled$/i.test(line));
  const domain = fields.filter((line) => /^Domain Number *:(?: 0)?$/i.test(line));
  return (!stateRequired || state.length === 1) && state.length <= 1 && domain.length <= 1 &&
    fields.length === state.length + domain.length && lines.filter((line) => configHeader.test(line)).length <= 1;
}

function hasNetworkAdvantage(lines: readonly string[]): boolean {
  const rows = tableRows(lines, /^License Entitlement Tag Count Status$/i);
  if (!rows) return false;
  const advantage = rows.filter((row) => /^network-advantage\b/i.test(row));
  return advantage.length === 1 && /^network-advantage \([^()]+\) 1 IN USE$/i.test(advantage[0]) &&
    !rows.some((row) => /^network-essentials\b.* \d+ IN USE$/i.test(row));
}

export function readSvlStandalone(text: string, target: SvlIdentity): SvlStandaloneObservation | { error: string } {
  const identity = normalizedIdentity(target);
  if (!identity) return { error: "Kiểm tra model và phiên bản IOS XE đã chọn cho StackWise Virtual." };
  const capture = readSvlCapture(text, svlPrepCommands, "từng switch trước khi ghép StackWise Virtual");
  if ("error" in capture) return capture;

  const { hostname, sections: [versionInfo, switchInfo, configInfo, licenseInfo, templateInfo] } = capture;
  const members = readSwitchMembers(switchInfo, 1);
  if ("error" in members) return members;
  const version = readSvlVersion(versionInfo, identity, members.activeMember, 1);
  if ("error" in version) return version;
  const serials = systemSerials(versionInfo);
  if (serials?.length !== 1) return { error: "`show version` cần hiện đúng một System Serial Number của switch." };

  const { current, pending } = splitNextBoot(configInfo, configAfterReboot);
  if (!isSvlDisabled(current, true) || (pending && !isSvlDisabled(pending, false))) {
    return { error: "`show stackwise-virtual` cần hiển thị Disabled và không có cấu hình SVL chờ reboot." };
  }
  if (!hasNetworkAdvantage(licenseInfo)) {
    return { error: "`show license summary` cần hiện network-advantage với Count 1, trạng thái IN USE." };
  }
  const templatePattern = /^This is the ([A-Z0-9][A-Z0-9 /-]*) template\.$/i;
  const templateLine = tableIndex(templateInfo, templatePattern);
  const sdmTemplate = templateInfo[templateLine]?.match(templatePattern)?.[1].toLowerCase();
  if (!sdmTemplate) return { error: "`show sdm prefer` cần hiện tên SDM template đang sử dụng." };
  return { hostname, serial: serials[0], ...identity, bootMode: version.bootMode, sdmTemplate };
}

function normalizedPort(value: string, expectedMember?: StackwiseMember): string | undefined {
  const match = value.trim().match(ciscoPort);
  if (!match) return;
  const [, label, member, index] = match;
  if (expectedMember && Number(member) !== expectedMember) return;
  const prefix = ciscoPortPrefixes.get(label.toLowerCase());
  if (prefix) return `${prefix}${member}/0/${index}`;
}

function collectWiring(target: SvlJoinedTarget) {
  if (target.links.length !== 2) return;
  const linkPorts = new Set<string>();
  const neighbors = new Map<string, string>();
  const links: SvlEndpointPair[] = [];
  const dadPorts = new Set<string>();
  let dad: SvlEndpointPair | undefined;

  for (const [index, pair] of [...target.links, target.dad].entries()) {
    const a = normalizedPort(pair.a, 1);
    const b = normalizedPort(pair.b, 1);
    if (!a || !b) return;
    const memberTwoPort = b.replace("1/0/", "2/0/");
    if (linkPorts.has(a) || linkPorts.has(memberTwoPort)) return;
    if (index < 2) {
      linkPorts.add(a);
      linkPorts.add(memberTwoPort);
      neighbors.set(a, memberTwoPort);
      neighbors.set(memberTwoPort, a);
      links.push({ a, b });
    } else {
      dadPorts.add(a);
      dadPorts.add(memberTwoPort);
      dad = { a, b };
    }
  }
  if (dad) return { links, dad, linkPorts, neighbors, dadPorts };
}

interface SvlPortRow {
  local: string;
  extra: string[];
}

// IOS XE prints the switch and SVL columns only on the first row of a group.
function readPortRows(rows: readonly string[], extraColumns: number, hasLinkId: boolean): SvlPortRow[] | undefined {
  const ports: SvlPortRow[] = [];
  const seen = new Set<string>();
  let member: StackwiseMember | undefined;
  for (const row of rows) {
    const cells = row.split(" ");
    if (cells.length === extraColumns + (hasLinkId ? 3 : 2)) {
      const id = cells.shift();
      if (id !== "1" && id !== "2") return;
      member = id === "1" ? 1 : 2;
      if (hasLinkId && cells.shift() !== "1") return;
    }

    if (!member || cells.length !== extraColumns + 1) return;
    const local = normalizedPort(cells[0], member);
    if (!local || seen.has(local)) return;
    seen.add(local);
    ports.push({ local, extra: cells.slice(1) });
  }
  return ports;
}

function coversPorts(rows: readonly SvlPortRow[] | undefined, ports: ReadonlySet<string>): boolean {
  return rows?.length === ports.size && rows.every(({ local }) => ports.has(local));
}

function matchesSvlConfig(lines: readonly string[], domainId: string, linkPorts: ReadonlySet<string>): boolean {
  const index = tableIndex(lines, configHeader);
  if (index < 0) return false;
  const fields = lines.slice(0, index).filter((line) => !separator.test(line) && !/^Stackwise Virtual Configuration:$/i.test(line));
  const values = readFields(fields, ":");
  const rows = readPortRows(lines.slice(index + 1).filter((line) => !separator.test(line)), 0, true);
  return values?.get("stackwise virtual") === "enabled" && values.get("domain number") === domainId && coversPorts(rows, linkPorts);
}

function matchesSvlLinks(lines: readonly string[], linkPorts: ReadonlySet<string>, bundled: boolean): boolean {
  const index = tableIndex(lines, linkHeader);
  if (index < 0) return false;
  const protocol = bundled ? "p" : "r";
  if (bundled) {
    // P means Pending on a traditional SVL and Bundled on C9500X.
    const flags = lines.slice(0, index).join(" ");
    if (!/\bP-Bundled\b/i.test(flags) || /\bP-Pending\b/i.test(flags)) return false;
  }
  const rows = readPortRows(lines.slice(index + 1).filter((line) => !separator.test(line)), 2, true);
  return rows !== undefined && coversPorts(rows, linkPorts) && rows.every(({ extra: [link, state] }) =>
    link.toLowerCase() === "u" && state.toLowerCase() === protocol);
}

function matchesSvlNeighbors(lines: readonly string[], neighbors: ReadonlyMap<string, string>): boolean {
  const index = tableIndex(lines, neighborHeader);
  if (index < 0) return false;
  const rows = readPortRows(lines.slice(index + 1).filter((line) => !separator.test(line)), 1, /^Switch SVL /i.test(lines[index]));
  return rows?.length === neighbors.size && rows.every(({ local, extra }) => {
    const expectedRemote = neighbors.get(local);
    return expectedRemote !== undefined && normalizedPort(extra[0]) === expectedRemote;
  });
}

function matchesFastHello(lines: readonly string[], dadPorts: ReadonlySet<string>, requireRecoveryState: boolean): boolean {
  const { current, pending } = splitNextBoot(lines, dadAfterReboot);
  const header = tableIndex(current, dadHeader);
  if (header < 0) return false;
  const recovery = current.slice(0, header).filter((line) => !separator.test(line) &&
    !/^(?:Stackwise Virtual )?Dual-Active-Detection(?: \(DAD\))? Configuration:$/i.test(line));
  const mode = "in dual-active recovery mode";
  const status = readFields(recovery, ":");
  if (!status || (requireRecoveryState && !status.has(mode)) ||
    [...status].some(([key, value]) => key === mode
      ? value !== "no"
      : !/^recovery reload(?: for switch [12])?$/.test(key) || value !== "enabled")) return false;

  const rows = readPortRows(current.slice(header + 1).filter((line) => !separator.test(line)), 1, false);
  if (!rows || !coversPorts(rows, dadPorts) || rows.some(({ extra }) => extra[0].toLowerCase() !== "up")) return false;
  if (!pending) return true;
  const pendingIndex = tableIndex(pending, dadPendingHeader);
  if (pendingIndex < 0 || pending.slice(0, pendingIndex).some((line) => !separator.test(line))) return false;
  const pendingRows = pending.slice(pendingIndex + 1).filter((line) => !separator.test(line));
  const extraColumns = dadHeader.test(pending[pendingIndex]) ? 1 : 0;
  return coversPorts(readPortRows(pendingRows, extraColumns, false), dadPorts);
}

function readSvlSerials(lines: readonly string[], model: string, activeMember: StackwiseMember): SvlEndpointPair | undefined {
  const rows = lines.filter((line) => !separator.test(line) && !/^HA UDI List:$/i.test(line));
  const fields = readFields(rows, ":");
  if (fields?.size !== 3) return;
  const pattern = /^pid: *([a-z\d-]+) *, *sn: *([a-z\d]{11})$/i;
  const serialFor = (key: string) => {
    const match = fields.get(key)?.match(pattern);
    if (match?.[1].toUpperCase() === model) return match[2].toUpperCase();
  };
  const active = serialFor("active");
  const standby = serialFor("standby");
  if (!active || !standby || active === standby || serialFor("udi") !== active) return;
  return activeMember === 1 ? { a: active, b: standby } : { a: standby, b: active };
}

function checkSvlRedundancy(
  lines: readonly string[], activeMember: StackwiseMember, release: string, version: { bootMode: IosXeBootMode; hasMemberTable: boolean },
): { error: string } | undefined {
  const systemHeader = tableIndex(lines, /^Redundant System Information *:$/i);
  const activeHeader = tableIndex(lines, /^Current Processor Information *:$/i);
  const standbyHeader = tableIndex(lines, /^Peer Processor Information *:$/i);
  const stateError = { error: "`show redundancy` cần ACTIVE, STANDBY HOT, SSO đang cấu hình và vận hành, Communications Up." };
  if (systemHeader !== 0 || activeHeader <= systemHeader || standbyHeader <= activeHeader) return stateError;

  const general = readFields(lines.slice(systemHeader + 1, activeHeader).filter((line) => !separator.test(line)), "=");
  if (general?.get("hardware mode") !== "duplex" || general.get("configured redundancy mode") !== "sso" ||
    general.get("operating redundancy mode") !== "sso" || general.get("communications") !== "up" ||
    ["maintenance mode", "split mode"].some((key) => general.has(key) && general.get(key) !== "disabled")) return stateError;

  const standbyMember = activeMember === 1 ? 2 : 1;
  const active = { id: activeMember, role: "Active", state: "ACTIVE", rows: lines.slice(activeHeader + 1, standbyHeader) };
  const standby = { id: standbyMember, role: "Standby", state: "STANDBY HOT", rows: lines.slice(standbyHeader + 1) };
  for (const { id, role, state, rows } of [active, standby]) {
    const location = rows.filter((line) => /^(?:Active|Standby) Location *=/i.test(line));
    const expectedLocation = new RegExp(`^${role} Location *= slot ${id}$`, "i");
    const softwareState = rows.filter((line) => /^Current Software state *=/i.test(line));
    if (location.length !== 1 || !expectedLocation.test(location[0]) || softwareState.length !== 1 ||
      softwareState[0].split("=")[1].trim().toUpperCase() !== state) return stateError;

    const imageIndex = tableIndex(rows, /^Image Version *=/i);
    if (imageIndex < 0 || runningImageVersion(rows, imageIndex) !== release) {
      return { error: `Member ${id} trong \`show redundancy\` cần chạy image CAT9K_IOSXE, phiên bản IOS XE ${release}.` };
    }
    const bootLines = rows.filter((line) => /^BOOT *=/i.test(line));
    // BOOT corroborates the running mode from show version in a tableless SVL capture.
    const bootImage = bootLines[0]?.split("=")[1].split(";")[0].trim() ?? "";
    if (bootLines.length > 1 || ((!version.hasMemberTable || bootImage) && bootModeForImage(bootImage) !== version.bootMode)) {
      return { error: `BOOT của member ${id} trong \`show redundancy\` cần khớp boot mode ${version.bootMode} trong \`show version\`.` };
    }
  }
}

export function readSvlJoined(text: string, target: SvlJoinedTarget): SvlJoinedObservation | { error: string } {
  const identity = normalizedIdentity(target);
  const wiring = collectWiring(target);
  const domainId = target.domainId.trim();
  if (!identity || !wiring || !/^[1-9]\d{0,2}$/.test(domainId) || Number(domainId) > 255) {
    return { error: "Kiểm tra model, IOS XE, domain 1–255, hai cặp cổng SVL và cặp Fast Hello DAD trong thiết kế." };
  }
  const capture = readSvlCapture(text, svlJoinedCommands, "cặp StackWise Virtual sau khi ghép");
  if ("error" in capture) return capture;

  const { hostname, sections: [versionInfo, switchInfo, udiInfo, configInfo, linkInfo, neighborInfo, dadInfo, redundancyInfo] } = capture;
  const members = readSwitchMembers(switchInfo, 2);
  if ("error" in members) return members;
  const { activeMember } = members;
  const version = readSvlVersion(versionInfo, identity, activeMember, 2);
  if ("error" in version) return version;
  if (target.bootMode && target.bootMode !== version.bootMode) {
    return { error: "Boot mode của cặp trong `show version` cần khớp kết quả kiểm tra trước khi ghép." };
  }
  const serials = readSvlSerials(udiInfo, identity.model, activeMember);
  if (!serials) return { error: "`show license udi` cần hiện đúng model và serial riêng cho hai switch Active và Standby." };
  const versionSerials = systemSerials(versionInfo);
  const activeSerial = activeMember === 1 ? serials.a : serials.b;
  if (!versionSerials || (!version.hasMemberTable && !versionSerials.length) || (versionSerials.length && versionSerials[0] !== activeSerial) ||
    versionSerials.length > 2 || versionSerials.some((serial) => serial !== serials.a && serial !== serials.b)) {
    return { error: "System Serial Number trong `show version` cần khớp danh tính từ `show license udi`." };
  }
  if ((["a", "b"] as const).some((side) => target.serials?.[side] !== undefined && target.serials[side].toUpperCase() !== serials[side])) {
    return { error: "Serial của member 1 và 2 cần đúng switch A và B đã kiểm tra trước khi ghép." };
  }

  const { current, pending } = splitNextBoot(configInfo, configAfterReboot);
  if (!matchesSvlConfig(current, domainId, wiring.linkPorts) || (pending && !matchesSvlConfig(pending, domainId, wiring.linkPorts))) {
    return { error: `\`show stackwise-virtual\` cần Enabled, domain ${domainId} và đúng bốn cổng SVL thuộc nhóm link 1.` };
  }
  const bundled = identity.model.startsWith("C9500X-");
  if (!matchesSvlLinks(linkInfo, wiring.linkPorts, bundled)) {
    return { error: `\`show stackwise-virtual link\` cần đúng hai cổng mỗi member với Link Up (U) và Protocol ${bundled ? "Bundled (P)" : "Ready (R)"}.` };
  }
  if (!matchesSvlNeighbors(neighborInfo, wiring.neighbors)) {
    return { error: "`show stackwise-virtual neighbors` cần hiển thị hai cặp đầu cáp SVL đúng thiết kế theo cả hai chiều." };
  }
  if (!matchesFastHello(dadInfo, wiring.dadPorts, bundled)) {
    const recovery = bundled ? "báo `In dual-active recovery mode: No`" : "không ở chế độ dual-active recovery";
    return { error: `Fast Hello DAD cần đúng cổng của member 1 và 2, cả hai Up và ${recovery}.` };
  }
  const redundancyError = checkSvlRedundancy(redundancyInfo, activeMember, identity.version, version);
  if (redundancyError) return redundancyError;

  return {
    hostname, activeMember, standbyMember: activeMember === 1 ? 2 : 1, serials, bootMode: version.bootMode,
    verification: { ...identity, domainId, links: wiring.links, dad: wiring.dad },
  };
}
