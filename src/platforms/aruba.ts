import { baselineControlStatus } from "../platform.ts";
import { cx6300fModels, cx6300mModels } from "../aruba6300Catalog.ts";
import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformField, PlatformOutput } from "../platform.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "../portRange.ts";
import { integerInRange, isFqdn, isUnicastIpv4, parseCidr, validHostname } from "../validator.ts";
import { vsfDevice, vsfMadVlan, vsfPortsResolver, vsfTargetMessage } from "../vsfCatalog.ts";

const hpe = "https://arubanetworking.hpe.com/techdocs";
const cxDocs = `${hpe}/AOS-CX`;
const existingVersion = "10.13.1000";
const lsrVersion = "10.16.1060";
const entrySeries = {
  mgmt: false, memberLimit: 8, lagLimit: 8, vlanLimit: 512, sviLimit: 16,
  hardware: `${hpe}/hardware/switches/6100/IGSG/igsg_6000-6100.pdf`, release: "6100",
  guides: "4100i-6000-6100", security: "4100i-6000-6100", bridging: "4100i-5420-6000-6100-6200",
} as const;
const cx6200Series = {
  mgmt: true, uplink: "SFP+", memberLimit: 16, lagLimit: 48, vlanLimit: 2048, sviLimit: 128,
  hardware: "https://www.hpe.com/int/en/collaterals/collateral.a00059762enw.html", release: "6200",
  guides: "5420-6200", security: "5420-6200-6300-6400", bridging: "4100i-5420-6000-6100-6200",
} as const;
const cx6300Series = {
  mgmt: true, uplink: "SFP56", memberLimit: 16, lagLimit: 256, vlanLimit: 4094, sviLimit: 1024,
  hardware: "https://www.hpe.com/int/en/collaterals/collateral.a00073540enw.html", release: "6300-6400",
  guides: "6300-6400", security: "5420-6200-6300-6400", bridging: "6300-6400",
} as const;
const series = {
  "6000": { ...entrySeries, uplink: "SFP" },
  "6100": { ...entrySeries, uplink: "SFP+" },
  "6200F": cx6200Series,
  "6200M": cx6200Series,
  "6300F": cx6300Series,
  "6300M": cx6300Series,
  "8100": {
    mgmt: true, uplink: "QSFP28", memberLimit: 8, lagLimit: 52, vlanLimit: 1024, sviLimit: 1024,
    hardware: `${hpe}/hardware/switches/8100/IGSG/CX8100-IGSG.pdf`, release: "8100",
    guides: "8100-83xx-9300-10000", security: "8100-8360", bridging: "83xx-9300-10000",
  },
  "8325": {
    mgmt: true, uplink: "QSFP28", memberLimit: 16, lagLimit: 54, vlanLimit: 4040, sviLimit: 4040,
    hardware: `${hpe}/hardware/switches/8325/IGSG/Aruba_8325_IGSG_en_us.pdf`, release: "8325",
    guides: "8100-83xx-9300-10000", security: "832x-8400-93xx-100xx", bridging: "83xx-9300-10000",
  },
  "8360": {
    mgmt: true, uplink: "QSFP28", memberLimit: 16, lagLimit: 54, vlanLimit: 4094, sviLimit: 4094,
    hardware: `${hpe}/hardware/switches/8360/IGSG/Aruba_8360_IGSG.pdf`, release: "8360",
    guides: "8100-83xx-9300-10000", security: "8100-8360", bridging: "83xx-9300-10000",
  },
} as const;

type CxSeries = keyof typeof series;
type CxDataCenterSeries = "8100" | "8325" | "8360";
type CxAccessSeries = Exclude<CxSeries, CxDataCenterSeries>;

function isDataCenter(family: CxSeries): family is CxDataCenterSeries {
  return family === "8100" || family === "8325" || family === "8360";
}

function isCx6200(family: CxSeries) {
  return family === "6200F" || family === "6200M";
}

function isCx6300(family: CxSeries) {
  return family === "6300F" || family === "6300M";
}

function maxVlanId(family: CxSeries) {
  return family === "8100" || family === "8325" ? 4040 : 4094;
}

function guideSources(family: CxSeries, version: string) {
  const older = version === existingVersion;
  const train = older ? "10.13" : "10.16";
  const docs = `${cxDocs}/${train}`;
  const profile = series[family];
  const prefix = older ? "6200" : profile.guides;
  return {
    fundamentals: { label: `Fundamentals Guide · AOS-CX ${train}`, url: `${docs}/PDF/fundamentals_${prefix}.pdf` },
    security: { label: `Security Guide · AOS-CX ${train}`, url: family === "8325"
      ? `${docs}/HTML/security_${profile.security}/index.htm`
      : `${docs}/PDF/security_${older ? "6200-6300-6400" : profile.security}.pdf` },
    hardening: { label: `Hardening Guide · AOS-CX ${train}`, url: `${docs}/PDF/hardening.pdf` },
    bridging: { label: `Layer-2 Bridging Guide · AOS-CX ${train}`, url: `${docs}/PDF/l2_bridging_${older ? "4100i-6000-6100-6200" : profile.bridging}.pdf` },
    lacp: { label: `Link Aggregation Guide · AOS-CX ${train}`, url: `${docs}/PDF/link_aggregation.pdf` },
    ...(family === "6000" ? {} : { stacking: isDataCenter(family)
      ? { label: `Virtual Switching Extension Guide · AOS-CX ${train}`, url: `${docs}/PDF/vsx.pdf` }
      : { label: `Virtual Switching Framework Guide · AOS-CX ${train}`, url: `${docs}/PDF/vsf.pdf` } }),
    diagnostics: { label: `Diagnostics and Supportability Guide · AOS-CX ${train}`, url: `${docs}/PDF/diagnostics_${prefix}.pdf` },
  };
}

