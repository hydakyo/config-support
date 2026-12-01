import type { BaselineItem, DeviceCatalogEntry, Issue, Port, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformField, PlatformOutput } from "../platform.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "../portRange.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from "../validator.ts";

const root = "https://arubanetworking.hpe.com/techdocs";
const docs = `${root}/AOS-S/16.11`;
const pdf = `${root}/AOS-Switch/16.11`;
const source = {
  release24: `${root}/AOS-Switch/RN/16.11/AOS-SSwitch16.11.0024RN.pdf`,
  release27: `${root}/AOS-Switch-RN/Content/16.11RN/WC/Fixes.htm`,
  releaseKB: `${root}/AOS-Switch-RN/Content/16.11RN/KB/Fixes.htm`,
  enhancements: `${root}/AOS-Switch-RN/Content/16.11RN/WC/Enhancements.htm`,
  enhancementsKB: `${root}/AOS-Switch-RN/Content/16.11RN/KB/Enhancements.htm`,
  hardware2930F: "https://www.arubanetworks.com/techdocs/hardware/switches/2930/IGSG/Aruba_2930_IGSG.pdf",
  hardware2930M: `${root}/hardware/switches/2930/IGSG/igsg_2930M.pdf`,
  hardware2530: "https://www.hpe.com/psnow/doc/c04111414",
  hardware2540: "https://support.hpe.com/hpesc/public/api/document/c05325081?v=1672261942000",
  hardware3810M: `${root}/hardware/switches/3810/IGSG/3810_igsg.pdf`,
  operation: `${pdf}/Aruba%20Basic%20Operation%20Guide%20for%20AOS-S%2016.11.pdf`,
  dhcp: `${root}/hpe-central/content/get-started-with-hpe-aruba-networking-central/quick-start-onboarding-standalone-aos-s-switch.html`,
  trunks: `${root}/central/2.5.8/content/nms/aos-switch/cfg/conf_trunk_grp.htm`,
  trunkGroups: `${root}/fedramp/webhelp/content/nms/aos-switch/cfg/conf_trunk_grp.htm`,
};

const families = {
  "2930F": { guide: "WC", trunkLimit: 60, hardware: source.hardware2930F },
  "2930M": { guide: "WC", trunkLimit: 60, hardware: source.hardware2930M },
  "2530": { guide: "YAYB", trunkLimit: 24, hardware: source.hardware2530 },
  "2540": { guide: "YC", trunkLimit: 26, hardware: source.hardware2540 },
  "3810M": { guide: "KB", trunkLimit: 144, hardware: source.hardware3810M },
} as const;

type Family = keyof typeof families;
type MediaGroup = [count: number, media: string, role: "Downlink" | "Uplink"];

const copper = "1 GbE RJ45";
const copperPoe = `${copper} PoE+`;
const sfp = "1 GbE SFP";
const sfpPlus = "1/10 GbE SFP/SFP+";
const dual = "RJ45 hoặc SFP · dual-personality";
const dualPoe = "RJ45 PoE+ hoặc SFP · dual-personality";

