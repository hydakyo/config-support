import type { IdentityParse } from "./deviceIdentityTypes.ts";

const hpeSku = /^[A-Z][A-Z0-9]{3}\d[A-Z]$/i;
const switchPrompt = /^(?:[\w.-]+@)?([\w.-]+)(?:\([^)]*\))?[>#]\s*(?:show\s+(?:system|version|modules|stacking|vsf|virtual-chassis)\b.*)?$/i;
const comwarePrompt = /^<([\w.-]+)>\s*(?:display\s+(?:version|device\s+manuinfo)\b.*)?$/i;
const vrpPrompt = /^(?:<([\w.-]+)>|\[([\w.-]+)\])\s*(dis(?:play)?\s+ver(?:sion)?)?$/i;
const cxChassisWithBundles = new Set(["JL635A", "JL636A", "JL717C", "JL718C"]);

function fields(lines: string[], pattern: RegExp): string[] {
  return lines.flatMap((line) => {
    const match = pattern.exec(line);
    return match ? [match[1]] : [];
  });
}

function multipleOutputs(os: string): IdentityParse {
  return { error: `${os} có nhiều khối nhận diện. Dán kết quả của một thiết bị.` };
}

function parseAosCx(lines: string[]): IdentityParse {
  const versions = fields(lines, /^(?:ArubaOS|AOS)-CX Version\s*:\s*(.*)$/i);
  if (versions.length === 0) return;

  const products = fields(lines, /^Product Name\s*:\s*(.*)$/i);
  if (versions.length > 1 || products.length > 1) return multipleOutputs("AOS-CX");

  const model = products[0]?.split(/\s+/)[0]?.toUpperCase();
  const version = /^(?:[A-Z]{2}\.)?(\d+\.\d+\.\d+(?:[.-][A-Z0-9]+)*)$/i.exec(versions[0])?.[1];
  if (!model || !hpeSku.test(model) || !version) {
    return { error: "Dán kết quả show system của AOS-CX có mã SKU ở Product Name và trường AOS-CX Version hoặc ArubaOS-CX Version." };
  }

  // The table can include configured members whose status is Not Present.
  const vsfHeader = lines.findIndex((line) => /^Mbr\s+MAC Address\s+Type\s+Status\b/i.test(line));
  const otherMember = vsfHeader >= 0 && lines.slice(vsfHeader + 1).some((line) => (
    /^(?!1\s)\d+\s+(?:(?:[\da-f]{2}:){5}[\da-f]{2}\s+)?[A-Z][A-Z0-9]{3}\d[A-Z]\s+/i.test(line)
  ));
  if (otherMember) return { error: "Danh sách VSF của AOS-CX có thành viên ngoài member 1. Chọn switch standalone." };

  const identity = { os: "AOS-CX", model, version: version.toUpperCase() };
  if (cxChassisWithBundles.has(model)) {
    return { identity: { ...identity, scopeIssue: "CLI báo SKU chassis. Đối chiếu SKU bundle trên nhãn hoặc chứng từ thiết bị rồi chọn model thủ công." } };
  }
  return { identity };
}

function parseAosSwitch(lines: string[]): IdentityParse {
  const moduleHeader = /^Status and Counters\s*-\s*Module Information$/i;
  const memoryHeader = /^RAM and Flash\s*[-–]\s*System Memory Information$/i;
  const imageStamp = /^Image stamp\s*:/i;
  const imageStart = lines.findIndex((line) => imageStamp.test(line));
  const chassis = fields(lines, /^Chassis\s*:\s*(.*)$/i);
  const productSkus = fields(lines, /^Product SKU\s*:\s*(.*)$/i);
  if (imageStart < 0 && !lines.some((line) => moduleHeader.test(line) || memoryHeader.test(line))) return;

  if (chassis.length > 1 || productSkus.length > 1 || lines.slice(imageStart + 1).some((line) => imageStamp.test(line))) {
    return multipleOutputs("AOS-Switch");
  }
  if (lines.some((line) => (
    /^(?:Stack|VSF) Status\s*:\s*(?:Fragment\s+)?Active\b/i.test(line) ||
    /^\d+\/(?:[A-Z]|MM\d+)\s+J[A-Z0-9]{3}\d[A-Z]\b/i.test(line)
  ))) {
    return { error: "Kết quả AOS-Switch có stacking hoặc VSF. Chọn switch standalone." };
  }

  const imageEnd = lines.findIndex((line, index) => index > imageStart && (
    /^Boot Image\s*:/i.test(line) || moduleHeader.test(line) || memoryHeader.test(line) || switchPrompt.test(line)
  ));
  const versions = imageStart >= 0 ? fields(
    lines.slice(imageStart + 1, imageEnd < 0 ? undefined : imageEnd),
    /^([A-Z]{1,3}\.\d{2}\.\d{2}\.\d+[A-Z0-9]*)$/i,
  ) : [];
  const chassisName = chassis[0]?.split(/\s+Serial Number\s*:/i)[0].trim();
  const chassisSku = chassisName?.split(/\s+/).at(-1)?.toUpperCase();
  const productSku = productSkus[0]?.toUpperCase();
  const models = [chassisSku, productSku].filter((sku): sku is string => Boolean(sku && hpeSku.test(sku)));
  if (new Set(models).size > 1) return { error: "Mã SKU AOS-Switch khác giữa Chassis và Product SKU." };
  const model = models[0];
  if (versions.length !== 1 || !model) {
    return { error: "Dán show version và show system memory từ cùng một AOS-Switch để đọc Image stamp và Product SKU. Mã J trong Chassis của show modules cũng hợp lệ." };
  }

  return { identity: { os: "AOS-Switch", model, version: versions[0].toUpperCase() } };
}

const comwareReleaseToken = /^(R?\d{4}(?:P\d+)?)(-[A-Z0-9]+)?$/i;
const comwareImagePath = /^flash:\/(5140ei|5510hi|5520hi)-cmw710-(boot|system)-(r\d{4}(?:p\d+)?(?:-[a-z0-9]+)?)\.bin$/i;
const comwareCpuSlot = /^Slot\s+(\d+)\s+CPU\s+0\s*:$/i;

function baseComwareRelease(release: string): string {
  return release.toUpperCase().replace(/^R/, "").split("-")[0];
}

function parseComware(lines: string[]): IdentityParse {
  const headers = fields(lines, /^HPE Comware Software,\s*(.*)$/i);
  if (headers.length === 0) return;

  const uptime = fields(lines, /^HPE\s+(?:FlexNetwork\s+)?(\d{4}\b.*?)\s+uptime is\b/i);
  const boards = fields(lines, /^Release Version\s*:\s*(.*)$/i);
  const bootImages = fields(lines, /^Boot image\s*:\s*(.*)$/i);
  const systemImages = fields(lines, /^System image\s*:\s*(.*)$/i);
  if ([headers, uptime, boards, bootImages, systemImages].some((items) => items.length > 1)) {
    return multipleOutputs("Comware");
  }
  const slots = fields(lines, /^Slot\s+(\d+)\s*:/i);
  const cpuSlots = fields(lines, comwareCpuSlot);
  if (slots.length > 1 || cpuSlots.length > 1 || [...slots, ...cpuSlots].some((slot) => slot !== "1")) {
    return { error: "Kết quả Comware có slot ngoài phạm vi switch standalone member 1." };
  }

  const header = /^Version\s+(7\.\d+\.\d+),\s*Release\s+(\S+)$/i.exec(headers[0]);
  const release = header?.[2].match(comwareReleaseToken);
  if (!header || !release) {
    return { error: "Dán dòng HPE Comware Software từ display version, gồm phiên bản Comware 7 và Release đang chạy." };
  }

  const number = baseComwareRelease(release[1]);
  const headerVariant = release[2]?.toUpperCase();
  const uptimeModel = uptime[0]?.split(/\s+/).at(-1)?.toUpperCase();
  const uptimeSku = uptimeModel && hpeSku.test(uptimeModel) ? uptimeModel : undefined;
  const board = boards[0]?.match(/^HPE\s+(?:FlexNetwork\s+)?(\d{4})\b.*\s+(\S+?)-(R?\d{4}(?:P\d+)?(?:-[A-Z0-9]+)?)$/i);
  const boardSku = board && hpeSku.test(board[2]) ? board[2].toUpperCase() : undefined;
  const cpuSlot = lines.findIndex((line) => comwareCpuSlot.test(line));
  const label = cpuSlot >= 0 && lines[cpuSlot + 1]?.match(/^DEVICE_NAME\s*:\s*(?:HPE\s+)?(\d{4})\b.*\s+(\S+)$/i);
  const labelSku = label && hpeSku.test(label[2]) ? label[2].toUpperCase() : undefined;
  const family = uptime[0]?.slice(0, 4) ?? board?.[1] ?? (label && label[1]);
  const boardVariant = boardSku ? board?.[3].match(comwareReleaseToken)?.[2]?.toUpperCase() : undefined;
  const skus = new Set([uptimeSku, boardSku, labelSku].filter((sku) => sku !== undefined));
  if (skus.size > 1 || (labelSku && label && family !== label[1]) || (boardSku && board && (
    family !== board[1] || baseComwareRelease(board[3]) !== number || (headerVariant && boardVariant && headerVariant !== boardVariant)
  ))) {
    return { error: "SKU hoặc Release của chassis Comware khác giữa các dòng trong display version." };
  }

  const [model] = skus;
  if (!model) {
    return { error: "Chưa thấy SKU chassis trong display version. Bổ sung display device manuinfo của cùng thiết bị, gồm DEVICE_NAME trong Slot 1 CPU 0." };
  }

  // Some HPE release notes show -US only in the active boot and system image names.
  const boot = bootImages[0]?.match(comwareImagePath);
  const system = systemImages[0]?.match(comwareImagePath);
  const images = [boot, system];
  if (images.some((image, index) => image && (
    image[1].slice(0, 4) !== family || image[2].toLowerCase() !== (index === 0 ? "boot" : "system") ||
    baseComwareRelease(image[3]) !== number
  ))) {
    return { error: "Release hoặc dòng thiết bị của image đang chạy khác thông tin chassis Comware." };
  }
  const imageVariants = images.flatMap((image) => image ? [image[3].match(comwareReleaseToken)?.[2]?.toUpperCase()] : []);
  const reportedVariants = new Set([headerVariant, boardVariant, ...imageVariants].filter(Boolean));
  if (reportedVariants.size > 1 || (reportedVariants.size === 1 && imageVariants.includes(undefined))) {
    return { error: "Boot image, System image và Release không thống nhất về biến thể Comware đang chạy." };
  }
  const imageVariant = imageVariants[0];
  if (!headerVariant && (imageVariant || boardVariant) && imageVariants.length !== 2) {
    return { error: "Cần cả Boot image và System image trong display version để xác định biến thể Comware đang chạy." };
  }
  const build = `R${number}${headerVariant ?? imageVariant ?? ""}`;
  return { identity: { os: "Comware 7", model, version: header[1], build } };
}

function parseJunos(lines: string[]): IdentityParse {
  const versions = fields(lines, /^Junos\s*:\s*(.*)$/i);
  if (versions.length === 0) return;

  const models = fields(lines, /^Model\s*:\s*(.*)$/i);
  if (versions.length > 1 || models.length > 1) return multipleOutputs("Junos OS");
  const members = fields(lines, /^fpc(\d+)\s*:\s*$/i);
  if (members.length > 1 || members.some((member) => member !== "0") || lines.some((line) => /^\d+\s+\(FPC [1-9]\d*\)/i.test(line))) {
    return { error: "Kết quả Junos OS có member ngoài phạm vi standalone FPC 0." };
  }

  const model = models[0]?.toUpperCase();
  const version = versions[0].toUpperCase();
  if (model && /^SRX\d{3,4}(?:-[A-Z0-9]+)*$/.test(model)) {
    const release = /^(\d+\.\d+R\d+(?:-S\d+)?)(?:\.(\d+))?$/.exec(version);
    if (!release) return { error: "Dán show version của SRX có đúng trường Model và bản Junos OS đang chạy." };
    return { identity: { os: "Junos OS SRX", model, version: release[1], ...(release[2] ? { observedOsBuild: release[2] } : {}) } };
  }
  if (!model || !/^(?:EX|QFX)\d{4}(?:-[A-Z0-9]+)*$/.test(model) || !/^\d+\.\d+[RX]\d+(?:[.-][A-Z0-9]+)*$/.test(version)) {
    return { error: "Dán show version có trường Model của switch EX/QFX và phiên bản trong trường Junos." };
  }
  return { identity: { os: "Junos OS", model, version } };
}

function parseEos(lines: string[]): IdentityParse {
  const models = fields(lines, /^Arista\s+((?:DCS|CCS)-[A-Z0-9]+(?:-[A-Z0-9]+)*)$/i);
  const versions = fields(lines, /^Software image version\s*:\s*(.*)$/i);
  if (models.length === 0 && versions.length === 0) return;
  if (versions.length > 1 || models.length > 1) return multipleOutputs("EOS");

  const model = models[0]?.toUpperCase();
  const version = versions[0]?.toUpperCase();
  if (!model || !version || !/^\d+\.\d+\.\d+(?:\.\d+)*[A-Z]?(?:-[A-Z0-9.]+)?$/.test(version)) {
    return { error: "Dán show version của Arista EOS có dòng model và trường Software image version." };
  }
  return { identity: { os: "EOS", model, version } };
}

function parseVrp(lines: string[]): IdentityParse {
  const headers = lines.filter((line) => /^Huawei YunShan OS$/i.test(line));
  if (!headers.length) return;
  const versions = fields(lines, /^Version\s+(.+)$/i);
  const patchVersions = fields(lines, /^Patch Version\s*:\s*(.*)$/i);
  const prompts = lines.map((line) => vrpPrompt.exec(line)).filter((prompt) => prompt !== null);
  const hosts = new Set(prompts.map(([, userView, systemView]) => (userView ?? systemView).toLowerCase()));
  if (headers.length > 1 || versions.length > 1 || patchVersions.length > 1 || hosts.size > 1 ||
    prompts.filter(([, , , command]) => command).length > 1) return multipleOutputs("Huawei VRP");
  const release = /^(\d+(?:\.\d+){2,3})\s+\(S5700\s+(V600R\d{3}C\d{2})(SPC\d+)?\)$/i.exec(versions[0] ?? "");
  const roleRows = lines.flatMap((line) => {
    const member = /^([A-Z0-9-]+)\s*\(([A-Z]+)\)\s+(\d+)\s*:\s*uptime is\b/i.exec(line);
    return member ? [member] : [];
  });
  if (roleRows.length > 1 || (roleRows.length === 1 && (roleRows[0][2].toLowerCase() !== "master" || roleRows[0][3] !== "1"))) {
    return { error: "Kết quả Huawei có member ngoài phạm vi switch độc lập slot 1." };
  }
  const model = roleRows[0]?.[1].toUpperCase();
  const boardTypes = fields(lines, /^(?:\d+\.\s*)?Board Type\s*:\s*([A-Z0-9-]+)$/i);
  if (!release || !model || !/^S5735-L\d+[A-Z0-9]+-[A-Z0-9]+-V2$/.test(model)) {
    return { error: "Dán display version của Huawei S5735-L-V2, gồm phiên bản S5700 và dòng uptime của chassis slot 1." };
  }
  if (boardTypes.length > 1 || boardTypes.some((board) => board.toUpperCase() !== model)) {
    return { error: "Model Huawei khác nhau giữa dòng uptime và Board Type. Đọc lại từ một switch." };
  }
  const patch = patchVersions[0]?.toUpperCase();
  const build = [release[3]?.toUpperCase(), patch && !/^(?:-|NONE|NULL|N\/A)$/.test(patch) ? patch : undefined].filter(Boolean).join(" ");
  return { identity: { os: "VRP", model, version: release[2].toUpperCase(), observedOsBuild: release[1], ...(build ? { build } : {}) } };
}

export function parseSwitchIdentity(text: string): IdentityParse {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim());
  const matches = [parseAosCx, parseAosSwitch, parseComware, parseJunos, parseEos, parseVrp]
    .map((parse) => parse(lines)).filter((result) => result !== undefined);
  if (matches.length > 1) return { error: "Kết quả có thông tin từ nhiều hệ điều hành. Dán kết quả của một thiết bị." };
  const result = matches[0];
  if (result && "identity" in result && result.identity.os !== "VRP") {
    const prompt = result.identity.os === "Comware 7" ? comwarePrompt : switchPrompt;
    const hosts = new Set(fields(lines, prompt).map((host) => host.toLowerCase()));
    if (hosts.size > 1) return multipleOutputs(result.identity.os);
  }
  return result;
}
