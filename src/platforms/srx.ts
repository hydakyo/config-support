import { baselineControlStatus } from "../platform.ts";
import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, PreviewBlock, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformField } from "../platform.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "../portRange.ts";
import { srxFactoryCommands, srxFactoryKey, type SrxFactoryTarget } from "../srxFactoryObservation.ts";
import { integerInRange, isUnicastIpv4, parseCidr, type ParsedAddress } from "../validator.ts";

export const srxOs = "Junos OS SRX";
export const srxVersion = "24.4R2-S5";
const models = ["SRX300", "SRX320", "SRX340", "SRX345"] as const;

const releaseGuide = "https://supportportal.juniper.net/s/article/Junos-Software-Versions-Suggested-Releases-to-Consider-and-Evaluate";
const releaseNotice = "https://supportportal.juniper.net/s/article/2026-10-Security-Bulletin-Junos-OS-and-Junos-OS-Evolved-SRX-Series-Multiple-vulnerabilities-resolved";
const interfacesGuide = "https://www.juniper.net/documentation/us/en/software/junos/interfaces-security-devices/topics/topic-map/security-interface-config-aggregated-ethernet.html";
const ntpGuide = "https://www.juniper.net/documentation/us/en/software/junos/cli-reference/topics/ref/statement/server-edit-system-ntp.html";
const dnsGuide = "https://www.juniper.net/documentation/us/en/software/junos/cli-reference/topics/ref/statement/name-server-edit-system.html";
const commitGuide = "https://www.juniper.net/documentation/us/en/software/junos/cli/topics/topic-map/junos-configuration-commit.html";
const logicalInterfaceGuide = "https://www.juniper.net/documentation/us/en/software/junos/cli-reference/topics/ref/statement/disable-edit-interfaces.html";

const devices = models.map((model): DeviceCatalogEntry => {
  const large = model === "SRX340" || model === "SRX345";
  const total = large ? 16 : 8;
  const copper = large ? 8 : 6;
  const ports = Array.from({ length: total }, (_, index): Port => {
    const lan = index > 0 && index < total - 1;
    return {
      name: `ge-0/0/${index}`, label: `0/${index}`, frontPanelNumber: String(index),
      role: lan ? "LAN vlan-trust xuất xưởng" : "WAN DHCP xuất xưởng", media: index < copper ? "RJ45 · 1 GbE" : "SFP · 1 GbE",
      physical: true, vlan: lan, lacp: lan,
      verification: lan ? "Đối chiếu interface và thành viên vlan-trust qua console." : "Dành nguyên cấu hình WAN xuất xưởng.",
    };
  });
  if (large) ports.push({ name: "fxp0", label: "MGMT", role: "Quản trị OOB", media: "RJ45 · 1 GbE",
    physical: true, vlan: false, lacp: false, verification: "Đối chiếu cổng MGMT và subnet quản trị trên console." });
  const slug = model.toLowerCase();
  return {
    vendor: "juniper", os: srxOs, model, version: srxVersion, build: "", product: `${model} Firewall`, ports,
    reservedNames: ["fxp0", "irb.0", "vlan-trust"],
    sources: [
      { label: `Juniper · Cấu hình mặc định ${model}`, url: `https://www.juniper.net/documentation/us/en/hardware/${slug}/topics/topic-map/${slug}-configuring-junos.html` },
      { label: "Juniper · Số lượng và loại cổng theo model", url: "https://www.juniper.net/content/dam/www/assets/datasheets/us/en/security/srx300-line-services-gateways-branch-datasheet.pdf" },
      { label: "Juniper · Phiên bản đề xuất theo model", url: releaseGuide },
      { label: "Juniper · Phiên bản dịch vụ 24.4R2-S5", url: releaseNotice },
      { label: "Juniper · Chuyển đổi Ethernet giữa L2 và L3", url: "https://www.juniper.net/documentation/us/en/software/junos/multicast-l2/topics/topic-map/ethernet-port-switching-modes.html" },
      { label: "Juniper · LACP và VLAN tagging trên SRX", url: interfacesGuide },
      { label: "Juniper · Vô hiệu hóa logical interface", url: logicalInterfaceGuide },
      { label: "Juniper · Kiểm tra và commit Junos", url: commitGuide },
    ],
  };
});