function deviceEntry(family: Family, model: string, product: string, version: string, groups: MediaGroup[]) {
  const { guide, hardware } = families[family];
  const managementName = guide === "WC" ? "2930%20M%26F" : guide === "KB" ? "3810M%265400R" : family;
  const securityName = guide === "WC" ? "2930MF" : guide === "KB" ? "3810M5400R" : family;
  const management = `${pdf}/Aruba%20${managementName}%20Management%20and%20Configuration%20Guide%20for%20AOS-S%2016.11.pdf`;
  const security = `${pdf}/Aruba%20${securityName}%20Access%20Security%20Guide%20for%20AOS-S%2016.11.pdf`;
  const guideContent = `${guide}/content/${guide === "KB" ? "kb" : "common%20files"}`;
  const stp = `${docs}/ATMG/${guideContent}/ena-dis-spa-tre-ope.htm`;
  const vlans = `${docs}/ATMG/${guideContent}/${guide === "KB" ? "cnf-sta-vla-per-por-set" : "cnf-cha-sta-vla-per-por-set-cli"}.htm`;
  const lacp = guide === "YAYB" ? management : `${docs}/MCG/${guideContent}/cnf-sta-tru-sta-lac-tru-gro.htm`;
  const ztp = guide === "YAYB" ? management : `${docs}/MCG/${guideContent}/dis-ztp.htm`;
  const hasStackingModule = family === "2930M" || family === "3810M";
  const services = {
    dns: guide === "KB" ? `${docs}/IPV6/${guideContent}/ip-dns-ser-add-pri.htm` :
      guide === "YC" ? `${docs}/MCG/${guideContent}/cnf-dns-ent.htm` : management,
    syslog: guide === "YC" || guide === "KB" ? `${docs}/MCG/${guideContent}/sen-log-mes-usi-tcp.htm` : management,
  };
  let number = 0;
  const ports = groups.flatMap(([count, media, role]) => Array.from({ length: count }, () => {
    const name = String(++number);
    return {
      name, label: name, media, role, physical: true, vlan: true, lacp: true,
      verification: family === "2930F" ? "Switch standalone, VSF tắt" : family === "3810M" ? "Switch standalone, stacking tắt" : "Switch standalone",
      note: media === dual || media === dualPoe ? "Chung một ID giữa RJ45 và SFP. Đối chiếu đầu nối đang dùng khi ghép LACP." : undefined,
    };
  }));
  const entry: DeviceCatalogEntry = {
    vendor: "aruba", model, version, build: "", os: "AOS-Switch",
    product: `Aruba ${family} ${product} (${model})`, ports,
    reservedNames: hasStackingModule ? ["DEFAULT_VLAN", "oobm"] : ["DEFAULT_VLAN"],
    sources: [
      { label: "HPE Aruba · SKU và nhánh firmware 16.11.0024", url: source.release24 },
      ...(version === "WC.16.11.0027" ? [{ label: "HPE Aruba · WC.16.11.0027", url: source.release27 }] : []),
      ...(guide === "KB" ? [{ label: "HPE Aruba · KB.16.11.0024", url: source.releaseKB },
        { label: "HPE Aruba · Cách đánh số cổng khi tắt stacking", url: `${docs}/ATMG/${guideContent}/pro-fup-wit-sta-dis.htm` }] : []),
      { label: `HPE Aruba · Phần cứng ${family}`, url: hardware },
      { label: "HPE Aruba · Basic Operation Guide 16.11", url: source.operation },
      { label: `HPE Aruba · Management and Configuration ${family} 16.11`, url: management },
      { label: `HPE Aruba · Access Security ${family} 16.11`, url: security },
      ...(guide === "WC" ? [{ label: "HPE Aruba · Mặc định HTTP và Telnet WC 16.11", url: source.enhancements }] : []),
      ...(guide === "KB" ? [{ label: "HPE Aruba · Mặc định HTTP và Telnet KB 16.11", url: source.enhancementsKB }] : []),
      { label: `HPE Aruba · VLAN ${family} 16.11`, url: vlans },
      { label: `HPE Aruba · LACP ${family} 16.11`, url: lacp },
      { label: "HPE Aruba · Dải ID Trk theo dòng thiết bị", url: guide === "KB" || guide === "WC" ? source.trunkGroups : source.trunks },
      { label: "HPE Aruba · Điều kiện tắt ZTP", url: ztp },
    ],
  };
  return { ...entry, family, management, security, stp, services, hasStackingModule };
}

