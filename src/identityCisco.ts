import type { IdentityParse } from "./deviceIdentityTypes.ts";
import { sanMdsOs } from "./platforms/sanMds.ts";

const iosBanner = /^Cisco IOS Software(?: \[[^\]]+\])?,/;
const xeBanner = /^Cisco IOS XE Software,/;
const nxBanner = /^Cisco Nexus Operating System \(NX-OS\) Software$/;
const nxVersionLine = /^NXOS:\s+version\b/;
const asaBanner = /^Cisco\s+Adaptive\s+Security\s+Appliance\s+Software\s+Version\b/i;
const asaVersion = /^Cisco\s+Adaptive\s+Security\s+Appliance\s+Software\s+Version\s+(\d+\.\d+\(\d+(?:\.\d+)?\)\d*)$/i;
const ftdMarker = /^(?:Model\s*:\s*Cisco\b.*\bThreat Defense\b|Cisco\b.*\bThreat Defense\s+(?:Software\s+)?Version\b|(?:[\w./-]+[#>]\s*)?system\s+support\s+diagnostic-cli\b|Attaching to Diagnostic CLI\b)/i;
const smartImage = /^Active-image:\s+flash:\/\/system\/images\/\S+$/;
const smartVersionLine = /^Active-image version:/;
const smartChassis = /^NAME:\s*"(\d+)"\s*,?\s*DESCR:/;
const inventoryPid = /^PID:\s*([A-Z0-9-]+)(?=\s*,|\s+VID:|$)/;
const mdsChassis = /^cisco MDS\s+(\d{4}[A-Z]*)\b.*\bChassis\b/i;
const mdsSystemVersionLine = /^system:\s+version\b\s*(.*)$/;
const mdsRelease = /^(\d+\.\d+\(\d+[a-z]?\))(?:\s+\[build\s+[\w.()-]+\])?$/;
const chassisInventory = /^NAME:\s*"Chassis"\s*,\s*DESCR:/i;
// Cisco publishes these image prefixes for the chassis in the catalog.
const mdsImageChassis: Readonly<Record<string, string>> = {
  "m9124v-s8ek9": "9124V",
  "m9100-s6ek9": "9132T",
  "m9100-s5ek9": "9148S",
  "m9148-s6ek9": "9148T",
  "m9148v-s8ek9": "9148V",
  "m9220-s7ek9": "9220I",
  "m9250-s5ek9": "9250I",
  "m9300-s1ek9": "9396S",
  "m9300-s2ek9": "9396T",
  "m9396v-s3ek9": "9396V",
};
const smartPid = /^C(?:1200|1300X?)-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const commandLine = /^(?:[\w.-]+[#>]\s*)?sh(?:ow?)?\s+(software\s+versions|[a-z]+)\b(.*)$/i;
const captureCommands = ["version", "bootvar", "software versions", "inventory", "switch"];
const promptLine = /^([\w.-]+)[#>](?:$|\s*sh(?:ow?)?\s+)/i;
const mixed = "Output Cisco có thông tin từ nhiều thiết bị hoặc nhiều lần thu thập. Dán output của một thiết bị trong cùng một lần thu thập.";
const stacked = "Output Cisco có nhiều switch hoặc chủ thể stack. Chọn một switch độc lập để dùng cấu hình theo sơ đồ cổng của model.";
const nonDefaultUnit = "Switch dùng số member khác 1. Wizard chỉ có sơ đồ cổng cho switch độc lập mang số member 1.";

function values(lines: readonly string[], pattern: RegExp): string[] {
  return lines.flatMap((line) => {
    const match = line.match(pattern);
    return match ? [match[1]!] : [];
  });
}

function oneValue(candidates: readonly (string | undefined)[]): string | undefined {
  const present = candidates.filter((candidate): candidate is string => candidate !== undefined);
  return new Set(present).size === 1 ? present[0] : undefined;
}

function iosXeVersion(version: string): string {
  return version.split(".").map((part) => part.replace(/^0+(?=\d+$)/, "")).join(".");
}

function readCommands(lines: readonly string[]) {
  return lines.flatMap((line, index) => {
    const match = line.match(commandLine);
    if (!match) return [];
    const word = match[1]!.toLowerCase().replace(/\s+/g, " ");
    const name = captureCommands.find((command) => command === word ||
      (word.length >= 2 && command !== "software versions" && command.startsWith(word)));
    return name ? [{ name, args: match[2]!.trim(), index }] : [];
  });
}

const switchTableHeader = /^Switch\s+Ports\s+Model\s+SW\s+Version\s+SW\s+Image(?:\s+Mode)?$/;
const switchTableRow = /^\*?\s*(\d+)\s+\d+\s+([A-Z0-9-]+)\s+(\S+)\s+\S+(?:\s+\S+)?$/;
const stackTableHeader = /^Switch#\s+Role\s+Mac Address\s+Priority\s+Version\s+State$/i;
const stackTableRow = /^\*?\s*(\d+)\s+(?:Master|Active|Standby|Member)\s+[\da-f.]+\s+\d+\s+\S+\s+\S+$/i;

function readSwitchTable(lines: readonly string[], header: number, pattern: RegExp): RegExpMatchArray[] {
  const rows: RegExpMatchArray[] = [];
  if (header < 0) return rows;
  for (const line of lines.slice(header + 1)) {
    if (!line || /^-+(?:\s+-+)*$/.test(line)) continue;
    const row = line.match(pattern);
    if (!row) break;
    rows.push(row);
  }
  return rows;
}

function parseIos(lines: readonly string[], ios: readonly string[], xe: readonly string[]): IdentityParse {
  if (xe.length > 1 || ios.length > 1) return { error: mixed };
  const modelPattern = xe.length ? /^C9\d{3}[A-Z]*-(?:[A-Z0-9]+-)*[A-Z0-9]+$/ : /^C1000(?:FE)?-(?:[A-Z0-9]+-)*[A-Z0-9]+$/;
  const classicVersion = ios[0]?.match(/, Version\s+([A-Za-z0-9.()]+),\s+RELEASE SOFTWARE\b/)?.[1];
  if (xe.length && ios[0] && !/\(CAT9K(?:_LITE)?_IOSXE\),/.test(ios[0])) return { error: mixed };
  if (!xe.length && !/\(C1000(?:FE)?-[A-Z0-9-]+\),/.test(ios[0] ?? "")) {
    return { error: "Image IOS trong `show version` không thuộc dòng Catalyst C1000/C1000FE." };
  }
  const version = xe.length ? xe[0]?.match(/^Cisco IOS XE Software,\s+Version\s+(\d+(?:\.[A-Za-z0-9-]+){2,})$/)?.[1] : classicVersion;
  const fields = values(lines, /^Model [Nn]umber\s*:\s*([A-Z0-9-]+)$/);
  const processors = values(lines, /^cisco ([A-Z0-9-]+)\s+\(.+\)\s+processor(?:\s+\(revision [^)]+\))?\s+with\s/i)
    .map((model) => model.toUpperCase());
  const header = lines.findIndex((line) => switchTableHeader.test(line));
  const stackHeader = lines.findIndex((line) => stackTableHeader.test(line));
  if (header !== lines.findLastIndex((line) => switchTableHeader.test(line)) ||
      stackHeader !== lines.findLastIndex((line) => stackTableHeader.test(line))) return { error: mixed };

  const rows = readSwitchTable(lines, header, switchTableRow);
  const stackRows = readSwitchTable(lines, stackHeader, stackTableRow);
  const memberSections = values(lines, /^Switch\s+(\d+)$/);
  if (rows.length > 1 || stackRows.length > 1 || memberSections.length || fields.length > 1 || processors.length > 1) return { error: stacked };
  if ([...rows, ...stackRows].some((row) => Number(row[1]) !== 1)) return { error: nonDefaultUnit };
  const model = oneValue([fields[0], processors[0], rows[0]?.[2]]);
  if (!model || !modelPattern.test(model) || !version || (header >= 0 && !rows.length) || (stackHeader >= 0 && !stackRows.length)) {
    return { error: "Output `show version` của Cisco thiếu model hoặc phiên bản đang chạy, hoặc các trường phần cứng chênh lệch." };
  }
  const observedVersion = xe.length ? iosXeVersion(version) : version;
  const otherVersions = [rows[0]?.[3], xe.length ? classicVersion : undefined].map((candidate) =>
    candidate && xe.length ? iosXeVersion(candidate) : candidate);
  if (!oneValue([observedVersion, ...otherVersions])) return { error: "Các trường phiên bản IOS trong `show version` chênh lệch." };
  return { identity: { os: xe.length ? "IOS XE" : "IOS", model, version: observedVersion } };
}

function parseNxos(lines: readonly string[], versionLines: readonly string[]): IdentityParse {
  const models = values(lines, /^cisco Nexus9000\s+((?:N9K-)?C[A-Z0-9]+(?:-[A-Z0-9]+)+)\s+Chassis$/i);
  const images = values(lines, /^NXOS image file is:\s+(\S+)$/);
  if (versionLines.length > 1 || models.length > 1 || images.length > 1) return { error: mixed };

  const version = versionLines[0]?.match(/^NXOS:\s+version\s+(\d+\.\d+\(\d+[a-z]?\))([MF])?(?:\s+\[(Maintenance|Feature) Release\])?$/);
  if (!version || !models[0]) return { error: "Output `show version` thiếu dòng phiên bản NXOS hoặc thông tin chassis Nexus 9000." };

  const imageName = images[0]?.split(/[/:]/).at(-1);
  if (imageName?.startsWith("aci-n9000.")) {
    return { error: "Chassis Nexus đang chạy image ACI. Wizard hỗ trợ Nexus chạy NX-OS độc lập." };
  }
  const activeImage = imageName?.match(/^nxos(?:64(?:-cs|-msll)?)?\.(\d+\.\d+)\.(\d+[a-z]?)(?:\.([MF]))?\.bin$/);
  const releaseType = version[3] === "Maintenance" ? "M" : version[3] === "Feature" ? "F" : undefined;
  const suffix = oneValue([version[2], releaseType, activeImage?.[3]]);
  if (activeImage && `${activeImage[1]}(${activeImage[2]})` !== version[1]) {
    return { error: "Phiên bản NXOS chênh lệch với phiên bản trong image đang chạy." };
  }
  if (!suffix) return { error: "Chưa xác định được hậu tố M/F nhất quán trong phiên bản hoặc image NXOS đang chạy." };

  const chassis = models[0].toUpperCase();
  const model = chassis.startsWith("N9K-") ? chassis : `N9K-${chassis}`;
  return { identity: { os: "NX-OS", model, version: version[1] + suffix } };
}

// The active release is the version on the lowercase "system:" line.
// A bracketed build identifier and the release under Last reset are separate fields.
function parseMds(lines: readonly string[], hasBanner: boolean, commands: ReturnType<typeof readCommands>): IdentityParse {
  const models = values(lines, mdsChassis);
  const versions = values(lines, mdsSystemVersionLine);
  const kickstarts = values(lines, /^kickstart:\s+version\b\s*(.*)$/);
  const images = values(lines, /^(?:system|kickstart) image file is:\s+(\S+)$/);
  const inventory = lines.flatMap((line, index) => chassisInventory.test(line) ? [index] : []);
  if (models.length > 1 || versions.length > 1 || kickstarts.length > 1 || images.length > 2 || inventory.length > 1) {
    return { error: mixed };
  }
  const system = versions[0]?.match(mdsRelease);
  const kickstart = kickstarts[0]?.match(mdsRelease);
  if (!hasBanner || !models[0] || !system) {
    return { error: "Dán show version đầy đủ của MDS, gồm dòng system: version và chassis trong Hardware." };
  }
  if (kickstarts.length && !kickstart) return { error: "Dòng kickstart: version trong show version của MDS không hợp lệ." };
  const release = system[1];
  const chassis = models[0].toUpperCase();
  const inventoryRow = inventory[0];
  const inventoryModel = inventoryRow === undefined ? undefined : lines[inventoryRow + 1]?.match(inventoryPid)?.[1];
  const inventoryRequested = commands.some(({ name }) => name === "inventory");
  if ((inventoryRequested || inventoryRow !== undefined) && !inventoryModel?.startsWith(`DS-C${chassis}-`)) {
    return { error: "PID chassis từ show inventory thiếu hoặc khác chassis trong show version." };
  }
  const commandAt = (row: number) => commands.findLast(({ index }) => index < row)?.name;
  if ((commands.some(({ name }) => name === "version") &&
    [nxBanner, mdsChassis, mdsSystemVersionLine].some((field) => commandAt(lines.findIndex((line) => field.test(line))) !== "version")) ||
    (inventoryRequested && inventoryRow !== undefined && commandAt(inventoryRow) !== "inventory")) {
    return { error: "Dán đúng kết quả dưới từng lệnh show version và show inventory từ cùng console MDS." };
  }
  const runningImages = images.flatMap((image) => {
    const match = image.split(/[/:]/).at(-1)?.match(/^(m[0-9][a-z0-9-]*?)(?:-kickstart)?-mz(?:-npe)?\.(\d+\.\d+)\.(\d+[a-z]?)\.bin$/i);
    return match ? [{ chassis: mdsImageChassis[match[1].toLowerCase()], release: `${match[2]}(${match[3]})` }] : [];
  });
  if (runningImages.some((image) => image.chassis && image.chassis !== chassis)) {
    return { error: "Image đang chạy thuộc model MDS khác chassis đã đọc." };
  }
  if (!oneValue([release, kickstart?.[1], ...runningImages.map((image) => image.release)])) {
    return { error: "Phiên bản system, kickstart hoặc image đang chạy trên MDS chênh lệch." };
  }
  return { identity: {
    os: sanMdsOs, model: inventoryModel ?? `MDS ${chassis}`, version: release,
    ...(!inventoryModel ? { scopeIssue: "Dán thêm show inventory từ cùng switch MDS để xác định đúng PID chassis." } : {}),
  } };
}

function parseSmart(lines: readonly string[], inventoryRows: readonly number[]): IdentityParse {
  if (inventoryRows.length > 1) return { error: stacked };
  const index = inventoryRows[0];
  const member = index === undefined ? undefined : lines[index]?.match(smartChassis)?.[1];
  const model = index === undefined ? undefined : lines[index + 1]?.match(inventoryPid)?.[1];
  if (!model || !smartPid.test(model)) {
    return { error: "Output Cisco Catalyst 1200/1300 thiếu dòng NAME của switch cùng PID từ `show inventory`." };
  }
  if (Number(member) !== 1) return { error: nonDefaultUnit };

  // The Version directly under Active-image is the image loaded at startup.
  const imageRows = lines.flatMap((line, row) => smartImage.test(line) ? [row] : []);
  const summaries = values(lines, /^Active-image version:\s*(\d+(?:\.\d+){3})$/);
  if (imageRows.length + summaries.length > 1) return { error: mixed };
  const activeRow = imageRows[0];
  const version = activeRow === undefined ? summaries[0] : lines[activeRow + 1]?.match(/^Version:\s*(\d+(?:\.\d+){3})$/)?.[1];
  if (!version) return { error: "Output Cisco Catalyst 1200/1300 thiếu phiên bản Active-image từ `show version`." };
  return { identity: { os: "Catalyst 1200/1300", model, version } };
}

function parseAsa(lines: readonly string[], banners: readonly number[]): IdentityParse {
  const hardware = lines.flatMap((line, index) => /^Hardware\s*:/i.test(line) ? [index] : []);
  const managers = lines.flatMap((line, index) => /^Device\s+Manager\s+Version\b/i.test(line) ? [index] : []);
  if (banners.length !== 1 || hardware.length > 1 || managers.length > 1) return { error: mixed };

  const shows = lines.flatMap((line, index) => {
    const prompt = /^([\w./-]+(?:\([^\n)]*\))?)[#>]\s*(.*)$/.exec(line);
    if (prompt) return [{ host: prompt[1], command: prompt[2], index }];
    return /^sh(?:ow?)?\s+/i.test(line) ? [{ host: "", command: line, index }] : [];
  });
  const commands = shows.filter(({ command }) => command);
  if (commands.length > 1 || new Set(shows.map(({ host }) => host).filter(Boolean)).size > 1) return { error: mixed };
  if (commands.some(({ command, index }) => !/^(?:sh|show)\s+(?:ver|version)$/i.test(command) || index >= banners[0])) {
    return { error: "Chỉ dán kết quả show version từ console ASA. Bỏ tham số lọc và các lệnh khác." };
  }

  const banner = banners[0];
  const version = lines[banner].match(asaVersion)?.[1];
  const model = lines[hardware[0]]?.match(/^Hardware\s*:\s*([A-Z][A-Z0-9-]{1,31})(?=\s*,|$)/i)?.[1].toUpperCase();
  const asdm = /^Device\s+Manager\s+Version\s+\d+\.\d+\(\d+(?:\.\d+)?\)\d*$/i.test(lines[managers[0]] ?? "");
  const end = shows.find(({ command, index }) => !command && index > banner)?.index ?? lines.length;
  if (!version || !model || !asdm || ![hardware[0], managers[0]].every((row) => row > banner && row < end)) {
    // FTD's diagnostic CLI can print an ASA software banner and the same Hardware entry.
    return { error: "Dán show version đầy đủ từ Cisco ASA, gồm Software Version, Device Manager Version và Hardware." };
  }
  return { identity: { os: "Cisco ASA", model, version } };
}

export function parseCiscoIdentity(text: string): IdentityParse {
  const lines = text.split("\n").map((line) => line.trim());
  const ios = lines.filter((line) => iosBanner.test(line));
  const xe = lines.filter((line) => xeBanner.test(line));
  const nx = lines.filter((line) => nxVersionLine.test(line));
  const nxBanners = lines.filter((line) => nxBanner.test(line));
  const asa = lines.flatMap((line, index) => asaBanner.test(line) ? [index] : []);
  const inventory = lines.flatMap((line, row) => smartChassis.test(line) ? [row] : []);
  const smart = inventory.some((row) => smartPid.test(lines[row + 1]?.match(inventoryPid)?.[1] ?? "")) ||
    lines.some((line) => smartImage.test(line)) ||
    (lines.some((line) => smartVersionLine.test(line)) && lines.some((line) => /^In-active-image version:/.test(line)));
  const isMds = lines.some((line, index) => mdsChassis.test(line) ||
    (chassisInventory.test(line) && /^PID:\s*DS-C9\d{3}/.test(lines[index + 1] ?? "")));
  const isNxos = nx.length + nxBanners.length > 0 || isMds;
  const familyCount = Number(ios.length + xe.length > 0) + Number(isNxos) + Number(smart) + Number(asa.length > 0);
  if (lines.some((line) => ftdMarker.test(line))) {
    return { error: "Kết quả có dấu hiệu của Cisco Threat Defense (FTD). Dùng show version từ console chạy Cisco ASA." };
  }
  if (!familyCount) return undefined;
  if (familyCount > 1 || nxBanners.length > 1) return { error: mixed };
  if (asa.length) return parseAsa(lines, asa);

  const commands = readCommands(lines);
  const hosts = values(lines, promptLine);
  if (new Set(hosts).size > 1 || new Set(commands.map((command) => command.name)).size !== commands.length) return { error: mixed };
  if (commands.some((command) => command.args) || lines.some((line) => line.includes("--More--"))) {
    return { error: "Dán output Cisco đầy đủ từ lệnh show, gồm mọi trang và các dòng switch. Bỏ tham số lọc trong lệnh." };
  }
  if (isMds) {
    if (nx.length || lines.some((line) => /^cisco Nexus9000\b/i.test(line))) return { error: mixed };
    return parseMds(lines, nxBanners.length === 1, commands);
  }
  if (isNxos) return parseNxos(lines, nx);
  if (smart) return parseSmart(lines, inventory);
  return parseIos(lines, ios, xe);
}