const fields: PlatformField[] = [
  { key: "ntpPrimary", label: "NTP 1 (IPv4)" },
  { key: "ntpSecondary", label: "NTP 2 (IPv4)", hint: "Máy chủ dự phòng, khác NTP 1." },
  { key: "dnsPrimary", label: "DNS 1 (IPv4)" },
  { key: "dnsSecondary", label: "DNS 2 (IPv4)", hint: "Máy chủ dự phòng, khác DNS 1." },
  { key: "ports", label: "Cổng Layer 3", section: "interfaces", multiline: true,
    hint: "Nhập cổng LAN và IPv4/CIDR. Ví dụ ge-0/0/2 192.0.2.1/24." },
  { key: "lags", label: "AE LACP", section: "interfaces", multiline: true,
    hint: "Nhập AE và dải member cùng media. Ví dụ ae0 ge-0/0/3-4. Thêm IPv4/CIDR cuối dòng nếu đánh IP trực tiếp lên AE." },
  { key: "vlans", label: "VLAN subinterface 802.1Q", section: "interfaces", multiline: true,
    hint: "Nhập cổng LAN hoặc AE cha, VLAN ID và IPv4/CIDR. Ví dụ ae0 20 198.51.100.1/24." },
  { key: "factoryReviewed", label: "Xác nhận thiết bị mới và cáp dữ liệu đang rời", section: "interfaces",
    options: [{ value: "yes", label: "Đã đối chiếu console, cấu hình và các cổng sẽ dùng." }],
    hint: "Dùng console, đối chiếu đường quản trị và các cấu hình phụ thuộc trước khi tải CLI mạng." },
];

type NetworkField = "ports" | "lags" | "vlans";
type DirectPort = { name: string; address: string };
type Aggregate = { name: string; id: number; members: string[]; address?: string };
type TaggedPort = { parent: string; tag: string; address: string };

export function supportsSrx(device?: DeviceCatalogEntry): boolean {
  return !!device && devices.some((entry) => entry.vendor === device.vendor && entry.os === device.os &&
    entry.model === device.model && entry.version === device.version && entry.build === device.build);
}