const devices = [
  ...[{ model: "JL253A", count: 24 }, { model: "JL254A", count: 48 }].flatMap(({ model, count }) =>
    ["WC.16.11.0027", "WC.16.11.0024"].map((version) => deviceEntry("2930F", model, `${count}G 4SFP+`, version,
      [[count, copper, "Downlink"], [4, sfpPlus, "Uplink"]]))),
  deviceEntry("2530", "J9776A", "24G 4SFP", "YA.16.11.0024", [[24, copper, "Downlink"], [4, sfp, "Uplink"]]),
  deviceEntry("2530", "J9779A", "24 PoE+", "YB.16.11.0024", [[24, "100 MbE RJ45 PoE+", "Downlink"], [2, copper, "Uplink"], [2, sfp, "Uplink"]]),
  deviceEntry("2540", "JL354A", "24G 4SFP+", "YC.16.11.0024", [[24, copper, "Downlink"], [4, sfpPlus, "Uplink"]]),
  deviceEntry("2540", "JL355A", "48G 4SFP+", "YC.16.11.0024", [[48, copper, "Downlink"], [4, sfpPlus, "Uplink"]]),
  deviceEntry("2540", "JL356A", "24G PoE+ 4SFP+", "YC.16.11.0024", [[24, copperPoe, "Downlink"], [4, sfpPlus, "Uplink"]]),
  deviceEntry("2540", "JL357A", "48G PoE+ 4SFP+", "YC.16.11.0024", [[48, copperPoe, "Downlink"], [4, sfpPlus, "Uplink"]]),
  deviceEntry("2930M", "JL319A", "24G 1-slot", "WC.16.11.0024", [[20, copper, "Downlink"], [4, dual, "Uplink"]]),
  deviceEntry("2930M", "JL321A", "48G 1-slot", "WC.16.11.0024", [[44, copper, "Downlink"], [4, dual, "Uplink"]]),
  deviceEntry("3810M", "JL071A", "24G 1-slot", "KB.16.11.0024", [[24, copper, "Downlink"]]),
  deviceEntry("3810M", "JL072A", "48G 1-slot", "KB.16.11.0024", [[48, copper, "Downlink"]]),
  deviceEntry("3810M", "JL073A", "24G PoE+ 1-slot", "KB.16.11.0024", [[24, `${copper} PoE+`, "Downlink"]]),
  deviceEntry("3810M", "JL074A", "48G PoE+ 1-slot", "KB.16.11.0024", [[48, `${copper} PoE+`, "Downlink"]]),
  deviceEntry("2930F", "JL258A", "8G PoE+ 2SFP+", "WC.16.11.0027", [[8, copperPoe, "Downlink"], [2, sfpPlus, "Uplink"]]),
  deviceEntry("2930F", "JL255A", "24G PoE+ 4SFP+", "WC.16.11.0027", [[24, copperPoe, "Downlink"], [4, sfpPlus, "Uplink"]]),
  deviceEntry("2930F", "JL256A", "48G PoE+ 4SFP+", "WC.16.11.0027", [[48, copperPoe, "Downlink"], [4, sfpPlus, "Uplink"]]),
  deviceEntry("2930F", "JL261A", "24G PoE+ 4SFP", "WC.16.11.0027", [[24, copperPoe, "Downlink"], [4, sfp, "Uplink"]]),
  deviceEntry("2930F", "JL262A", "48G PoE+ 4SFP", "WC.16.11.0027", [[48, copperPoe, "Downlink"], [4, sfp, "Uplink"]]),
  deviceEntry("2930M", "JL320A", "24G PoE+ 1-slot", "WC.16.11.0027", [[20, copperPoe, "Downlink"], [4, dualPoe, "Uplink"]]),
  deviceEntry("2930M", "JL322A", "48G PoE+ 1-slot", "WC.16.11.0027", [[44, copperPoe, "Downlink"], [4, dualPoe, "Uplink"]]),
];

const timeouts = ["1", "5", "10", "15", "20", "30", "60", "120"];
const nonPrintable = /[^\x20-\x7e]/;
const vlanName = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
type Report = (field: string, message: string, line?: number) => void;

function readAddresses(raw: string, max: number, field: string, report: Report): string[] {
  if (!raw) return [];
  const values = raw.split(/[ ,]+/).filter(Boolean);
  if (nonPrintable.test(raw) || !values.length || values.length > max ||
    values.some((value) => !isUnicastIpv4(value)) || new Set(values).size !== values.length) {
    report(field, `Nhập tối đa ${max} IPv4 unicast khác nhau, cách nhau bằng dấu phẩy hoặc khoảng trắng.`);
    return [];
  }
  return values;
}