const cx6200Versions = [existingVersion, lsrVersion];
const modelProfiles: { family: CxAccessSeries; model: string; copper: number; versions: string[]; poe?: number | true }[] = [
  { family: "6200F", model: "JL724A", copper: 24, versions: cx6200Versions },
  { family: "6200F", model: "JL726A", copper: 48, versions: cx6200Versions },
  ...([["JL725", 24, 370], ["JL727", 48, 370], ["JL728", 48, 740]] as const).flatMap(([sku, copper, poe]) =>
    ["A", "B"].map((revision) => ({ family: "6200F" as const, model: `${sku}${revision}`, copper, versions: cx6200Versions, poe }))),
  { family: "6200M", model: "R8Q68A", copper: 24, versions: cx6200Versions, poe: true },
  { family: "6200M", model: "R8Q70A", copper: 48, versions: cx6200Versions, poe: true },
  { family: "6100", model: "JL678A", copper: 24, versions: [lsrVersion] },
  { family: "6100", model: "JL676A", copper: 48, versions: [lsrVersion] },
  { family: "6100", model: "JL675A", copper: 48, versions: [lsrVersion], poe: 370 },
  { family: "6100", model: "JL677A", copper: 24, versions: [lsrVersion], poe: 370 },
  { family: "6100", model: "JL679A", copper: 12, versions: [lsrVersion], poe: 139 },
  { family: "6100", model: "R9Y04A", copper: 48, versions: [lsrVersion], poe: 740 },
  ...([["R8N85", 48, 370], ["R8N86", 48], ["R8N87", 24, 370],
    ["R8N88", 24], ["R8N89", 12, 139], ["R9Y03", 48, 740]] as const).flatMap(([sku, copper, poe]) =>
    ["A", "B"].map((revision) => ({ family: "6000" as const, model: `${sku}${revision}`, copper, versions: [lsrVersion], poe }))),
  ...cx6300fModels.map(({ model, downlinks, poe }) => ({ family: "6300F" as const, model, copper: downlinks, versions: [lsrVersion], poe })),
];

const devices = modelProfiles.flatMap(({ model, family, copper, versions, poe }) => {
  const uplinks = copper === 12 ? `2G/2${series[family].uplink}` : `4${series[family].uplink}`;
  const poeLabel = poe === true ? " Class 4 PoE" : poe ? ` PoE ${poe}W` : "";
  const layout = `${family} ${copper}G ${uplinks}${poeLabel}`;
  return versions.map((version) => catalogEntry(family, model, layout, version, accessPorts(family, copper, Boolean(poe))));
});

for (const entry of cx6300mModels) {
  const { model, downlinks, layout, media } = entry;
  devices.push(catalogEntry("6300M", model, `6300M ${layout}`, lsrVersion, accessPorts("6300M", downlinks, "poe" in entry, media)));
}

for (const [model, shape] of [["JL624A", "48Y8C"], ["JL625A", "48Y8C"], ["JL626A", "32C"], ["JL627A", "32C"]] as const) {
  const chassis = shape === "48Y8C" ? "JL635A" : "JL636A";
  devices.push(catalogEntry("8325", model, `8325-${shape}`, lsrVersion, nativeFiberPorts(shape), [chassis]));
}

for (const [model, shape, copper, sfp, chassis] of [
  ["R9W94A", "24XF4C", 0, 24, ["R9W86A", "R9W87A"]],
  ["R9W95A", "24XT4XF4C", 24, 4, ["R9W88A", "R9W89A"]],
  ["R9W96A", "48XF4C", 0, 48, ["R9W90A", "R9W91A"]],
  ["R9W97A", "40XT8XF4C", 40, 8, ["R9W92A", "R9W93A"]],
] as const) {
  devices.push(catalogEntry("8100", model, `8100-${shape}`, lsrVersion, cx8100Ports(copper, sfp), chassis));
}

for (const [model, sfp, qsfp, chassis] of [
  ["JL700C", 32, 4, "JL717C"], ["JL701C", 32, 4, "JL717C"],
  ["JL702C", 16, 2, "JL718C"], ["JL703C", 16, 2, "JL718C"],
] as const) {
  devices.push(catalogEntry("8360", model, `8360-${sfp}Y${qsfp}C v2`, lsrVersion, cx8360Ports(sfp, qsfp), [chassis]));
}