export function srxInterfacePlan(input: ProjectInput, device: DeviceCatalogEntry) {
  const issues: Issue[] = [];
  const direct = new Map<string, DirectPort>();
  const groups = new Map<string, Aggregate>();
  const tags = new Map<string, TaggedPort>();
  const memberPorts = new Set<string>();
  const selected = new Set<string>();
  const eligible = portNameMap(device.ports);
  const aggregateEligible = portNameMap(device.ports.filter(({ lacp }) => lacp));
  const mediaByPort = new Map(device.ports.map(({ name, media }) => [name, media]));
  // Keep the access subnet on irb.0 and the independent management subnet on applicable models.
  const retained = [parseCidr("192.168.1.1/24")!];
  if (device.model === "SRX340" || device.model === "SRX345") retained.push(parseCidr("192.168.2.1/24")!);
  const subnets: ParsedAddress[] = [];

  function rows(field: NetworkField, parse: (parts: string[], fail: (message: string) => void) => void) {
    for (const [index, row] of (input.platform?.[field] ?? "").split(/\r?\n/).entries()) {
      const line = index + 1;
      const fail = (message: string) => issues.push({ path: `platform.${field}`, section: "interfaces", severity: "error", line,
        message: `Dòng ${line} · ${message}` });
      if (/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}/u.test(row)) fail("Dòng chứa ký tự điều khiển. Nhập lại thông số interface.");
      else if (row.trim()) parse(splitPortRow(row), fail);
    }
  }

  function addAddress(cidr: string, fail: (message: string) => void): boolean {
    const parsed = parseCidr(cidr);
    if (!parsed) { fail("Nhập địa chỉ IPv4/CIDR hợp lệ."); return false; }
    const overlaps = ({ first, last }: ParsedAddress) => parsed.first <= last && parsed.last >= first;
    if (retained.some(overlaps)) { fail("Subnet chồng lấn với mạng LAN hoặc OOB xuất xưởng còn giữ trên thiết bị."); return false; }
    if (subnets.some(overlaps)) { fail("Subnet chồng lấn với interface khác trong thiết kế."); return false; }
    subnets.push(parsed);
    return true;
  }

  rows("ports", ([raw = "", cidr = "", ...extra], fail) => {
    const name = eligible.get(raw.toLowerCase());
    if (!name || extra.length) { fail("Nhập cổng LAN hợp lệ và IPv4/CIDR theo thứ tự."); return; }
    if (direct.has(name)) { fail(`Cổng ${name} đã có trong thiết kế.`); return; }
    if (!addAddress(cidr, fail)) return;
    direct.set(name, { name, address: cidr });
    selected.add(name);
  });

  rows("lags", ([raw = "", selection = "", cidr, ...extra], fail) => {
    const name = raw.toLowerCase();
    const id = name.slice(2);
    if (!name.startsWith("ae") || !integerInRange(id, 0, 127) || extra.length) {
      fail("Nhập tên ae0 đến ae127, member và IPv4/CIDR tùy chọn."); return;
    }
    if (groups.has(name)) { fail(`Interface ${name} đã có trong thiết kế.`); return; }
    const result = resolvePortSelection(selection, aggregateEligible);
    if (typeof result === "string") { fail(result); return; }
    const members = result.names;
    if (members.length < 2 || members.length > 16) { fail("Mỗi AE cần từ 2 đến 16 member."); return; }
    if (new Set(members.map((port) => mediaByPort.get(port))).size !== 1) { fail("Dùng member cùng loại cổng và cùng tốc độ trong một AE."); return; }
    const used = members.find((port) => direct.has(port) || memberPorts.has(port));
    if (used) { fail(`Cổng ${used} đã có IP trực tiếp hoặc thuộc AE khác.`); return; }
    if (cidr !== undefined && !addAddress(cidr, fail)) return;
    groups.set(name, { name, id: Number(id), members, address: cidr });
    for (const port of members) {
      memberPorts.add(port);
      selected.add(port);
    }
  });

  rows("vlans", ([raw = "", tag = "", cidr = "", ...extra], fail) => {
    const key = raw.toLowerCase();
    const parent = eligible.get(key) ?? (groups.has(key) ? key : undefined);
    if (!parent || !integerInRange(tag, 1, 4094) || extra.length) {
      fail("Nhập cổng LAN hoặc AE đã khai báo, VLAN ID từ 1 đến 4094 và IPv4/CIDR."); return;
    }
    if (direct.has(parent) || groups.get(parent)?.address || memberPorts.has(parent)) {
      fail(`Cổng cha ${parent} cần dành riêng cho VLAN tagging.`); return;
    }
    const unit = `${parent}.${tag}`;
    if (tags.has(unit)) { fail(`VLAN ${tag} đã dùng trên ${parent}.`); return; }
    if (!addAddress(cidr, fail)) return;
    tags.set(unit, { parent, tag, address: cidr });
    if (!groups.has(parent)) selected.add(parent);
  });

  const selectedPorts = [...selected].sort((a, b) => Number(a.split("/").at(-1)) - Number(b.split("/").at(-1)));
  const aggregates = [...groups.keys()].sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
  const target: SrxFactoryTarget | undefined = selectedPorts.length && !issues.length ? {
    hostname: input.device.hostname, ports: selectedPorts, aggregates,
    fingerprint: JSON.stringify([[...direct.values()], [...groups.values()], [...tags.values()]]),
  } : undefined;
  return { issues, selectedPorts, aggregates, target, direct: [...direct.values()], groups: [...groups.values()], tags: [...tags.values()] };
}