function readRows(raw: string, field: string, report: Report) {
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(raw) || /\r(?!\n)/.test(raw)) {
    report(field, "Chỉ dùng ký tự ASCII in được. Nhập mỗi mục trên một dòng.");
    return [];
  }
  return raw.split(/\r?\n/).flatMap((row, index) =>
    row.trim() ? [{ line: index + 1, tokens: field === "ports" ? splitPortRow(row) : row.trim().split(/[ \t]+/) }] : []);
}

export function resolveAossMemberPorts(value: string, eligibleNames: ReadonlyMap<string, string>) {
  const resolved = resolvePortSelection(value, eligibleNames);
  if (typeof resolved !== "string" && resolved.ranges.some((range) =>
    range.some((port) => port.split("/")[0] !== range[0].split("/")[0]))) {
    return "Một dải chỉ thuộc một member. Dùng dấu + để gộp các dải ở nhiều member.";
  }
  return resolved;
}

type MemberPorts = { ports: readonly Port[]; madVlan?: string };

function renderInterfaces(values: Record<string, string>, device: ReturnType<typeof deviceEntry>, report: Report,
  stack?: MemberPorts) {
  const ports = stack?.ports ?? device.ports;
  const portMap = new Map(ports.map((port) => [port.name, port]));
  const eligibleNames = portNameMap(ports);
  const { trunkLimit } = families[device.family];
  const claimed = new Set<string>();
  const vlans = new Map([["1", "Mặc định"]]);
  const reservesMad = stack?.madVlan !== undefined;
  const names = new Set(reservesMad ? ["default_vlan", "vsf_mad"] : ["default_vlan"]);
  const subnets: NonNullable<ReturnType<typeof parseCidr>>[] = [];
  const groups = new Set<string>();
  const commands: string[] = [];
  const untagged: string[] = [];
  const tagged: string[] = [];
  const assignVlans = (targets: string[], tokens: string[], field: string, line: number): boolean => {
    const [mode, native, list] = tokens;
    const taggedIds = list?.split(",") ?? [];
    if (!vlans.has(native) ||
      (mode === "access" ? tokens.length !== 2 :
        mode !== "trunk" || tokens.length !== 3 || taggedIds.includes(native) ||
        new Set(taggedIds).size !== taggedIds.length || taggedIds.some((id) => !vlans.has(id)))) {
      report(field, `Dòng ${line}: dùng VLAN đã khai báo hoặc VLAN 1. Trunk cần một VLAN untagged và danh sách VLAN tagged riêng.`, line);
      return false;
    }
    for (const target of targets) {
      untagged.push(`vlan ${native} untagged ${target}`);
      tagged.push(...taggedIds.map((id) => `vlan ${id} tagged ${target}`));
    }
    return true;
  };

  const vlanRows = readRows(values.vlans ?? "", "vlans", report);
  const portRows = readRows(values.ports ?? "", "ports", report);
  const lagRows = readRows(values.lags ?? "", "lags", report);
  const maxVlans = reservesMad ? 254 : 255;
  if (vlanRows.length > maxVlans) report("vlans", `Có thể khai báo tối đa ${maxVlans} VLAN dữ liệu với giới hạn xuất xưởng.`);
  if (!stack && (portRows.length || lagRows.length || vlanRows.length) && values.factoryReviewed !== "yes") {
    report("factoryReviewed", "Xác nhận switch mới chạy độc lập và đã đối chiếu cổng trước khi xuất Interfaces.");
  }

  for (const { tokens, line } of vlanRows) {
    const [id, name, cidr] = tokens;
    if (stack?.madVlan && id === stack.madVlan) {
      report("vlans", `Dòng ${line}: VLAN ${id} dành riêng cho MAD của cặp VSF.`, line);
      continue;
    }
    const address = cidr ? parseCidr(cidr) : undefined;
    if ((tokens.length !== 2 && tokens.length !== 3) || !integerInRange(id, 2, 4094) ||
      !vlanName.test(name) || vlans.has(id) || names.has(name.toLowerCase()) || (cidr && !address)) {
      report("vlans", `Dòng ${line}: nhập ID 2–4094, tên duy nhất tối đa 32 ký tự ASCII và IPv4/CIDR hợp lệ nếu cần.`, line);
      continue;
    }
    if (address && subnets.some((other) => address.first <= other.last && other.first <= address.last)) {
      report("vlans", `Dòng ${line}: subnet VLAN trùng hoặc chồng lấn.`, line);
      continue;
    }
    vlans.set(id, name);
    names.add(name.toLowerCase());
    commands.push(`vlan ${id}`, ` name "${name}"`);
    if (address) {
      subnets.push(address);
      commands.push(` ip address ${address.address} ${address.mask}`);
    }
    commands.push(" exit");
  }

  for (const { tokens: [selection, ...mode], line } of portRows) {
    const selected = (stack ? resolveAossMemberPorts : resolvePortSelection)(selection, eligibleNames);
    if (typeof selected === "string") {
      report("ports", `Dòng ${line}: ${selected}`, line);
      continue;
    }
    const duplicate = selected.names.find((name) => claimed.has(name));
    if (duplicate) {
      report("ports", `Dòng ${line}: cổng ${duplicate} đã được gán ở dòng khác.`, line);
      continue;
    }
    const targets = selected.ranges.map((range) => range.length === 1 ? range[0] : `${range[0]}-${range.at(-1)}`);
    if (!assignVlans(targets, mode, "ports", line)) continue;
    selected.names.forEach((name) => claimed.add(name));
  }
  for (const { tokens: [id, list, ...mode], line } of lagRows) {
    if (!integerInRange(id, 1, trunkLimit) || groups.has(id) || !list) {
      report("lags", `Dòng ${line}: nhập ID Trk từ 1–${trunkLimit} chưa dùng và danh sách member.`, line);
      continue;
    }
    const members = list.split(",");
    const memberPorts = members.map((name) => portMap.get(name));
    if (members.length < 2 || members.length > 8 || new Set(members).size !== members.length ||
      members.some((name) => claimed.has(name)) || memberPorts.some((port) => !port?.lacp) ||
      new Set(memberPorts.map((port) => port?.media)).size !== 1) {
      report("lags", `Dòng ${line}: cần 2–8 member cùng loại, đúng SKU, chưa gán vào cổng riêng hoặc LAG khác.`, line);
      continue;
    }
    const name = `Trk${id}`;
    if (!assignVlans([name], mode, "lags", line)) continue;
    groups.add(id);
    members.forEach((member) => claimed.add(member));
    commands.push(`trunk ${members.join(",")} ${name} lacp`);
  }
  return {
    commands: [...commands, ...untagged, ...tagged],
    switching: {
      vlans: [...vlans].map(([id, name]) => ({ id, name })),
      usedPorts: claimed,
      lag: { groups, minId: 1, maxId: trunkLimit, maxMembers: 8 },
    },
  };
}