function catalogEntry(family: CxSeries, model: string, layout: string, version: string, dataPorts: Port[], chassis?: readonly string[]) {
  const profile = series[family];
  const guides = guideSources(family, version);
  const releaseRoot = `${cxDocs}/Consolidated_RNs/${profile.release}%20Release%20Notes`;
  const release = `${releaseRoot}/aos-cx-10-16-xx`;
  const releaseSources = version === existingVersion
    ? [{ label: `Release Notes ${version} · CX 6200`, url: `${cxDocs}/10.13/RN/rn_6200_10-13-1000.pdf` }]
    : isCx6200(family) ? [
      { label: `Release Notes ${version} · CX 6200`, url: `${release}/10-16-1060.html` },
      { label: "CX 6200 · Các lỗi đã sửa trong 10.16.1060", url: `${releaseRoot}/GUID-AE43CC2E-0814-4A63-829E-A6B95313BEDD.html` },
      { label: "CX 6200 · SKU áp dụng cho AOS-CX 10.16", url: `${cxDocs}/10.16/HTML/fundamentals_5420-6200/Content/GPL_Abt/app-pro-all-con1.htm` },
    ]
    : [
      { label: `Release Notes ${version} · CX ${family}`, url: `${release}/10-16-1060.html` },
      { label: `Products Supported · CX ${family}`, url: `${release}/products-supported${isCx6300(family) ? "" : "-2"}.html` },
    ];
  const ports = [...dataPorts];
  if (profile.mgmt) ports.push({
    name: "mgmt", label: "MGMT", role: "Quản trị ngoài băng", media: "RJ45",
    physical: false, vlan: false, lacp: false,
    verification: "Interface mgmt · VRF mgmt",
    note: "Review và cấu hình địa chỉ quản trị riêng qua console.",
  });
  const nativeSources = isDataCenter(family) ? [
    { label: `CX ${family} · Lịch sử phát hành 10.16`, url: `${release}/version-history.html` },
    { label: `CX ${family} · ID chassis và cổng quang`, url: `${hpe}/Switches/xcvrs/xcvr_guide/Content/${family === "8325"
      ? "GUID-88ECA183-963F-4B2E-AD19-EDC265458947" : "GUID-5FACDB3C-5D26-42C0-B734-2755E0DB61B2"}.html` },
    { label: `CX ${family} · Dung lượng bảng`, url: `${cxDocs}/Consolidated_RNs/${family}%20Release%20Notes/aos-cx-10-15-xx/${family}-switch-series-capacities-for-aos-cx-10-15-1005.html` },
  ] : [];
  if (family === "8325" || family === "8360") nativeSources.push({
    label: `CX ${family} · Interface group mặc định`,
    url: `${cxDocs}/10.16/HTML/fundamentals_8100-83xx-93xx-100xx/Content/Chp_IfaceCfg/Iface_cmds/sys-int-grp.htm`,
  });
  if (family === "8360") nativeSources.push({
    label: "CX 8360 · Điều kiện sử dụng 50G trên v2",
    url: `${hpe}/Switches/xcvrs/xcvr_guide/Content/GUID-D6281BF1-D9E4-4CAF-93CC-52D3A2295047.html`,
  });
  const entrySources = family === "6000" || family === "6100" ? [
    { label: `CX ${family} · Lịch sử phát hành 10.16`, url: `${release}/version-history.html` },
    { label: `CX ${family} · Giới hạn VLAN và SVI`, url: `${cxDocs}/10.16/HTML/acls_4100i-6000-6100/Content/Chp_ACLs/ACLs_cmds/sho-cap.htm` },
    family === "6000"
      ? { label: "CX 6000 · Sơ đồ cổng và SKU A/B", url: "https://h50146.www5.hpe.com/directplus_ent/library/pdfs_networking/systemconfig-cx-6000.pdf" }
      : { label: "CX 6100 · Cổng VSF auto-stacking", url: `${cxDocs}/10.16/HTML/vsf/Content/Chp_Pro_Fea_Det/aut-sta-res-int.htm` },
  ] : [];
  const cx6200Sources = isCx6200(family) ? [
    { label: "CX 6200F/M · Hướng dẫn lắp đặt và sơ đồ cổng", url: `${hpe}/hardware/switches/6200/IGSG/Aruba_6200_IGSG.pdf` },
    { label: "CX 6200 · Cổng VSF auto-stacking", url: `${cxDocs}/${version.slice(0, 5)}/HTML/vsf/Content/Chp_Pro_Fea_Det/aut-sta-res-int.htm` },
    ...(dataPorts.some(({ role }) => role === "Data PoE") ? [{
      label: "CX 6200 · Kiểm tra công suất PoE",
      url: `${cxDocs}/${version.slice(0, 5)}/PDF/monitoring_${version === existingVersion ? "6200" : "5420-6200"}.pdf`,
    }] : []),
  ] : [];
  const cx6300Sources = isCx6300(family) ? [
    { label: "CX 6300 · SKU áp dụng cho AOS-CX 10.16", url: `${cxDocs}/10.16/HTML/fundamentals_6300-6400/Content/GPL_Abt/app-pro-all-con1.htm` },
    { label: "CX 6300 · Lịch sử phát hành 10.16", url: `${release}/version-history.html` },
    { label: "CX 6300 · Tương thích cáp SFP56 50G", url: `${hpe}/Switches/xcvrs/xcvr_guide/Content/GUID-E049C532-4F45-4051-A3A3-9654FF00B184.html` },
    ...(dataPorts.some(({ role }) => role === "Data PoE") ? [
      { label: "CX 6300 · Ngân sách PoE theo SKU", url: `${hpe}/hardware/accessories/Power_Over_Ethernet_Guide-AOS-CX.pdf` },
      { label: "CX 6300 · Kiểm tra công suất PoE", url: `${cxDocs}/10.16/PDF/monitoring_6300-6400.pdf` },
    ] : []),
  ] : [];
  const device: DeviceCatalogEntry = {
    vendor: "aruba", os: "AOS-CX", model, version, build: "",
    product: `Aruba CX ${layout} (${model})`,
    ports, reservedNames: profile.mgmt ? ["mgmt"] : [],
    sources: [...releaseSources, { label: `Thông số phần cứng · CX ${family}`, url: profile.hardware }, ...Object.values(guides),
      ...nativeSources, ...entrySources, ...cx6200Sources, ...cx6300Sources],
  };
  return { ...device, family, guides, chassis };
}

function accessPorts(family: CxAccessSeries, downlinks: number, poe: boolean, dataMedia = "1 GbE RJ45"): Port[] {
  const dataMediaEnd = downlinks === 12 ? 14 : downlinks;
  const uplinkMedia = family === "6000" ? "1 GbE SFP" : isCx6300(family) ? "1/10/25/50 GbE SFP56" : "1/10 GbE SFP/SFP+";
  return Array.from({ length: downlinks + 4 }, (_, index): Port => {
    const number = index + 1;
    const autoStack = family !== "6000" && (number === downlinks + 1 || number === downlinks + 2);
    return {
      name: `1/1/${number}`,
      label: String(number),
      role: number > downlinks ? "Uplink" : poe ? "Data PoE" : "Data",
      media: number <= dataMediaEnd ? dataMedia : uplinkMedia,
      physical: true,
      vlan: true,
      lacp: true,
      verification: "Tên CLI áp dụng khi switch chạy độc lập",
      note: autoStack ? "Cổng dành cho VSF auto-stacking khi dùng tính năng này. Đối chiếu trạng thái trước khi dùng làm data/uplink." : undefined,
    };
  });
}

function nativeFiberPorts(shape: "48Y8C" | "32C"): Port[] {
  return Array.from({ length: shape === "48Y8C" ? 56 : 32 }, (_, index) => {
    const number = index + 1;
    const sfp = shape === "48Y8C" && number <= 48;
    return {
      name: `1/1/${number}`, label: String(number), role: sfp ? "Data" : "Uplink",
      media: sfp ? "1/10/25 GbE SFP/SFP+/SFP28" : "40/100 GbE QSFP+/QSFP28",
      physical: true, vlan: true, lacp: true,
      verification: sfp ? `Group ${Math.floor(index / 12) + 1} theo profile-1 · mặc định 25G` : "Cổng native chưa split",
    };
  });
}

function cx8100Ports(copper: number, sfp: number): Port[] {
  return Array.from({ length: copper + sfp + 4 }, (_, index) => {
    const number = index + 1;
    const qsfp = number > copper + sfp;
    return {
      name: `1/1/${number}`, label: String(number), role: qsfp ? "Uplink" : "Data",
      media: qsfp ? "40/100 GbE QSFP+/QSFP28" : number <= copper ? "100M/1/2.5/5/10 GbE RJ45" : "1/10 GbE SFP/SFP+",
      physical: true, vlan: true, lacp: true,
      verification: "Cổng native theo SKU",
    };
  });
}