function baseline(input: ProjectInput, issues: Issue[]) {
  const hostname = input.device.hostname;
  const lines = [`set system host-name ${hostname}`];
  const controls: BaselineItem[] = [{ id: "hostname", code: "SRX-SYS-01", group: "Hệ thống", label: "Hostname",
    value: hostname, source: "Thông tin thiết bị", status: "emit", criterion: "Khớp tên firewall đã quy hoạch.", evidence: "Đối chiếu show version." }];

  for (const [field, label, code, prefix, guide] of [
    ["ntp", "Đồng bộ giờ", "SRX-NTP-01", "set system ntp server", ntpGuide],
    ["dns", "Phân giải tên", "SRX-DNS-01", "set system name-server", dnsGuide],
  ] as const) {
    const primary = input.platform?.[`${field}Primary`] ?? "";
    const secondary = input.platform?.[`${field}Secondary`] ?? "";
    const validPrimary = isUnicastIpv4(primary);
    const validSecondary = !secondary || (isUnicastIpv4(secondary) && secondary !== primary);
    const ready = validPrimary && validSecondary;
    if ((primary || secondary) && !validPrimary) issues.push({ path: `platform.${field}Primary`, section: "baseline",
      severity: "error", message: `Nhập IPv4 hợp lệ cho ${field.toUpperCase()} 1.` });
    if (!validSecondary) issues.push({ path: `platform.${field}Secondary`, section: "baseline",
      severity: "error", message: `Nhập IPv4 hợp lệ và khác ${field.toUpperCase()} 1.` });
    if (ready) {
      lines.push(`${prefix} ${primary}${field === "ntp" ? " prefer" : ""}`);
      if (secondary) lines.push(`${prefix} ${secondary}`);
    }
    controls.push({ id: field, code, group: "Dịch vụ hệ thống", label, value: ready ? [primary, secondary].filter(Boolean).join(" / ") : "Theo thiết kế",
      source: "Thiết kế triển khai", status: ready ? "emit" : "missing", criterion: "Dùng máy chủ đã duyệt và kiểm tra tuyến đến máy chủ.",
      evidence: field === "ntp" ? "Đối chiếu show ntp associations." : "Đối chiếu show configuration system name-server.", url: guide });
  }
  controls.push({ id: "management", code: "SRX-ADM-01", group: "Quản trị", label: "Kiểm tra đường quản trị",
    value: "Theo thiết kế", source: "Quy trình triển khai", status: "manual", criterion: "Giữ phiên console, đối chiếu WAN, fxp0, LAN quản trị, NTP và DNS theo thiết kế.",
    evidence: "Kiểm tra quyền truy cập, allowed host-inbound services và tuyến sau commit." });
  return { lines, controls };
}