const cli = (lines: string[]) => ["configure terminal", ...lines, "end", ""].join("\n");

function generate(input: ProjectInput, stack?: MemberPorts): PlatformOutput {
  const issues: Issue[] = [];
  const blocks: PlatformOutput["blocks"] = [];
  const controls: BaselineItem[] = [];
  const report = (section: "baseline" | "interfaces"): Report => (field, message, line) =>
    issues.push({ path: `platform.${field}`, message, section, severity: "error", ...(line === undefined ? {} : { line }) });
  const baselineReport = report("baseline");
  const device = devices.find((entry) =>
    entry.vendor === input.device.vendor && entry.model === input.device.model &&
    entry.version === input.device.version && entry.build === input.device.build);
  if (!device || !validHostname(input.device.hostname)) {
    issues.push({ path: device ? "device.hostname" : "device.version", section: "device", severity: "error",
      message: device ? "Hostname không hợp lệ." : "Tổ hợp model và AOS-Switch chưa được xác minh." });
    return { issues, blocks, controls, preflight: [], checks: [] };
  }
  const { family, management, security, stp: stpSource, services, hasStackingModule } = device;

  const values = input.platform ?? {};
  const timeout = values.timeout || "5";
  const dns = readAddresses(values.dns ?? "", 2, "dns", baselineReport);
  const ntp = readAddresses(values.ntp ?? "", 2, "ntp", baselineReport);
  const syslog = readAddresses(values.syslog ?? "", 1, "syslog", baselineReport);
  const stp = values.stp === "enable";
  const downloads = values.dhcpDownloads === "disable";
  if (!timeouts.includes(timeout)) baselineReport("timeout", "Chọn một mốc timeout có trong danh sách.");
  if (values.stp && !stp) baselineReport("stp", "Chọn tùy chọn STP đã được xác minh.");
  if (values.dhcpDownloads && !downloads) baselineReport("dhcpDownloads", "Chọn tùy chọn DHCP đã được xác minh.");
  if (syslog.length && values.syslogTransport !== "udp" && values.syslogTransport !== "tcp") {
    baselineReport("syslogTransport", "Chọn giao thức và cổng mặc định phù hợp với collector đã duyệt.");
  } else if (values.syslogTransport && !values.syslog) {
    baselineReport("syslog", "Nhập địa chỉ collector.");
  }

  const lines = [`hostname "${input.device.hostname}"`, "no telnet-server", "no web-management"];
  if (timeouts.includes(timeout)) lines.push(`console inactivity-timer ${timeout}`);
  if (downloads) lines.push("no dhcp config-file-update", "no dhcp image-file-update");
  if (stp) lines.push("spanning-tree");
  lines.push(...dns.map((address, index) => `ip dns server-address priority ${index + 1} ${address}`));
  if (ntp.length) lines.push("timesync ntp", "ntp unicast", ...ntp.map((address) => `ntp server ${address} iburst`), "ntp enable");
  if (syslog.length && (values.syslogTransport === "udp" || values.syslogTransport === "tcp")) {
    lines.push(`logging ${syslog[0]} ${values.syslogTransport}`);
  }
  const ready = !issues.length;
  if (ready) blocks.push({ title: "AOS-Switch · Baseline quản trị", cli: cli(lines) });

  function control(id: string, code: string, label: string, value: string, criterion: string, evidence: string,
    url: string, status: BaselineItem["status"], group = "Quản trị") {
    controls.push({ id, code, label, value, source: "Baseline đề xuất", criterion, evidence, url, group, status });
  }
  const emitted = ready ? "emit" : "missing";
  control("aoss-hostname", "AOSS-01", "Hostname", input.device.hostname,
    "Đặt tên theo hồ sơ thiết bị.", "Đối chiếu show system-information.", source.operation, emitted);
  control("aoss-access", "AOSS-02", "Giao thức quản trị", "Tắt Telnet và HTTP không mã hóa",
    "Xác nhận đường console. SSH và HTTPS phải được cấu hình, thử riêng theo thiết kế.",
    "Đối chiếu show running-config và kiểm tra từ mạng quản trị.", security, emitted);
  control("aoss-timeout", "AOSS-03", "Timeout console", `${timeout} phút`,
    "Thiết lập tài khoản manager theo quy trình triển khai và dùng timeout đã duyệt cho console.",
    "Kiểm tra phiên console không hoạt động. Rà soát riêng timeout SSH.", security, emitted);
  control("aoss-downloads", "AOSS-04", "Tải tệp qua DHCP", downloads ? "Tắt tải cấu hình và image" : "Theo quy trình provisioning",
    "Xác nhận quy trình provisioning trước khi đổi tùy chọn DHCP.",
    "Đối chiếu no dhcp config-file-update và no dhcp image-file-update khi có yêu cầu tắt.", source.dhcp, downloads ? emitted : "manual");
  control("aoss-stp", "AOSS-05", "Spanning Tree", stp ? "Bật chế độ đã cấu hình" : "Theo thiết kế Layer 2",
    "Xác nhận phiên bản STP và root bridge dự kiến trước khi đấu uplink.",
    "Đối chiếu show spanning-tree.", stpSource, stp ? emitted : "manual", "Layer 2");
  control("aoss-ntp", "AOSS-06", "NTP", ntp.join(", ") || "Chưa khai báo",
    "Dùng NTP đã duyệt và kiểm tra đường đến máy chủ.", "Kiểm tra show ntp status và show ntp associations.",
    management, ntp.length ? emitted : "missing", "Vận hành");
  control("aoss-dns", "AOSS-07", "DNS", dns.join(", ") || "Chưa khai báo",
    "Dùng DNS đã duyệt và đối chiếu priority trước khi áp dụng.", "Kiểm tra show ip và phân giải tên nội bộ.",
    services.dns, dns.length ? emitted : "missing", "Vận hành");
  control("aoss-syslog", "AOSS-08", "Syslog", syslog.join(", ") || "Chưa khai báo",
    "Kiểm tra transport và listener tại collector. Dùng quy trình riêng nếu cần TLS.",
    "Kiểm tra show logging và xác nhận collector nhận sự kiện.", services.syslog, syslog.length ? emitted : "missing", "Vận hành");

  const { commands: network, switching } = renderInterfaces(values, device, report("interfaces"), stack);
  const waiting = issues.some(({ path }) => path === "platform.factoryReviewed");
  const networkDesigned = network.length > 0 && !issues.some(({ section, path }) =>
    section === "interfaces" && path !== "platform.factoryReviewed");
  const networkBlock = networkDesigned
    ? { title: "AOS-Switch · VLAN, IPv4 và Trk LACP", file: "02-interfaces.cli" as const, cli: cli(network) }
    : undefined;
  if (networkBlock && !waiting) {
    blocks.push(networkBlock);
  }
  return {
    issues, blocks, controls, switching,
    ...(networkBlock && waiting ? { previewBlocks: [networkBlock] } : {}),
    preflight: ["show version", "show system-information", "show interfaces brief", "show vlan", "show trunks", "show lacp", "show spanning-tree", "show ip",
      ...(hasStackingModule ? ["show stacking", "show modules", "show oobm"] : []),
      ...(family === "2930F" ? ["show vsf"] : []),
    ],
    checks: [
      stack ? "Dùng console của Commander đã xác minh. Đối chiếu tên cổng member/port và kiểm tra cụm chưa nhận cấu hình từ Aruba Central."
        : "Dùng console và xác nhận thiết bị mới chạy độc lập, tên cổng là số, model và firmware đúng. Kiểm tra switch chưa nhận cấu hình từ Aruba Central.",
      ...(family === "2930F" && !stack ? ["Kiểm tra VSF đã tắt bằng show vsf."] : []),
      ...(hasStackingModule ? [stack
        ? "Dùng các cổng tích hợp theo member/port. Kiểm tra module uplink và OOBM theo thiết kế riêng."
        : "Kiểm tra stacking đã tắt. Dùng cổng tích hợp đánh số. Xử lý module uplink và OOBM theo thiết kế riêng."] : []),
      ...(family === "2930M" ? ["Cổng dual-personality dùng chung ID giữa RJ45 và SFP. Khi ghép LACP, dùng cùng loại đầu nối và tốc độ thực tế ở mọi member."] : []),
      "Việc vào configure terminal dừng ZTP đang chờ trên cấu hình xuất xưởng. Dùng quy trình provisioning riêng nếu vẫn cần ZTP.",
      "Đối chiếu VLAN 1, DHCP/BOOTP và đường quản trị hiện có. Xác nhận các port/Trk chưa được dùng trong VLAN hoặc LAG khác. Sao lưu trước khi đổi membership.",
      "Giải quyết các phụ thuộc 802.1X hoặc port security trước khi gom cổng. Giữ cáp uplink rời trong lúc nạp. Đối chiếu cùng tốc độ, LACP và cấu hình tagged/untagged ở đầu đối diện.",
      "Kiểm tra show vlan, show trunks, show lacp, show spanning-tree và show ip sau khi nhập. Đối chiếu chính sách AAA, SNMPv3, SSH, HTTPS và chứng thư theo thiết kế.",
      "Dùng quy trình riêng để cấu hình route, default gateway hoặc thay đổi IP VLAN 1. Sau khi xác nhận truy cập và chức năng, tự lưu cấu hình theo quy trình vận hành.",
    ],
  };
}