function cx8360Ports(sfp: number, qsfp: number): Port[] {
  return Array.from({ length: sfp + qsfp }, (_, index) => {
    const number = index + 1;
    const uplink = number > sfp;
    const restricted = sfp === 32 && number <= 4;
    const group = Math.floor(index / 4) + 1;
    return {
      name: `1/1/${number}`, label: String(number), role: uplink ? "Uplink" : "Data",
      media: uplink ? "40/100 GbE QSFP+/QSFP28" : "SFP/SFP+/SFP28",
      physical: true, vlan: true, lacp: true,
      verification: uplink ? "Cổng native chưa split"
        : restricted ? "Group 1 · 10/25G, mặc định 25G"
        : `Group ${group} · 25G trở xuống mặc định`,
    };
  });
}

const fields: PlatformField[] = [
  { key: "idle", label: "Thời gian chờ phiên CLI (phút)", hint: "Mặc định 5 phút. Có thể chọn từ 1 đến 4320 phút." },
  { key: "serviceVrf", label: "VRF cho DNS, NTP và syslog", hint: "Mặc định mgmt. Xác nhận có đường đến máy chủ trong VRF đã chọn.", options: [
    { value: "mgmt", label: "mgmt · quản trị ngoài băng" }, { value: "default", label: "default · trong băng" },
  ] },
  { key: "dns", label: "Máy chủ DNS (tùy chọn)", hint: "Tối đa 6 địa chỉ IPv4 nội bộ, cách nhau bằng dấu phẩy hoặc khoảng trắng." },
  { key: "ntp", label: "Máy chủ NTP (tùy chọn)", hint: "Tối đa 4 địa chỉ IPv4 hoặc FQDN, cách nhau bằng dấu phẩy hoặc khoảng trắng. Để trống nếu dùng cấu hình hiện tại." },
  { key: "syslog", label: "Máy chủ syslog (tùy chọn)", hint: "Nhập IPv4 đã được phê duyệt." },
  { key: "syslogTransport", label: "Giao thức syslog", hint: "Chỉ dùng UDP/TCP khi mạng quản trị cho phép truyền log không mã hóa. Nếu cần TLS, dùng quy trình CA và kiểm thử riêng.", options: [
    { value: "udp", label: "UDP" }, { value: "tcp", label: "TCP" },
  ] },
  { key: "syslogPort", label: "Cổng syslog", hint: "Bắt buộc nếu khai báo máy chủ syslog. Đối chiếu cổng listener." },
  { key: "stp", label: "Spanning Tree Protocol", options: [{ value: "enable", label: "Chọn MSTP và bật STP" }],
    hint: "Xác nhận chế độ STP và root bridge trước khi kết nối uplink." },
  { key: "vlans", label: "VLAN (mỗi dòng một mục)", hint: "Cú pháp: ID TÊN. Ví dụ: 20 USERS. VLAN 1 đã có sẵn.", multiline: true, section: "interfaces" },
  { key: "ports", label: "Cổng access, trunk hoặc shutdown", hint: "Để tắt cổng, nhập tên cổng hoặc dải cổng rồi thêm shutdown.", multiline: true, section: "interfaces" },
  { key: "lags", label: "LACP (mỗi dòng một nhóm)", hint: "ID MODE MEMBERS ACCESS/TRUNK … Ví dụ: 10 active 1/1/27,1/1/28 trunk 20 tagged 20,30. Nhập active hoặc passive.", multiline: true, section: "interfaces" },
  { key: "svis", label: "SVI IPv4 (tùy chọn)", hint: "Mỗi dòng: VLAN-ID IPv4/CIDR. Ví dụ: 30 192.0.2.10/24. SVI nằm trong VRF default.", multiline: true, section: "interfaces" },
];

function cli(lines: string[]) {
  return ["configure terminal", ...lines, "end", ""].join("\n");
}

type Report = (field: string, message: string, line?: number, severity?: Issue["severity"]) => void;