function generate(input: ProjectInput, device: DeviceCatalogEntry) {
  const plan = srxInterfacePlan(input, device);
  const issues = plan.issues;
  const { lines, controls } = baseline(input, issues);
  const blocks: Block[] = [];
  const baselineReady = !issues.some(({ section }) => section === "baseline");
  if (baselineReady) {
    blocks.push({ file: "01-baseline.cli", title: "SRX · Baseline hệ thống", cli: lines.join("\n") + "\n" });
  }
  const previewBlocks: PreviewBlock[] = [];
  const evidence = input.srxFactoryObservation;
  const target = plan.target;
  const verified = !!target && !!evidence && evidence.targetKey === srxFactoryKey(device, target) &&
    Number.isInteger(evidence.aeCount) && evidence.aeCount >= 0 && evidence.aeCount <= 128 &&
    target.ports.every((port) => evidence.ports?.[port] === "empty" || evidence.ports?.[port] === "factory-trust");
  const reviewed = verified && input.platform?.factoryReviewed === "yes";
  const activation: string[] = [];
  const allLanPortsUsed = !!target && device.ports.filter(({ vlan }) => vlan).length === target.ports.length;

  if (target && !input.srxFactoryRejected) {
    const cleanup = verified ? target.ports.filter((port) => evidence.ports[port] === "factory-trust") : [];
    const commands = cleanup.map((name) => `delete interfaces ${name} unit 0`);
    const requiredCount = plan.groups.reduce((count, { id }) => Math.max(count, id + 1), 0);
    if (verified && requiredCount > evidence.aeCount) commands.push(`set chassis aggregated-devices ethernet device-count ${requiredCount}`);
    const stageAddress = (parent: string, unit: string, address: string) => {
      commands.push(`set interfaces ${parent} unit ${unit} disable`, `set interfaces ${parent} unit ${unit} family inet address ${address}`);
      activation.push(`delete interfaces ${parent} unit ${unit} disable`);
    };
    for (const { name, address } of plan.direct) stageAddress(name, "0", address);
    for (const { name, members, address } of plan.groups) {
      for (const port of members) commands.push(`set interfaces ${port} gigether-options 802.3ad ${name}`);
      commands.push(`set interfaces ${name} aggregated-ether-options lacp active`);
      if (address) stageAddress(name, "0", address);
    }
    const taggedParents = new Set<string>();
    for (const { parent, tag, address } of plan.tags) {
      if (!taggedParents.has(parent)) commands.push(`set interfaces ${parent} vlan-tagging`);
      taggedParents.add(parent);
      commands.push(`set interfaces ${parent} unit ${tag} vlan-id ${tag}`);
      stageAddress(parent, tag, address);
    }
    const block = { file: "02-interfaces.cli", title: "SRX · IPv4, AE và VLAN", cli: commands.join("\n") + "\n" } as const;
    const reviewDetail = verified ? `${cleanup.length ? "Các lệnh đầu khối tháo đúng cổng đã chọn khỏi vlan-trust. " : ""}Giữ cáp dữ liệu rời và kiểm tra candidate trên console. Các unit IPv4 mới được giữ tắt.`
      : `CLI thiết kế để đối chiếu. Đọc console để xác định cấu hình LAN xuất xưởng${requiredCount ? ` và ngưỡng AE cần ${requiredCount} interface` : ""} trước khi nạp. Các unit IPv4 mới được giữ tắt.`;
    const detail = allLanPortsUsed
      ? `${reviewDetail} Thiết kế dùng hết cổng LAN. Chuẩn bị truy cập qua ${device.ports.some(({ name }) => name === "fxp0") ? "console hoặc cổng MGMT" : "console"}.`
      : reviewDetail;
    previewBlocks.push({ ...block, detail });
    if (reviewed) blocks.push(block);
  }
  if (target && input.srxFactoryRejected) issues.push({ path: "srxFactory", section: "interfaces", severity: "error",
    message: "Kết quả console chưa đối chiếu được với thiết kế. Kiểm tra lại đúng thiết bị và các cổng đã chọn rồi đọc lại." });
  else if (target && !verified) issues.push({ path: "srxFactory", section: "interfaces", severity: "error", pending: true,
    message: "Đọc trạng thái SRX standalone và cấu hình cổng đang chọn từ console để mở tải CLI mạng." });
  else if (target && !reviewed) issues.push({ path: "platform.factoryReviewed", section: "interfaces", severity: "error", pending: true,
    message: "Xác nhận thiết bị mới, cáp dữ liệu đang rời và còn truy cập console để tải CLI mạng." });

  return { issues, blocks, previewBlocks, controls: baselineControlStatus(controls, baselineReady),
    preflight: [...(target ? srxFactoryCommands(target) : ["show version | no-more", "show chassis cluster status"]),
      "show interfaces terse", "show route", "show system commit"],
    checks: [
      "Dùng console của SRX mới chạy standalone và giữ cáp dữ liệu rời. Đối chiếu bản Junos bằng show version và thiết lập xác thực root qua console theo quy trình triển khai trước commit đầu tiên.",
      "Đọc trạng thái các cổng đã chọn trước khi nạp. Wizard chỉ sinh lệnh tháo thành viên vlan-trust khi cấu hình mặc định trực tiếp đã được đối chiếu. Kiểm tra WAN DHCP, irb.0, DHCP LAN, fxp0 và các subnet hiện tại.",
      "Đối chiếu ZTP và dịch vụ quản trị mặc định theo quy trình của dự án trước khi nối WAN.",
      "Dùng configure exclusive từ console. Nạp CLI mạng vào cùng một candidate để tháo L2 trước khi thêm cấu hình mới. Đối chiếu show | compare và chạy commit check trước khi nạp thử.",
      'Chạy commit confirmed comment "SRX stage" sau khi kiểm tra candidate. Kiểm tra quyền truy cập, dùng run show system commit để xem thời hạn hoàn tác và chỉ dùng commit comment "SRX verified" sau khi kết quả đạt. Trong thời hạn hoàn tác, commit check cũng xác nhận thay đổi.',
      "Đối chiếu zone, host-inbound, policy, NAT, tuyến và đầu đối tác LACP/VLAN theo thiết kế đã duyệt trước khi bật các unit mới. Với LACP, xác nhận tốc độ vật lý, nhóm ở đầu đối tác và show lacp interfaces.",
      ...(activation.length && reviewed && !input.srxFactoryRejected ? ["Khi đã đối chiếu chính sách và sẵn sàng kết nối các đường dữ liệu, vào configure exclusive và bật đúng các unit sau.",
        ...activation.map((command) => `\`${command}\``),
        'Đối chiếu show | compare, chạy commit check rồi commit confirmed comment "SRX activate". Kiểm tra show interfaces terse, tuyến và lưu lượng dự kiến. Xác nhận bằng commit comment "SRX activation verified" sau khi kiểm tra đạt.'] : []),
    ],
  };
}

export const srx: PlatformAdapter = { devices, fields, generate };