export function renderAossVsf(input: ProjectInput, ports: readonly Port[], madVlan: string) {
  return generate(input, { ports, madVlan });
}

export function renderAossStack(input: ProjectInput, ports: readonly Port[]) {
  return generate(input, { ports });
}

const fields: PlatformField[] = [
  { key: "timeout", label: "Timeout console (AOS-Switch)", hint: "Mặc định 5 phút.", options: timeouts.map((value) => ({ value, label: `${value} phút` })) },
  { key: "dhcpDownloads", label: "Tải tệp cấu hình/image qua DHCP", options: [{ value: "disable", label: "Tắt tải tệp qua DHCP" }],
    hint: "Dùng sau khi xác nhận không cần tải cấu hình hoặc firmware tự động." },
  { key: "stp", label: "Spanning Tree (AOS-Switch)", options: [{ value: "enable", label: "Bật chế độ STP đã cấu hình" }],
    hint: "Đối chiếu phiên bản STP và root bridge trước khi kết nối." },
  { key: "dns", label: "DNS IPv4 (AOS-Switch)", hint: "Tối đa hai địa chỉ, cách nhau bằng khoảng trắng." },
  { key: "ntp", label: "NTP IPv4 (AOS-Switch)", hint: "Tối đa hai địa chỉ, cách nhau bằng khoảng trắng." },
  { key: "syslog", label: "Syslog IPv4 (AOS-Switch)", hint: "Một địa chỉ collector đã được phê duyệt." },
  { key: "syslogTransport", label: "Giao thức syslog (AOS-Switch)", options: [
    { value: "udp", label: "UDP 514" }, { value: "tcp", label: "TCP 1470" },
  ], hint: "Chỉ dùng khi thiết kế cho phép log không mã hóa trên mạng quản trị." },
  { key: "vlans", label: "VLAN và IPv4 (AOS-Switch)", section: "interfaces", multiline: true,
    hint: "Mỗi dòng: ID TÊN [IPv4/CIDR]. Ví dụ: 20 USERS 192.0.2.1/24." },
  { key: "ports", label: "Cổng access hoặc trunk (AOS-Switch)", section: "interfaces", multiline: true,
      hint: "Trunk cần VLAN untagged trước danh sách VLAN tagged." },
  { key: "lags", label: "LACP tĩnh (AOS-Switch)", section: "interfaces", multiline: true,
    hint: "Mỗi dòng: ID MEMBER,MEMBER access VLAN hoặc ID MEMBER,MEMBER trunk UNTAGGED TAGGED. Ví dụ: 10 1,2 trunk 20 30,40." },
  { key: "factoryReviewed", label: "Xác nhận cổng xuất xưởng", section: "interfaces",
    options: [{ value: "yes", label: "Đã kiểm tra switch mới chạy độc lập và membership cổng" }] },
];

export const aosswitch: PlatformAdapter = {
  devices,
  fields,
  fieldsForDevice: (device) => {
    const profile = devices.find(({ model }) => model === device.model);
    if (!profile) return fields;
    return fields.map((field) => field.key === "lags" ? {
      ...field, hint: `ID Trk 1–${families[profile.family].trunkLimit}. ${field.hint}`,
    } : field);
  },
  generate: (input) => generate(input),
};