function configureSwitch(
  fields: Record<string, string>,
  device: ReturnType<typeof catalogEntry>,
  report: Report,
  selectVsfPorts?: ReturnType<typeof vsfPortsResolver>,
  madVlan?: string,
) {
  const { family, version } = device;
  const profile = series[family];
  const lagLimit = version === existingVersion ? 32 : profile.lagLimit;
  const layer2 = isCx6300(family) || isDataCenter(family) ? [" no routing"] : [];
  const vlanMax = maxVlanId(family);
  const ports = new Map(device.ports.filter((port) =>
    port.physical && (!selectVsfPorts || (port.vlan && port.cliNameVerified !== false)),
  ).map((port) => [port.name, port]));
  const physicalNames = portNameMap(device.ports, false);
  const vlanPortNames = portNameMap(device.ports);
  const vlans = new Map([["1", "Mặc định"]]);
  const names = new Set<string>(["default_vlan_1"]);
  const used = new Set<string>();
  const lags = new Set<string>();
  const sviAddresses = new Map<string, ReturnType<typeof parseCidr>>();
  const vlanCommands: string[] = [];
  const portCommands: string[] = [];
  const lagCommands: string[] = [];
  const sviCommands: string[] = [];

  function rows(field: string, parse: (tokens: string[], line: number) => void) {
    const raw = fields[field] ?? "";
    if (/[^\x09\x0a\x0d\x20-\x7e]/.test(raw) || /\r(?!\n)/.test(raw)) {
      report(field, "Chỉ nhập ký tự ASCII in được. Dùng một dòng cho mỗi mục.");
      return;
    }
    raw.split(/\r?\n/).forEach((line, index) => {
      if (line.trim()) {
        const hasPortSelection = field === "ports" || (selectVsfPorts && field === "lags");
        parse(hasPortSelection ? splitPortRow(line) : line.trim().split(/[ \t]+/), index + 1);
      }
    });
  }

  function switchport(tokens: string[], field: string, line: number): string[] | undefined {
    const [mode, id, tag, allowed] = tokens;
    if (mode === "access" && tokens.length === 2 && vlans.has(id)) return [` vlan access ${id}`];
    if (mode === "trunk" && tokens.length === 4 && vlans.has(id) && ["tagged", "untagged"].includes(tag)) {
      const ids = allowed.split(",");
      if (ids.includes(id) && new Set(ids).size === ids.length && ids.every((item) => vlans.has(item))) {
        // Assign the native VLAN before constraining the allowed list: the native command can add all VLANs.
        return [` vlan trunk native ${id}${tag === "tagged" ? " tag" : ""}`, ` vlan trunk allowed ${ids.join(",")}`];
      }
    }
    report(field, `Dòng ${line}: VLAN phải có trong thiết kế. Với trunk, danh sách allowed phải có native VLAN, không nhập trùng hoặc all.`, line);
  }

  function claimPort(name: string, field: string, line: number) {
    used.add(name);
    const note = ports.get(name)?.note;
    if (note) report(field, `${name}: ${note}`, line, "warning");
  }

  rows("vlans", (tokens, line) => {
    const [id, name] = tokens;
    if (tokens.length !== 2 || !integerInRange(id, 2, vlanMax) || !/^[A-Za-z0-9_-]{1,32}$/.test(name)) {
      report("vlans", `Dòng ${line}: Nhập ID 2–${vlanMax} và tên 1–32 ký tự ASCII gồm chữ, số, gạch ngang hoặc gạch dưới.`, line);
      return;
    }
    if (id === madVlan) {
      report("vlans", `Dòng ${line}: VLAN ${id} dành riêng cho MAD, không gán cho dữ liệu.`, line);
      return;
    }
    if (vlans.has(id) || names.has(name.toLowerCase())) {
      report("vlans", `Dòng ${line}: ID hoặc tên VLAN bị trùng.`, line);
      return;
    }
    vlans.set(id, name);
    names.add(name.toLowerCase());
    vlanCommands.push(`vlan ${id}`, ` name ${name}`, " exit");
  });
  if (vlans.size + Number(Boolean(madVlan)) > profile.vlanLimit) {
    report("vlans", `Tối đa ${profile.vlanLimit} VLAN trên CX ${family}, kể cả VLAN 1${madVlan ? " và MAD VLAN" : ""}.`);
  }

  rows("ports", ([selection, ...tokens], line) => {
    const shutdown = tokens.length === 1 && tokens[0] === "shutdown";
    const selected = selectVsfPorts ? selectVsfPorts(selection)
      : resolvePortSelection(selection, shutdown ? physicalNames : vlanPortNames);
    if (typeof selected === "string") {
      report("ports", `Dòng ${line}: ${selected}`, line);
      return;
    }
    const duplicate = selected.names.find((name) => used.has(name));
    if (duplicate) {
      report("ports", `Dòng ${line}: cổng ${duplicate} đã được gán ở dòng khác.`, line);
      return;
    }
    const config = shutdown ? [" shutdown"] : switchport(tokens, "ports", line);
    if (!config) return;
    const commands = shutdown ? config : [...layer2, ...config, " no shutdown"];
    for (const name of selected.names) {
      claimPort(name, "ports", line);
      portCommands.push(`interface ${name}`, ...commands, " exit");
    }
  });

  rows("lags", ([id, mode, list, ...tokens], line) => {
    if (!integerInRange(id, 1, 256) || !["active", "passive"].includes(mode) || !list || lags.has(id)) {
      report("lags", `Dòng ${line}: Nhập ID LAG duy nhất từ 1–256, mode active/passive và danh sách member.`, line);
      return;
    }
    const selection = selectVsfPorts?.(list.replaceAll(",", "+"));
    if (typeof selection === "string") {
      report("lags", `Dòng ${line}: ${selection}`, line);
      return;
    }
    const members = selection?.names ?? list.split(",");
    if (members.length < 2 || members.length > profile.memberLimit || new Set(members).size !== members.length) {
      const separator = selectVsfPorts ? "dấu phẩy hoặc dấu +" : "dấu phẩy";
      report("lags", `Dòng ${line}: Nhập từ 2 đến ${profile.memberLimit} cổng khác nhau, phân cách bằng ${separator}.`, line);
      return;
    }
    const memberPorts = members.map((name) => ports.get(name));
    const unavailable = memberPorts.some((port) => !port?.lacp || port.cliNameVerified === false);
    if (unavailable) {
      const target = selectVsfPorts ? "trên member 1 hoặc 2" : "theo SKU đang chọn";
      report("lags", `Dòng ${line}: Chọn cổng data hỗ trợ LACP ${target}.`, line);
      return;
    }
    const duplicate = members.find((name) => used.has(name));
    if (duplicate) {
      report("lags", `Dòng ${line}: cổng ${duplicate} đã được gán ở dải cổng hoặc nhóm LACP khác.`, line);
      return;
    }
    if (new Set(memberPorts.map((port) => port?.media)).size > 1) {
      report("lags", `Dòng ${line}: Dùng cổng cùng loại media. Đối chiếu tốc độ thực tế, duplex và cấu hình đầu đối diện.`, line);
      return;
    }
    const config = switchport(tokens, "lags", line);
    if (!config) return;
    if (lags.size >= lagLimit) {
      report("lags", `Dòng ${line}: tối đa ${lagLimit} nhóm LAG trên CX ${family} ${version}.`, line);
      return;
    }
    lags.add(id);
    lagCommands.push(`interface lag ${id}`, ...layer2, ` lacp mode ${mode}`, ...config, " no shutdown", " exit");
    for (const member of members) {
      claimPort(member, "lags", line);
      lagCommands.push(`interface ${member}`, ` lag ${id}`, " no shutdown", " exit");
    }
  });

  rows("svis", (tokens, line) => {
    const [id, cidr] = tokens;
    const address = cidr && parseCidr(cidr);
    if (tokens.length !== 2 || id === "1" || !vlans.has(id) || !address || sviAddresses.has(id)) {
      report("svis", `Dòng ${line}: Dùng VLAN đã khai báo từ 2–${vlanMax}, mỗi VLAN một IPv4/CIDR hợp lệ.`, line);
      return;
    }
    if ([...sviAddresses.values()].some((other) => other && address.first <= other.last && other.first <= address.last)) {
      report("svis", `Dòng ${line}: Subnet SVI trùng hoặc chồng lấn trong VRF default.`, line);
      return;
    }
    sviAddresses.set(id, address);
    sviCommands.push(`interface vlan ${id}`, ` ip address ${cidr}`, " no shutdown", " exit");
  });
  // The factory in-band interface on VLAN 1 uses one SVI slot.
  if (sviAddresses.size >= profile.sviLimit) {
    report("svis", `Wizard cho phép tối đa ${profile.sviLimit - 1} SVI mới trên CX ${family} và chừa một mục cho VLAN 1.`);
  }
  return {
    commands: [...vlanCommands, ...lagCommands, ...portCommands, ...sviCommands],
    lags: lags.size, svis: sviAddresses.size,
    switching: {
      vlans: [...vlans].map(([id, name]) => ({ id, name })),
      usedPorts: used,
      lag: { groups: lags, minId: 1, maxId: 256, maxMembers: profile.memberLimit, maxGroups: lagLimit },
    },
  };
}

export function arubaChassis(device: DeviceCatalogEntry): readonly string[] {
  const { vendor, model, version, build } = device;
  return devices.find((entry) => entry.vendor === vendor && entry.model === model && entry.version === version &&
    entry.build === build && entry.os === device.os)?.chassis ?? [];
}

function generate(input: ProjectInput): PlatformOutput {
  const { vendor, model, version, build } = input.device;
  const device = devices.find((entry) => entry.vendor === vendor && entry.model === model && entry.version === version && entry.build === build);
  return render(input, device);
}

export function renderArubaVsf(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput {
  const { vendor, model, version, build, hardwareRevision } = input.device;
  const matchingTarget = device.vendor === vendor && device.model === model && device.version === version &&
    device.build === build && device.hardwareRevision === hardwareRevision;
  const canonical = matchingTarget && devices.find((entry) =>
    entry.vendor === vendor && entry.model === model && entry.version === version && entry.build === build &&
    entry.hardwareRevision === hardwareRevision && entry.os === device.os,
  );
  const selection = input.deployment?.kind === "aruba-vsf" ? input.deployment : undefined;
  const inventory = canonical && vsfDevice(canonical, selection);
  if (!canonical || !inventory) {
    return {
      issues: [{ path: "deployment.kind", section: "device", severity: "error",
        message: vsfTargetMessage }],
      blocks: [], preflight: [], checks: [],
    };
  }
  return render(input, inventory, true, vsfMadVlan(canonical, selection));
}

function render(input: ProjectInput, device?: ReturnType<typeof catalogEntry>, vsf = false, madVlan?: string): PlatformOutput {
  const issues: Issue[] = [];
  const blocks: Block[] = [];
  const controls: BaselineItem[] = [];
  const preflight = ["show system", "show version", "show interface brief", "show vlan", "show lacp aggregates", "show capacities lag", "show capacities svi-count", "show checkpoint"];
  const checks = [
    vsf ? "Xác nhận đúng hai switch mới đã ghép VSF và kiểm tra cấu hình stack trước khi kết nối Aruba Central."
      : "Xác nhận thiết bị mới chạy độc lập. Kiểm tra cấu hình hiện tại trước khi kết nối Aruba Central.",
    "Dùng console, lưu checkpoint riêng và đối chiếu cấu hình hiện tại trước khi nhập từng tệp CLI. Áp dụng trước khi đấu nối các cổng data/uplink.",
    "Đối chiếu hostname, timeout CLI, chính sách mật khẩu và nhật ký bằng show hostname, show running-config, show aaa authentication và show accounting log last 10.",
    "Xác nhận đường quản trị, SSH/HTTPS theo VRF được phê duyệt và kế hoạch AAA/PKI trước khi kết nối uplink.",
    "Sau khi kiểm tra cấu hình chạy và khả năng truy cập quản trị, thực hiện lưu startup-config theo quy trình vận hành.",
  ];
  const data = input.platform ?? {};
  const report = (field: string, message: string, severity: Issue["severity"] = "error") =>
    issues.push({ path: `platform.${field}`, message, severity, section: "baseline" });
  if (!device) {
    issues.push({ path: "device.version", severity: "error", section: "device", message: "Tổ hợp model và AOS-CX chưa được xác minh cho bộ sinh này." });
    return { issues, blocks, preflight: [], checks, controls };
  }
  if (!validHostname(input.device.hostname)) {
    issues.push({ path: "device.hostname", severity: "error", section: "device", message: "Hostname không hợp lệ." });
    return { issues, blocks, preflight, checks, controls };
  }
  const { fundamentals, security, hardening, diagnostics, bridging } = device.guides;
  const { family } = device;
  const hasManagementPort = series[family].mgmt;
  if (hasManagementPort) preflight.push("show interface mgmt");
  else checks.push(`CX ${family} quản trị trong băng qua VRF default. Đối chiếu SVI, DHCP trên VLAN 1 và đường truy cập từ mạng quản trị.`);
  if (isDataCenter(family)) {
    preflight.push("show vrf");
    if (device.chassis) checks.push(`Đối chiếu SKU bộ thiết bị ${device.model} với nhãn hoặc BOM. Kiểm tra mã chassis ${device.chassis.join(" hoặc ")} bằng show system.`);
    checks.push("Dùng cổng vật lý native chưa split. Kiểm tra tốc độ và transceiver thực tế trước khi gom LACP.");
  } else if (vsf) {
    preflight.push("show vsf", "show vsf link", "show vsf topology");
    checks.push("Nạp cấu hình dùng chung trên Conductor. Đối chiếu cổng theo member và giữ các link VSF dành riêng cho stack.");
  } else if (family !== "6000") {
    preflight.push("show vsf");
    checks.push("Xác nhận member 1 và cổng chưa được dùng cho VSF.");
  }
  if (isCx6200(family) || maxVlanId(family) === 4040) preflight.push("show system internal-vlan-range");
  if ((isCx6200(family) || isCx6300(family)) && device.ports.some(({ role }) => role.startsWith("Data PoE"))) {
    preflight.push("show power-over-ethernet brief");
    checks.push(vsf ? "Đối chiếu ngân sách PoE và tải dự kiến trên từng member bằng show power-over-ethernet brief."
      : "Đối chiếu ngân sách PoE và tải dự kiến qua show power-over-ethernet brief.");
    if (family === "6200M") checks.push("Xác nhận loại và số bộ nguồn đang lắp. Kiểm tra transceiver và cổng được hỗ trợ nếu thiết kế dùng LRM hoặc MACsec.");
    if (family === "6300M") checks.push("Xác nhận loại, số bộ nguồn và ngân sách PoE thực tế trên từng chassis.");
  }
  if (!vsf && (isCx6300(family) || isDataCenter(family))) preflight.push("show vsx status");
  if (family === "8325" && device.chassis?.includes("JL635A")) {
    preflight.push("show system interface-group");
    checks.push("8325-48Y8C mặc định dùng profile-1. Bốn group SFP28 gồm 1–12, 13–24, 25–36 và 37–48 ở chế độ 25G. Đối chiếu tốc độ và profile đang chạy trước khi dùng optics 1G hoặc 10G.");
  }
  if (family === "8360") {
    preflight.push("show system interface-group");
    checks.push("Kiểm tra tốc độ theo nhóm cổng. Khi đặt group ở 50G, cổng lẻ trong group bị vô hiệu hóa và chỉ cổng chẵn hỗ trợ 50G. Wizard chỉ sinh cấu hình VLAN/LACP cho cổng native.");
    if (device.chassis?.includes("JL717C")) checks.push("8360-32Y4C v2 có cổng 1–4 thuộc group 1, mặc định 25G và hỗ trợ lựa chọn 10G.");
  }
  if (family === "8325") checks.push("Dải VLAN 4041–4094 dành cho hệ thống theo mặc định. Kiểm tra bằng show system internal-vlan-range.");
  const idle = data.idle || "5";
  const idleValid = integerInRange(idle, 1, 4320);
  if (!idleValid) report("idle", "Nhập thời gian chờ CLI từ 1 đến 4320 phút.");
  else if (Number(idle) > 5) report("idle", "Timeout cao hơn mức khuyến nghị 5 phút. Đối chiếu nhu cầu vận hành.", "warning");
  const vrf = data.serviceVrf || (hasManagementPort ? "mgmt" : "default");
  const vrfValid = vrf === "default" || (hasManagementPort && vrf === "mgmt");
  if (!vrfValid) report("serviceVrf", hasManagementPort ? "Chọn VRF mgmt hoặc default." : `CX ${family} chỉ hỗ trợ VRF default.`);

  function servers(field: string, maximum: number, valid: (value: string) => boolean, message: string): string[] {
    const raw = data[field] ?? "";
    if (!raw) return [];
    const addresses = raw.split(/[ ,]+/).filter(Boolean);
    if (/[^\x20-\x7e]/.test(raw) || !addresses.length || addresses.length > maximum ||
        !addresses.every(valid) || new Set(addresses.map((value) => value.toLowerCase())).size !== addresses.length) {
      report(field, message);
      return [];
    }
    return addresses;
  }
  const dns = servers("dns", 6, isUnicastIpv4, "Nhập tối đa 6 địa chỉ IPv4 unicast khác nhau.");
  const ntp = servers("ntp", 4, (value) => isUnicastIpv4(value) || isFqdn(value, 253), "Nhập tối đa 4 địa chỉ IPv4 hoặc FQDN khác nhau.");
  const ntpBlocked = ntp.some((value) => !isUnicastIpv4(value)) && Boolean(data.dns) && !dns.length;
  if (ntpBlocked) report("ntp", "NTP dùng FQDN. Sửa danh sách DNS trước khi xuất khối NTP.");
  const syslog = data.syslog || "";
  const protocol = data.syslogTransport || "";
  const syslogPort = data.syslogPort || "";
  const syslogRequested = Boolean(syslog || protocol || syslogPort);
  const syslogValid = isUnicastIpv4(syslog) && ["udp", "tcp"].includes(protocol) && integerInRange(syslogPort, 1, 65535);
  if (syslogRequested && !syslogValid) report("syslog", "Để xuất syslog, nhập đầy đủ IPv4, giao thức UDP/TCP và cổng 1–65535.");
  const stp = data.stp === "enable";
  if (data.stp && !stp) report("stp", "Chọn tùy chọn STP được hỗ trợ.");

  const baseline = [`hostname ${input.device.hostname}`];
  if (idleValid) baseline.push("cli-session", ` timeout ${idle}`, " exit");
  baseline.push("aaa authentication minimum-password-length 14", "aaa accounting all-mgmt default start-stop local");
  if (stp) baseline.push("spanning-tree mode mstp", "spanning-tree");
  const baselineReady = !issues.some(({ severity }) => severity === "error");
  if (baselineReady) blocks.push({ title: "Aruba CX · Baseline", cli: cli(baseline) });

  const services: string[] = [];
  if (vrfValid) {
    if (dns.length) {
      services.push(...dns.map((address) => `ip dns server-address ${address} vrf ${vrf}`));
      checks.push(`Kiểm tra resolver bằng show ip dns vrf ${vrf}. Đối chiếu cả resolver có thể nhận qua DHCP.`);
    }
    if (ntp.length && !ntpBlocked) {
      services.push(`ntp vrf ${vrf}`, ...ntp.map((address) => `ntp server ${address} iburst`), "ntp enable");
      checks.push("Xác nhận nguồn thời gian được duyệt bằng show ntp servers, show ntp status và show ntp associations. Rà soát nguồn NTP do DHCP hoặc ZTP/Activate thêm.");
    }
    if (syslogValid) {
      services.push(`logging ${syslog} ${protocol} ${syslogPort} severity info vrf ${vrf} include-auditable-events`);
      checks.push("Gây một sự kiện thử được phép và đối chiếu bản ghi tại collector đã chọn.");
    }
  }
  if (baselineReady && services.length) blocks.push({ title: "Aruba CX · Dịch vụ quản trị", cli: cli(services) });
  if (stp) checks.push("Kiểm tra show spanning-tree, root bridge và trạng thái cổng sau khi bật MSTP.");

  controls.push(
    { id: "hostname", code: "CX-SYS-01", group: "Hệ thống", label: "Hostname", value: input.device.hostname,
      status: "emit", source: "Thông tin thiết bị", criterion: "Đặt hostname đã chọn.", evidence: "show hostname", url: fundamentals.url },
    { id: "idle", code: "CX-ADM-01", group: "Quản trị", label: "Thời gian chờ CLI",
      value: idleValid ? `${idle} phút` : "Chưa hợp lệ", status: idleValid ? "emit" : "missing",
      source: data.idle ? "Người dùng nhập" : "Chuẩn nội bộ đề xuất",
      criterion: "Kết thúc phiên CLI qua SSH/console khi vượt thời gian không hoạt động.", evidence: "show running-config và kiểm tra một phiên thử.", url: hardening.url },
    { id: "password", code: "CX-ADM-02", group: "Quản trị", label: "Độ dài mật khẩu", value: "Tối thiểu 14 ký tự",
      status: "emit", source: "Chuẩn nội bộ đề xuất", criterion: "Áp dụng kiểm tra độ dài. Mật khẩu hiện có và cấu hình ciphertext cần được rà soát riêng.",
      evidence: "show aaa authentication", url: security.url },
    { id: "accounting", code: "CX-LOG-01", group: "Nhật ký", label: "Accounting quản trị", value: "Local start-stop",
      status: "emit", source: "Chuẩn nội bộ đề xuất", criterion: "Đối chiếu các lần đăng nhập, đăng xuất và lệnh quản trị trong log local.",
      evidence: "show aaa accounting và show accounting log last 10", url: security.url },
    { id: "access", code: "CX-ADM-03", group: "Quản trị", label: "AAA, SSH/HTTPS và cổng quản trị", value: "Theo thiết kế",
      status: "manual", source: "Thông tin triển khai", criterion: hasManagementPort
        ? "Chỉ mở dịch vụ trên VRF quản trị đã duyệt. Xác nhận tài khoản, phân quyền, CA và đường khôi phục."
        : "Dùng VRF default và kiểm soát nguồn quản trị theo thiết kế. Xác nhận tài khoản, phân quyền, CA và đường khôi phục.",
      evidence: "show ssh server all-vrfs và kiểm tra phiên quản trị được phép.", url: security.url },
    { id: "dns", code: "CX-NET-01", group: "Dịch vụ hệ thống", label: "DNS",
      value: dns.length && vrfValid ? dns.join(", ") : "Chưa có danh sách hợp lệ", source: "Thông tin triển khai",
      status: dns.length && vrfValid ? "emit" : "missing", criterion: "Dùng resolver và VRF quản trị được duyệt.",
      evidence: "show ip dns và thử phân giải tên nội bộ từ VRF đã chọn.", url: fundamentals.url },
    { id: "ntp", code: "CX-NET-02", group: "Dịch vụ hệ thống", label: "NTP",
      value: ntp.length && vrfValid && !ntpBlocked ? ntp.join(", ") : "Chưa có nguồn hợp lệ", source: "Thông tin triển khai",
      status: ntp.length && vrfValid && !ntpBlocked ? "emit" : "missing", criterion: "Dùng nguồn thời gian và VRF được duyệt. Rà soát NTP được thêm qua ZTP, DHCP và yêu cầu xác thực.",
      evidence: "show ntp servers và show ntp status", url: fundamentals.url },
    { id: "syslog", code: "CX-LOG-02", group: "Nhật ký", label: "Máy chủ syslog",
      value: syslogValid && vrfValid ? `${syslog} · ${protocol.toUpperCase()}/${syslogPort}` : "Chưa có máy chủ hợp lệ", source: "Thông tin triển khai",
      status: syslogValid && vrfValid ? "emit" : "missing", criterion: "Xác nhận transport, cổng nhận, quyền thu audit và yêu cầu mã hóa.",
      evidence: "Kiểm tra sự kiện thử tại collector.", url: diagnostics.url },
    { id: "stp", code: "CX-L2-01", group: "Chuyển mạch", label: "Spanning Tree",
      value: stp ? "MSTP" : "Theo thiết kế", source: "Thông tin triển khai", status: stp ? "emit" : "manual",
      criterion: "Đối chiếu mode, root bridge, native VLAN và vai trò uplink trước khi đấu nối.",
      evidence: "show spanning-tree", url: bridging.url },
  );

  const network = configureSwitch(data, device, (field, message, line, severity = "error") => {
    issues.push({ path: `platform.${field}`, message, severity, section: "interfaces", ...(line === undefined ? {} : { line }) });
  }, vsf ? vsfPortsResolver(device) : undefined, madVlan);
  if (network.commands.length && !issues.some(({ section, severity }) => section === "interfaces" && severity === "error")) {
    blocks.push({ title: "Aruba CX · VLAN và cổng", file: "02-interfaces.cli", cli: cli(network.commands) });
    checks.push("Đối chiếu VLAN, native/tagged VLAN ở đầu đối diện và trạng thái cổng bằng show vlan và show interface brief.");
    if (network.lags) checks.push("Khi gia nhập LAG, AOS-CX bỏ cấu hình riêng của cổng member. Kiểm tra show capacities lag trước khi nhập. Sau khi đấu nối, đối chiếu tốc độ, LACP actor/partner và forwarding bằng show lacp interfaces và show lacp aggregates. Ít nhất một đầu LACP phải ở mode active.");
    if (vsf && network.lags) checks.push("Khi cần chịu lỗi một switch, chọn cổng LACP ở cả hai member và xác nhận các link dùng cùng tốc độ.");
    if (network.svis) checks.push("Kiểm tra IP và trạng thái từng SVI bằng show interface vlan, rồi kiểm tra kết nối và chính sách định tuyến giữa các VLAN trong VRF default.");
    if (isCx6200(family) || family === "8100") checks.push("Xác nhận các VLAN trong thiết kế không nằm trong dải dành riêng bằng show system internal-vlan-range.");
    if (!vsf && (isCx6300(family) || isDataCenter(family))) checks.push("Đối chiếu vai trò Layer 2 của cổng và LAG. Xác nhận switch chưa tham gia VSX.");
  }
  return { issues, blocks, preflight, checks, controls: baselineControlStatus(controls, baselineReady), switching: network.switching };
}

export const aruba: PlatformAdapter = {
  devices,
  fields,
  fieldsForDevice: (device) => {
    const profile = devices.find(({ model }) => model === device.model);
    if (profile && !series[profile.family].mgmt) {
      return fields.map((field) => field.key === "serviceVrf" ? {
        ...field, hint: `CX ${profile.family} quản trị trong băng qua VRF default.`, options: [{ value: "default", label: "default · trong băng" }],
      } : field);
    }
    if (!profile || !isDataCenter(profile.family)) return fields;
    return fields.map((field) => {
      if (field.key === "vlans") {
        const range = profile.family === "8325" ? " Dải 4041–4094 dành cho hệ thống theo mặc định." : "";
        return { ...field, hint: `${field.hint} ID 2–${maxVlanId(profile.family)}, tối đa ${series[profile.family].vlanLimit} VLAN kể cả VLAN 1.${range}` };
      }
      if (field.key === "ports" || field.key === "lags") return { ...field, hint: `${field.hint} Chọn cổng native chưa split theo danh mục thiết bị.` };
      return field;
    });
  },
  generate,
};
