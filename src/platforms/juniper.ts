import { baselineControlStatus } from "../platform.ts";
import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformField, PlatformOutput } from "../platform.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "../portRange.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from "../validator.ts";
import { virtualChassisDevice, virtualChassisPortsResolver, virtualChassisProfile } from "../virtualChassisCatalog.ts";

const urls = {
  release: "https://supportportal.juniper.net/s/article/23-4R2-S7-SRN-QFX5K-EX4400-EX4100",
  hardware: "https://www.juniper.net/documentation/us/en/quick-start/ex4100/topic-map/step-1-begin.html",
  factory: "https://www.juniper.net/documentation/us/en/hardware/ex4100/topics/topic-map/ex4100-configure-junos-os.html",
  switching: "https://www.juniper.net/documentation/us/en/software/junos/interfaces-ethernet-switches/topics/task/ten-gigabit-interfaces-qfx-series-cli.html",
  lacp: "https://www.juniper.net/documentation/us/en/software/junos/interfaces-ethernet-switches/topics/topic-map/aggregated-ethernet-lacp-switches.html",
  ntp: "https://www.juniper.net/documentation/us/en/software/junos/cli-reference/topics/ref/statement/server-edit-system-ntp.html",
  ex4400Hardware: "https://www.juniper.net/documentation/us/en/quick-start/hardware/qsg/ex4400/topics/topic-map/step-1-begin.html",
  ex4400Factory: "https://www.juniper.net/documentation/us/en/hardware/ex4400/topics/topic-map/ex4400-configure-junos-os.html",
  ex4400Limits: "https://apps.juniper.net/hct/product/EX4400/hwspecs",
  ex4400Models: "https://www.juniper.net/documentation/us/en/hardware/ex4400/topics/concept/ex4400-models.html",
  ex4400Datasheet: "https://www.juniper.net/content/dam/www/assets/datasheets/us/en/switches/ex4400-line-of-ethernet-switches-datasheet.pdf",
  ex4100Limits: "https://www.juniper.net/documentation/us/en/software/junos/multicast-l2/topics/topic-map/bridging-and-vlans.html",
  qualified: "https://www.juniper.net/documentation/us/en/software/apstra6.2/apstra-user-guide/topics/topic-map/devices-qualified.html",
  serviceRelease: "https://www.juniper.net/documentation/us/en/software/junos/release-notes/25.2/junos-release-notes-25.2r2/index.html",
  releaseMatrix: "https://apps.juniper.net/feature-explorer/product-software-release-info.html",
  ex2300Hardware: "https://www.juniper.net/documentation/us/en/hardware/ex2300/topics/topic-map/ex2300-chassis.html",
  ex2300Factory: "https://www.juniper.net/documentation/us/en/hardware/ex2300/ex2300.pdf",
  ex2300Limits: "https://apps.juniper.net/hct/product/EX2300/hwspecs",
  ex2300cFactory: "https://www.juniper.net/documentation/us/en/hardware/ex2300/topics/topic-map/ex2300-configuring-junos-os.html",
  ex2300cDatasheet: "https://www.juniper.net/content/dam/www/assets/datasheets/us/en/switches/ex2300-c-compact-ethernet-switch-datasheet.pdf",
  etherOptions: "https://www.juniper.net/documentation/us/en/software/junos/cli-reference/topics/ref/statement/gigether-options-edit-interfaces.html",
  ex3400Hardware: "https://www.juniper.net/documentation/us/en/hardware/ex3400/topics/topic-map/ex3400-system-overview.html",
  ex3400Factory: "https://www.juniper.net/documentation/us/en/hardware/ex3400/ex3400.pdf",
  ex3400Limits: "https://www.juniper.net/documentation/us/en/software/junos/cli-reference/topics/ref/statement/vlan-id-edit-vlans-qfx-series.html",
  ex4300Hardware: "https://www.juniper.net/documentation/us/en/hardware/ex4300/topics/topic-map/ex4300-system-overview.html",
  ex4300Factory: "https://www.juniper.net/documentation/us/en/hardware/ex4300/topics/topic-map/ex4300-configuring-junos-os.html",
  ex4300Limits: "https://apps.juniper.net/hct/product/EX4300/hwspecs",
  junosLifecycle: "https://support.juniper.net/support/eol/software/junos/",
  cve21590: "https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/2025/21xxx/CVE-2025-21590.json",
  ex4000Hardware: "https://www.juniper.net/documentation/us/en/hardware/ex4000/topics/concept/ex4000-models.html",
  ex4000Factory: "https://www.juniper.net/documentation/us/en/hardware/ex4000/topics/topic-map/ex4000-configure-junos-os.html",
  ex4000Limits: "https://apps.juniper.net/hct/product/EX4000/hwspecs",
  ex4000Datasheet: "https://www.hpe.com/psnow/downloadDoc/a00150799enw.pdf",
  ex4100fHardware: "https://www.juniper.net/documentation/us/en/hardware/ex4100-f/topics/concept/EX4100-f-models.html",
  ex4100fFactory: "https://www.juniper.net/documentation/us/en/hardware/ex4100-f/topics/topic-map/ex4100-f-configure-junos-os.html",
  ex4100fLimits: "https://apps.juniper.net/hct/product/EX4100-F/hwspecs",
  ex4100fDatasheet: "https://www.hpe.com/psnow/downloadDoc/a00150847enw.pdf",
  exSpeeds: "https://www.juniper.net/documentation/us/en/software/junos/interfaces-ethernet-switches/topics/topic-map/port-speed-ex-switches.html",
  rstp: "https://www.juniper.net/documentation/us/en/software/junos/stp-l2/topics/topic-map/spanning-tree-configuring-rstp.html",
  suggestedReleases: "https://supportportal.juniper.net/s/article/Junos-Software-Versions-Suggested-Releases-to-Consider-and-Evaluate",
  ex4650Release: "https://www.juniper.net/documentation/us/en/software/junos/release-notes/24.4/junos-release-notes-24.4r2/topics/new-features/ex-new-features-cover-24.4r2-s1.html",
  ex4650Hardware: "https://www.juniper.net/documentation/us/en/hardware/ex4650/ex4650.pdf",
  ex4650Factory: "https://networkingdocs.hpe.com/documentation/us/en/hardware/ex4650/topics/topic-map/ex4650-initial-configuration.html",
  ex4650Limits: "https://apps.juniper.net/hct/product/EX4650-48Y/hwspecs",
  qfx5100Hardware: "https://www.juniper.net/documentation/us/en/hardware/qfx5100/qfx5100.pdf",
  qfx5100Factory: "https://www.juniper.net/documentation/us/en/software/junos/junos-install-upgrade/topics/topic-map/install-software-on-qfx.html",
  qfx5100Release: "https://www.juniper.net/documentation/us/en/software/junos/release-notes/25.2/junos-release-notes-25.2r2/topics/open-issues/qfx-open-issues.html",
  qfx5100Support: "https://supportportal.juniper.net/s/article/Junos-version-supportability-for-VC-with-a-mix-of-QFX5100-and-QFX5110",
  qfx5100Datasheet: "https://www.juniper.net/content/dam/www/assets/datasheets/us/en/switches/qfx5100-ethernet-switch-datasheet.pdf",
  qfx5100PortNaming: "https://www.juniper.net/documentation/us/en/software/junos/interfaces-fundamentals/interfaces-fundamentals.pdf",
  qfx5110Hardware: "https://networkingdocs.hpe.com/documentation/us/en/hardware/qfx5110/topics/topic-map/qfx5110-network-cable-transceiver.html",
  qfx5110Factory: "https://networkingdocs.hpe.com/documentation/us/en/hardware/qfx5110/topics/task/qfx5110-initial-configuration-cli.html",
  qfx5110Limits: "https://apps.juniper.net/hct/product/QFX5110/hwspecs",
  qfxFactoryAccess: "https://networkingdocs.hpe.com/documentation/us/en/software/junos/interfaces-fundamentals/interfaces-ethernet-switches/topics/topic-map/switches-interface-understanding.html",
  qfx5120Hardware: "https://www.juniper.net/documentation/us/en/hardware/qfx5120/qfx5120.pdf",
  qfx5120Factory: "https://www.juniper.net/documentation/us/en/hardware/qfx5120/topics/topic-map/qfx5120-configure-junos-os.html",
  qfx5120Speeds: "https://www.juniper.net/documentation/us/en/software/junos/interfaces-ethernet-switches/topics/topic-map/port-speed-qfx-switches.html",
  qfx5120Lacp: "https://www.juniper.net/documentation/us/en/software/junos/interfaces-ethernet-switches/topics/topic-map/switches-interface-aggregated.html",
  qfx5120Datasheet: "https://www.hpe.com/psnow/downloadDoc/a00150810enw.pdf",
};

function downlinks(count: number, poe: boolean): Port[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `ge-0/0/${index}`, label: String(index), media: "1 GbE RJ45",
    role: poe ? "Downlink PoE · standalone FPC 0" : "Downlink · standalone FPC 0",
    physical: true, vlan: true, lacp: true,
    verification: "Hardware guide và quy ước interface EX",
  }));
}

function catalogUplinks(media: string, role: string, verification: string): Port[] {
  return Array.from({ length: 2 }, (_, index) => ({
    name: `pic1-${index}`, label: `PIC 1 / ${index}`, media, role,
    physical: true, vlan: false, lacp: false, cliNameVerified: false, verification,
  }));
}

function ex4400FrontPanel(suffix: string): Port[] {
  const multigig = suffix.endsWith("MP");
  const count = Number(suffix.slice(0, 2));
  const frontPanel = Array.from({ length: count }, (_, index) => {
    const oneGigFiber = suffix === "48F" && index < 36;
    const lowerMultigig = suffix === "48MP" && index < 36;
    const prefix = multigig ? "mge" : oneGigFiber ? "ge" : "xe";
    const media = multigig
      ? (lowerMultigig ? "0.1/1/2.5 GbE RJ45" : "0.1/1/2.5/5/10 GbE RJ45")
      : (oneGigFiber ? "1 GbE SFP" : "10 GbE SFP+");
    return {
      name: `${prefix}-0/0/${index}`, label: String(index), media,
      role: multigig ? "Cổng PoE-bt · PIC 0 standalone" : "Cổng quang · PIC 0 standalone",
      physical: true, vlan: true, lacp: true,
      verification: "Đối chiếu tên cổng và tốc độ thực tế bằng show interfaces terse và show interfaces media.",
    };
  });
  return [...frontPanel, ...catalogUplinks("40/100 GbE QSFP28",
    suffix === "24X" ? "Uplink hoặc Virtual Chassis" : "Virtual Chassis mặc định",
    "Kiểm tra chế độ PIC 1 và tên interface trên thiết bị. Wizard chỉ sinh CLI cho PIC 0.")];
}

function qfx5120Ports(suffix: string): Port[] {
  if (suffix === "48T") return nativePorts(6, { prefix: "xe", media: "1/10 GbE RJ45" });
  if (suffix === "48Y") return nativePorts(8, { prefix: "et", media: "25 GbE SFP28" });
  return nativePorts(32);
}

function qfx5100Ports(suffix: string): Port[] {
  if (suffix === "24Q") return nativePorts(24, undefined, "40 GbE QSFP+");
  const count = suffix === "96S" ? 96 : 48;
  return nativePorts(count === 96 ? 8 : 6, {
    prefix: "xe", media: suffix === "48T" ? "10 GbE RJ45" : "10 GbE SFP+", count,
  }, "40 GbE QSFP+");
}

function nativePorts(qsfpCount: number, downlink?: { prefix: "xe" | "et"; media: string; count?: number }, qsfpMedia = "40/100 GbE QSFP28"): Port[] {
  const downlinkCount = downlink ? downlink.count ?? 48 : 0;
  return Array.from({ length: downlinkCount + qsfpCount }, (_, index) => {
    const bank = index < downlinkCount ? downlink : undefined;
    return {
      name: `${bank?.prefix ?? "et"}-0/0/${index}`, label: String(index), media: bank?.media ?? qsfpMedia,
      role: bank ? "Downlink · standalone FPC 0" : downlink ? "Uplink · standalone FPC 0" : "Cổng native · standalone FPC 0",
      physical: true, vlan: true, lacp: true,
      verification: "Đối chiếu tên interface bằng show interfaces terse và tốc độ bằng show interfaces media.",
    };
  });
}

function rows(value?: string, tokenize = (line: string) => line.split(/[ \t]+/)) {
  return (value ?? "").split(/\r?\n/).flatMap((line, index) => {
    const text = line.trim();
    return text ? [{ line: index + 1, parts: tokenize(text) }] : [];
  });
}

const safeName = (value: string) => /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value) && !["default", "all"].includes(value.toLowerCase());
const block = (title: string, lines: string[], file?: Block["file"]): Block => ({
  title, cli: lines.join("\n") + "\n", file,
});

const legacyRelease = { version: "23.4R2-S7", url: urls.release };
const apstraRelease = { version: "25.2R2-S1", url: urls.serviceRelease, qualification: urls.qualified };
const ex4650Release = { version: "24.4R2-S1", url: urls.ex4650Release };
const pathfinderRelease = { version: "25.4R1-S1", url: urls.releaseMatrix };
const ex2300And3400Release = { version: "23.2R2-S7", url: urls.releaseMatrix };
const ex4300Release = { version: "21.4R3-S11", url: urls.cve21590, qualification: urls.junosLifecycle };
const qfx5100Release = { version: "21.4R3-S10", url: urls.qfx5100Release, qualification: urls.qfx5100Support };
const copperModels = ["24T", "48T"];
const copperAndPoeModels = [...copperModels, "24P", "48P"];
const compactCopperAndPoeModels = [...copperAndPoeModels, "12T", "12P"];
const ex4400FrontPanelChecks: Record<string, string> = {
  "EX4400-48F": "Dùng ge-0/0/0–35 với SFP 1G và xe-0/0/36–47 với SFP+ 10G. Chế độ 1G trên cổng 36–47 cần cấu hình riêng.",
  "EX4400-24X": "Dùng xe-0/0/0–23 với SFP+ 10G. Chế độ SFP 1G trên các cổng này cần cấu hình riêng.",
  "EX4400-24MP": "Dùng mge-0/0/0–23 cho RJ45 PoE-bt, tối đa 10G. Kiểm tra tốc độ thương lượng của từng cổng LACP.",
  "EX4400-48MP": "Dùng mge-0/0/0–35 cho RJ45 PoE-bt tối đa 2.5G và mge-0/0/36–47 tối đa 10G. Ghép LACP trong cùng nhóm cổng và xác nhận tốc độ thương lượng.",
};
const nativeSwitchChecks: Record<string, string> = {
  "EX4650-48Y": "Dùng xe-0/0/0–47 với cổng SFP+ chạy 10G và et-0/0/48–55 với QSFP native 40/100G. Chuyển nhóm bốn cổng SFP sang 1G hoặc 25G cần thiết kế riêng.",
  "QFX5100-24Q": "Dùng et-0/0/0–23 ở chế độ QSFP+ native 40G. Kiểm tra các cổng đang chạy breakout, VCP và module mở rộng theo thiết kế riêng.",
  "QFX5100-48S": "Dùng xe-0/0/0–47 ở chế độ SFP+ 10G và et-0/0/48–53 ở chế độ QSFP+ native 40G.",
  "QFX5100-48T": "Dùng xe-0/0/0–47 với RJ45 chạy 10G và et-0/0/48–53 với QSFP+ native 40G.",
  "QFX5100-96S": "Dùng xe-0/0/0–95 ở chế độ SFP+ 10G và et-0/0/96–103 ở chế độ QSFP+ native 40G. Xác nhận chế độ phần cứng cho phép dùng QSFP+.",
  "QFX5110-48S": "Dùng xe-0/0/0–47 với cổng SFP+ chạy 10G và et-0/0/48–51 với QSFP native 40/100G. Kiểm tra chế độ access mặc định và cấu hình hiện hữu trên từng member.",
  "QFX5120-48T": "Dùng xe-0/0/0–47 ở chế độ cổng đồng 10G và et-0/0/48–53 với QSFP native 40/100G. Kiểm tra tên và tốc độ cổng RJ45 đang hoạt động.",
  "QFX5120-48Y": "Dùng et-0/0/0–47 ở chế độ SFP28 25G và et-0/0/48–55 với QSFP native 40/100G.",
  "QFX5120-32C": "Dùng et-0/0/0–31 với QSFP native 40/100G. Hai cổng SFP+ 32–33 cần cấu hình riêng.",
};

interface Family {
  name: string;
  hardware: string;
  factory: string;
  limits: string | ((suffix: string) => string);
  customVlans: number;
  reservedVlanIds?: readonly string[];
  lagLimits?: { count: number; members: number };
  models: string[];
  factoryPorts?: "rstp-all" | "implicit";
  ports?: (suffix: string) => Port[];
  extraSources?: { label: string; url: string }[];
  releases: { version: string; url: string; qualification?: string; models?: string[] }[];
}

const families: Family[] = [
  { name: "EX4100", hardware: urls.hardware, factory: urls.factory, limits: urls.ex4100Limits, customVlans: 1021,
    models: copperAndPoeModels, releases: [{ ...legacyRelease, qualification: urls.qualified }, apstraRelease] },
  { name: "EX4400", hardware: urls.ex4400Hardware, factory: urls.ex4400Factory, limits: urls.ex4400Limits, customVlans: 4092,
    models: copperAndPoeModels, releases: [{ ...legacyRelease, qualification: urls.qualified, models: copperModels },
      { ...legacyRelease, models: ["24P", "48P"] }, { ...apstraRelease, models: copperModels }] },
  { name: "EX4400", hardware: urls.ex4400Models, factory: urls.ex4400Factory, customVlans: 4092,
    limits: (suffix) => `https://apps.juniper.net/hct/product/${suffix.endsWith("MP") ? "EX4400%20Multigigabit" : `EX4400-${suffix}`}/hwspecs`,
    models: ["48F", "24X", "24MP", "48MP"], releases: [apstraRelease], factoryPorts: "rstp-all", ports: ex4400FrontPanel,
    lagLimits: { count: 128, members: 16 }, extraSources: [
      { label: "Juniper · EX4400 thứ tự cổng và chế độ tốc độ", url: urls.exSpeeds },
      { label: "Juniper · EX4400 giới hạn VLAN và LACP", url: urls.ex4400Datasheet },
      { label: "Juniper · LACP ether-options", url: urls.etherOptions },
    ] },
  { name: "EX4000", hardware: urls.ex4000Hardware, factory: urls.ex4000Factory, limits: urls.ex4000Limits, customVlans: 1019,
    models: [...compactCopperAndPoeModels, "8P"], releases: [pathfinderRelease], factoryPorts: "rstp-all", extraSources: [
      { label: "Juniper · EX4000 giới hạn VLAN hoạt động và LACP", url: urls.ex4000Datasheet },
      { label: "Juniper · RSTP trên mọi interface chuyển mạch", url: urls.rstp },
    ] },
  { name: "EX4100-F", hardware: urls.ex4100fHardware, factory: urls.ex4100fFactory, limits: urls.ex4100fLimits, customVlans: 4092,
    models: compactCopperAndPoeModels, releases: [pathfinderRelease], extraSources: [
      { label: "Juniper · EX4100-F tốc độ và giới hạn LACP", url: urls.ex4100fDatasheet },
      { label: "Juniper · EX4100-F thứ tự cổng theo PIC", url: urls.exSpeeds },
    ] },
  { name: "EX2300", hardware: urls.ex2300Hardware, factory: urls.ex2300Factory, limits: urls.ex2300Limits, customVlans: 4092,
    models: copperAndPoeModels, releases: [ex2300And3400Release] },
  { name: "EX2300-C", hardware: urls.ex2300Hardware, factory: urls.ex2300cFactory,
    limits: "https://apps.juniper.net/hct/product/EX2300-C/hwspecs", customVlans: 2043,
    models: ["12T", "12P"], releases: [ex2300And3400Release], lagLimits: { count: 128, members: 8 },
    ports: (suffix) => [...downlinks(12, suffix === "12P"),
      ...catalogUplinks("1/10 GbE SFP/SFP+", "Uplink hoặc Virtual Chassis",
        "PIC 1 có dạng ge-0/1/0–1 hoặc xe-0/1/0–1 tùy quang và chế độ cổng. Wizard chỉ sinh CLI cho PIC 0.")],
    extraSources: [{ label: "Juniper · EX2300-C giới hạn VLAN hoạt động và LACP", url: urls.ex2300cDatasheet }] },
  { name: "EX3400", hardware: urls.ex3400Hardware, factory: urls.ex3400Factory, limits: urls.ex3400Limits, customVlans: 4092,
    models: copperAndPoeModels, releases: [ex2300And3400Release] },
  { name: "EX4300", hardware: urls.ex4300Hardware, factory: urls.ex4300Factory, limits: urls.ex4300Limits, customVlans: 4092,
    models: copperAndPoeModels, releases: [ex4300Release], factoryPorts: "rstp-all", lagLimits: { count: 128, members: 16 },
    extraSources: [{ label: "Juniper · RSTP trên mọi interface chuyển mạch", url: urls.rstp }] },
  { name: "EX4650", hardware: urls.ex4650Hardware, factory: urls.ex4650Factory, limits: urls.ex4650Limits, customVlans: 4092,
    models: ["48Y"], releases: [ex4650Release], factoryPorts: "implicit", ports: () => nativePorts(8, { prefix: "xe", media: "10 GbE SFP+" }), extraSources: [
      { label: "Juniper · EX4650 thứ tự cổng và chế độ tốc độ", url: urls.exSpeeds },
      { label: "Juniper · Nhánh Junos đề xuất", url: urls.suggestedReleases },
      { label: "Juniper · Cấu hình RSTP", url: urls.rstp },
    ] },
  { name: "QFX5100", hardware: urls.qfx5100Hardware, factory: urls.qfx5100Factory, limits: urls.ex3400Limits, customVlans: 4089,
    models: ["24Q", "48S", "48T", "96S"], releases: [qfx5100Release], factoryPorts: "implicit", ports: qfx5100Ports,
    lagLimits: { count: 96, members: 32 }, reservedVlanIds: ["4093"], extraSources: [
      { label: "Juniper · QFX5100 số nhóm LACP theo hướng dẫn Junos", url: urls.qfx5120Lacp },
      { label: "Juniper · QFX5100 giới hạn cổng mỗi LAG trong datasheet", url: urls.qfx5100Datasheet },
      { label: "Juniper · QFX5100 thứ tự cổng PIC và tên interface", url: urls.qfx5100PortNaming },
      { label: "Juniper · QFX5100 ELS và tên interface theo tốc độ", url: urls.switching },
      { label: "Juniper · Vòng đời Junos 21.4 theo SKU", url: urls.junosLifecycle },
    ] },
  { name: "QFX5110", hardware: urls.qfx5110Hardware, factory: urls.qfx5110Factory, limits: urls.qfx5110Limits, customVlans: 4092,
    models: ["48S"], releases: [apstraRelease], factoryPorts: "implicit", ports: () => nativePorts(4, { prefix: "xe", media: "10 GbE SFP+" }), extraSources: [
      { label: "Juniper · QFX5110 thứ tự cổng và chế độ tốc độ", url: urls.qfx5120Speeds },
      { label: "Juniper · QFX cấu hình access xuất xưởng", url: urls.qfxFactoryAccess },
      { label: "Juniper · QFX5110 giới hạn LACP", url: urls.qfx5120Lacp },
      { label: "Juniper · Nhánh Junos đề xuất", url: urls.suggestedReleases },
      { label: "Juniper · Cấu hình RSTP", url: urls.rstp },
    ] },
  { name: "QFX5120", hardware: urls.qfx5120Hardware, factory: urls.qfx5120Factory,
    limits: (suffix) => `https://apps.juniper.net/hct/product/QFX5120-${suffix}/hwspecs`, customVlans: 4092,
    models: ["32C", "48Y", "48T"], releases: [{ ...pathfinderRelease, models: ["32C", "48Y"] }, { ...apstraRelease, models: ["48T"] }],
    factoryPorts: "implicit", ports: qfx5120Ports, extraSources: [
      { label: "Juniper · QFX5120 cổng và tốc độ native", url: urls.qfx5120Speeds },
      { label: "Juniper · QFX5120 thông số phần cứng", url: urls.qfx5120Datasheet },
      { label: "Juniper · QFX5120 giới hạn LACP", url: urls.qfx5120Lacp },
      { label: "Juniper · Nhánh Junos đề xuất", url: urls.suggestedReleases },
      { label: "Juniper · Cấu hình RSTP", url: urls.rstp },
    ] },
];

const familyForModel = (model: string) =>
  families.find(({ name, models }) => models.some((suffix) => model === `${name}-${suffix}`))!;
const wizardLagLimits = { count: 8, members: 8 };

const junosFields: PlatformField[] = [
  { key: "ztp", label: "Tắt ZTP auto-image-upgrade", hint: "Chỉ chọn sau khi đối chiếu cấu hình xuất xưởng và xác nhận không dùng ZTP.",
    options: [{ value: "off", label: "Tắt chức năng nạp image tự động" }] },
  { key: "ntp", label: "Máy chủ NTP", hint: "Một hoặc hai IPv4 unicast, cách nhau bằng khoảng trắng." },
  { key: "dns", label: "Máy chủ DNS", hint: "Một hoặc hai IPv4 unicast, cách nhau bằng khoảng trắng." },
  { key: "vlans", label: "VLAN và IRB", hint: "Mỗi dòng: tên VLAN, VLAN ID, IPv4/CIDR tùy chọn. Ví dụ USERS 20 192.0.2.1/24.", multiline: true, section: "interfaces" },
  { key: "ports", label: "Cổng access hoặc trunk", hint: "Dùng tên VLAN. Với nhóm LACP, nhập ae theo nhóm đã khai báo, ví dụ ae0 trunk USERS,VOICE.", multiline: true, section: "interfaces" },
  { key: "lags", label: "Nhóm LACP", hint: "Mỗi dòng: ae0–ae7, active/passive và 2–8 cổng cùng loại trong danh mục. Ví dụ ae0 active ge-0/0/1 ge-0/0/2. Thêm ae0 trong danh sách access/trunk.", multiline: true, section: "interfaces" },
  { key: "factoryReviewed", label: "Xác nhận cổng xuất xưởng", hint: "Đối chiếu cổng và cấu hình mặc định, dùng console. Wizard thay phần Ethernet switching của cổng đã chọn.",
    options: [{ value: "yes", label: "Đã xác nhận standalone FPC 0 và cổng xuất xưởng" }], section: "interfaces" },
];

export const juniper: PlatformAdapter = {
  devices: families.flatMap((family) => family.models.flatMap((suffix) =>
    family.releases.filter((release) => !release.models || release.models.includes(suffix)).map((release) => ({
      vendor: "juniper", model: `${family.name}-${suffix}`, product: `Juniper ${family.name}-${suffix}`,
      os: "Junos OS", version: release.version, build: "",
      ports: family.ports?.(suffix) ?? downlinks(Number.parseInt(suffix, 10), suffix.endsWith("P")),
      reservedNames: ["default", "all"],
      sources: [
        { label: `Juniper · Release ${release.version}`, url: release.url },
        ...(release.qualification ? [{ label: "Juniper · Tổ hợp thiết bị và Junos đã đối chiếu", url: release.qualification }] : []),
        { label: `Juniper · ${family.name} hardware`, url: family.hardware },
        { label: `Juniper · ${family.name} factory configuration`, url: family.factory },
        { label: `Juniper · ${family.name} VLAN limits`, url: typeof family.limits === "function" ? family.limits(suffix) : family.limits },
        { label: "Juniper · Ethernet switching ELS", url: urls.switching },
        { label: "Juniper · LACP", url: urls.lacp },
        { label: "Juniper · NTP server", url: urls.ntp },
        ...(family.extraSources ?? []),
      ],
    })))),
  fields: junosFields,
  fieldsForDevice(device) {
    const family = familyForModel(device.model);
    const limits = family.lagLimits;
    return junosFields.map((field) => {
      if (field.key === "vlans" && family.reservedVlanIds) return {
        ...field, hint: `${field.hint} Giữ VLAN 1, dành riêng ID ${family.reservedVlanIds.join(", ")} và nhập tối đa ${family.customVlans} VLAN mới.`,
      };
      if (field.key === "lags" && limits) return {
        ...field,
        hint: `Mỗi dòng: ae0–ae${limits.count - 1}, active/passive và 2–${limits.members} cổng đồng tốc cùng loại. Thêm AE vào danh sách access/trunk.`,
      };
      if (field.key === "factoryReviewed" && ex4400FrontPanelChecks[device.model]) return {
        ...field, hint: ex4400FrontPanelChecks[device.model],
        options: [{ value: "yes", label: "Đã kiểm tra cấu hình xuất xưởng, tên cổng và tốc độ PIC 0" }],
      };
      if (field.key === "factoryReviewed" && family.name === "QFX5100") return {
        ...field, hint: "Dùng console để kiểm tra FPC 0, mode Ethernet và cấu hình kế thừa. Xác nhận các member LACP đã bỏ unit 0/RSTP riêng và cổng access/trunk không có VLAN hoặc family xung đột.",
        options: [{ value: "yes", label: "Đã kiểm tra cấu hình từng cổng QFX5100" }],
      };
      if (field.key === "factoryReviewed" && nativeSwitchChecks[device.model]) return {
        ...field, hint: "Đối chiếu FPC 0, tốc độ và cấu hình trực tiếp hoặc kế thừa qua console. Kiểm tra từng member không có unit 0 hoặc RSTP cấu hình riêng.",
        options: [{ value: "yes", label: "Đã kiểm tra cổng native và cấu hình member LACP" }],
      };
      return field;
    });
  },
  generate: render,
};

export function renderJuniperVirtualChassis(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput {
  const { vendor, model, version, build, hardwareRevision } = input.device;
  const sameTarget = device.vendor === vendor && device.model === model && device.version === version &&
    device.build === build && device.hardwareRevision === hardwareRevision;
  const canonical = juniper.devices.find((entry) => entry.vendor === vendor && entry.model === model &&
    entry.version === version && entry.build === build && entry.hardwareRevision === hardwareRevision && entry.os === device.os);
  const wiring = input.deployment?.kind === "juniper-virtual-chassis" ? input.deployment : undefined;
  const inventory = sameTarget && canonical ? virtualChassisDevice(canonical, wiring) : undefined;
  if (!inventory) return {
    issues: [{ path: "deployment.kind", section: "device", severity: "error",
      message: "Profile Virtual Chassis cần đúng model và phiên bản Junos OS được wizard hỗ trợ." }],
    blocks: [], preflight: [], checks: [],
  };
  return render(input, inventory, true);
}

function render(input: ProjectInput, device: DeviceCatalogEntry, virtualChassis = false): PlatformOutput {
  const family = familyForModel(device.model);
  const vcProfile = virtualChassis ? virtualChassisProfile(device.model) : undefined;
  const qfx5100Vc = virtualChassis && family.name === "QFX5100";
  const frontPanelCheck = virtualChassis && device.model === "QFX5120-48Y"
    ? "Dùng xe-0/0/0–47 ở tốc độ xuất xưởng 10G và et-0/0/48–55 với QSFP native 40/100G. Cấu hình 1G hoặc 25G theo nhóm bốn cổng cần quy trình riêng."
    : vcProfile?.pic0PortCount ? nativeSwitchChecks[device.model] : ex4400FrontPanelChecks[device.model];
  const factoryPorts = qfx5100Vc ? undefined : vcProfile && !vcProfile.explicitRstp ? "rstp-all" : family.factoryPorts;
  const values = input.platform ?? {};
  const issues: Issue[] = [];
  const controls: BaselineItem[] = [];
  const report = (key: string, message: string, section: Issue["section"], line?: number) =>
    issues.push({ path: `platform.${key}`, message, severity: "error", section, ...(line === undefined ? {} : { line }) });
  const hostnameValid = !virtualChassis || validHostname(input.device.hostname);
  if (!hostnameValid) {
    issues.push({ path: "device.hostname", section: "device", severity: "error",
      message: "Nhập hostname hợp lệ cho Virtual Chassis." });
  }
  const baseline = [
    `set system host-name ${input.device.hostname}`,
    "set system syslog file interactive-commands interactive-commands any",
    "set system syslog file messages authorization info",
  ];
  const control = (id: string, label: string, value: string, status: BaselineItem["status"], evidence: string, url: string) => {
    controls.push({ id, code: `JUN-${String(controls.length + 1).padStart(2, "0")}`, label, group: "Junos", value, status,
      source: "Baseline đề xuất", criterion: value, evidence, url });
  };
  control("hostname", "Hostname", "Đặt theo hồ sơ thiết bị", "emit", "Đối chiếu show configuration system host-name.", family.factory);
  control("audit", "Nhật ký quản trị", "Ghi lệnh tương tác và sự kiện xác thực vào log cục bộ", "emit", "Kiểm tra show log interactive-commands và show log messages.", family.factory);
  if (values.ztp === "off") baseline.push("delete chassis auto-image-upgrade");
  else if (values.ztp) report("ztp", "Tùy chọn ZTP không hợp lệ.", "baseline");
  control("ztp", "ZTP", "Dùng theo quy trình thiết lập thiết bị", values.ztp === "off" ? "emit" : "manual", "Đối chiếu auto-image-upgrade và phone-home nếu có.", family.factory);
  for (const [key, command] of [["ntp", "ntp server"], ["dns", "name-server"]] as const) {
    const addresses = (values[key] ?? "").split(/[ ,]+/).filter(Boolean);
    if (addresses.length > 2 || new Set(addresses).size !== addresses.length || addresses.some((address) => !isUnicastIpv4(address))) {
      report(key, "Nhập tối đa hai IPv4 unicast khác nhau.", "baseline");
    } else {
      baseline.push(...addresses.map((address) => `set system ${command} ${address}`));
    }
  }
  control("access", "Tài khoản và truy cập quản trị", "Thiết lập root authentication, quản trị định danh và mạng quản trị qua console", "manual", "Thử đăng nhập đã duyệt và kiểm tra các dịch vụ quản trị.", family.factory);
  const baselineReady = !issues.some(({ severity }) => severity === "error");
  const scope = virtualChassis ? "Junos Virtual Chassis" : "Junos";
  const blocks = baselineReady ? [block(`${scope} · Baseline`, baseline)] : [];
  const network: string[] = [];
  const vlans = new Map<string, { id: string; name: string }>();
  const ids = new Set<string>();
  const irbNetworks: NonNullable<ReturnType<typeof parseCidr>>[] = [];
  const ports = new Map(device.ports.map((port) => [port.name, port]));
  const switchports = portNameMap(device.ports);
  const selectPorts = virtualChassis ? virtualChassisPortsResolver(device)
    : (value: string) => resolvePortSelection(value, switchports);
  const lagMembers = new Set<string>();
  const lags = new Set<string>();
  const configured = new Set<string>();
  const vlanRows = rows(values.vlans);
  const lagRows = rows(values.lags, virtualChassis ? splitPortRow : undefined);
  const portRows = rows(values.ports, splitPortRow);
  if (vlanRows.length > family.customVlans) report("vlans", `Tối đa ${family.customVlans} VLAN mới khi giữ VLAN mặc định trên ${family.name}.`, "interfaces");

  for (const { line, parts: [name, id, cidr, ...extra] } of vlanRows) {
    const ip = cidr && parseCidr(cidr);
    if (family.reservedVlanIds?.includes(id)) {
      report("vlans", `Dòng ${line}: VLAN ID ${id} dành riêng trên ${family.name}.`, "interfaces", line);
      continue;
    }
    if (!name || !id || !safeName(name) || !integerInRange(id, 2, 4094) || ids.has(id) ||
      vlans.has(name.toLowerCase()) || extra.length || (cidr && !ip)) {
      report("vlans", `Dòng ${line}: tên và ID 2–4094 phải duy nhất, IPv4/CIDR tùy chọn phải hợp lệ.`, "interfaces", line);
      continue;
    }
    if (ip) {
      if (irbNetworks.some((other) => ip.first <= other.last && other.first <= ip.last)) {
        report("vlans", `Dòng ${line}: mạng IPv4 của IRB chồng lấn với VLAN đã khai báo.`, "interfaces", line);
      }
      irbNetworks.push(ip);
    }
    ids.add(id);
    vlans.set(name.toLowerCase(), { id, name });
    network.push(`set vlans ${name} vlan-id ${id}`);
    if (cidr) network.push(`set interfaces irb unit ${id} family inet address ${cidr}`, `set vlans ${name} l3-interface irb.${id}`);
  }
  const limits = vcProfile ? { count: vcProfile.lagGroups ?? 128, members: vcProfile.lagMembers } : family.lagLimits ?? wizardLagLimits;
  for (const { line, parts: [name, mode, ...portSpecs] } of lagRows) {
    const selection = virtualChassis && portSpecs.length ? selectPorts(portSpecs.join("+")) : { names: portSpecs };
    if (typeof selection === "string") {
      report("lags", `Dòng ${line}: ${selection}`, "interfaces", line);
      continue;
    }
    const { names: members } = selection;
    if (!name.startsWith("ae") || !integerInRange(name.slice(2), 0, limits.count - 1) ||
      !["active", "passive"].includes(mode) || lags.has(name) ||
      members.length < 2 || members.length > limits.members || new Set(members).size !== members.length ||
      members.some((member) => !ports.get(member)?.lacp || lagMembers.has(member)) ||
      new Set(members.map((member) => ports.get(member)?.media)).size !== 1) {
      report("lags", `Dòng ${line}: chọn AE duy nhất từ ae0–ae${limits.count - 1} và 2–${limits.members} cổng cùng loại chưa dùng ở LAG khác.`, "interfaces", line);
      continue;
    }
    lags.add(name);
    network.push(`set interfaces ${name} aggregated-ether-options lacp ${mode}`);
    if (!factoryPorts) network.push(`set protocols rstp interface ${name}`);
    for (const member of members) {
      lagMembers.add(member);
      if (!factoryPorts) network.push(`delete protocols rstp interface ${member}`);
      if (qfx5100Vc) network.push(`delete protocols rstp interface ${member}.0`);
      if (factoryPorts !== "implicit") network.push(`delete interfaces ${member} unit 0`);
      network.push(`set interfaces ${member} ether-options 802.3ad ${name}`);
    }
  }
  if (lags.size) {
    network.unshift(`set chassis aggregated-devices ethernet device-count ${1 + Math.max(...[...lags].map((name) => Number(name.slice(2))))}`);
  }
  for (const { line, parts: [selection, mode, members, ...extra] } of portRows) {
    const selectedPorts = lags.has(selection) ? { names: [selection] } : selectPorts(selection);
    if (typeof selectedPorts === "string") {
      report("ports", `Dòng ${line}: ${selectedPorts}`, "interfaces", line);
      continue;
    }
    const conflict = selectedPorts.names.find((name) => lagMembers.has(name) || configured.has(name));
    if (conflict) {
      report("ports", `Dòng ${line}: cổng ${conflict} đã gán ở dòng khác hoặc dùng trong LACP.`, "interfaces", line);
      continue;
    }
    const vlanNames = (members ?? "").split(",");
    const selected = vlanNames.map((vlan) => vlans.get(vlan.toLowerCase())?.name);
    if (!["access", "trunk"].includes(mode) || extra.length || selected.some((vlan) => !vlan) ||
      new Set(selected).size !== selected.length || (mode === "access" && selected.length !== 1)) {
      report("ports", `Dòng ${line}: chọn access hoặc trunk và dùng tên VLAN đã khai báo. Access dùng một VLAN.`, "interfaces", line);
      continue;
    }
    for (const name of selectedPorts.names) {
      configured.add(name);
      const prefix = `interfaces ${name} unit 0 family ethernet-switching`;
      if (qfx5100Vc && !lags.has(name)) {
        network.push(`delete ${prefix} vlan members default`, `delete protocols rstp interface ${name}.0`);
      }
      network.push(`set ${prefix} interface-mode ${mode}`, ...selected.map((vlan) => `set ${prefix} vlan members ${vlan}`));
      if (factoryPorts === "implicit" || (virtualChassis && !factoryPorts && !lags.has(name))) {
        network.push(`set protocols rstp interface ${name}`);
      }
    }
  }
  for (const lag of lags) {
    if (!configured.has(lag)) report("ports", `Thêm ${lag} vào danh sách cổng access/trunk.`, "interfaces");
  }
  if (!virtualChassis && (lagRows.length || portRows.length || vlanRows.length) && values.factoryReviewed !== "yes") {
    report("factoryReviewed", "Xác nhận thiết bị mới và các cổng mặc định trước khi xuất.", "interfaces");
  }
  const networkReady = hostnameValid && network.length > 0 && !issues.some(({ section }) => section === "interfaces");
  const networkDesigned = hostnameValid && network.length > 0 &&
    !issues.some(({ section, path }) => section === "interfaces" && path !== "platform.factoryReviewed");
  const networkBlock = networkDesigned ? block(`${scope} · VLAN, cổng và LACP`, network, "02-interfaces.cli") : undefined;
  if (networkReady && networkBlock) blocks.push(networkBlock);
  return {
    issues, blocks,
    ...(networkBlock && !networkReady ? { previewBlocks: [{ ...networkBlock, file: "02-interfaces.cli" }] } : {}),
    controls: baselineControlStatus(controls, baselineReady),
    switching: {
      vlans: [...vlans.values()],
      usedPorts: new Set([...lagMembers, ...[...configured].filter((name) => switchports.has(name))]),
      lag: { groups: lags, minId: 0, maxId: limits.count - 1, maxMembers: limits.members },
    },
    preflight: ["show version", "show chassis hardware", "show interfaces terse", "show ethernet-switching interfaces",
      "show configuration interfaces | display set", "show configuration protocols rstp | display set",
      ...(frontPanelCheck ? ["show interfaces media", "show virtual-chassis status"] : []),
      ...(virtualChassis ? [
        "show virtual-chassis status", "show virtual-chassis vc-port",
        "show configuration chassis aggregated-devices | display set",
        "show configuration interfaces | display inheritance",
        "show configuration protocols rstp | display inheritance",
      ] : []),
      ...(factoryPorts === "implicit" || family.name === "EX4300" ? ["show virtual-chassis status"] : []),
      ...(factoryPorts === "implicit" ? [
        "show configuration interfaces | display inheritance",
        "show configuration protocols rstp | display inheritance",
        ...(family.name === "QFX5100" ? ["show interfaces media"] : []),
      ] : [])],
    checks: [
      `Đối chiếu ${virtualChassis ? "cả hai member " : ""}${device.model}, Junos OS ${device.version} và cấu hình xuất xưởng trước khi nạp.`,
      "Thiết lập root authentication và truy cập console theo quy trình Juniper Day One. Đối chiếu ZTP, phone-home, quản trị và cấu hình ứng viên trước khi thay đổi.",
      "Nạp các dòng set/delete trong chế độ cấu hình Junos tại [edit]. Review show | compare rồi chạy commit check trước khi tự quyết định commit.",
      "Với LACP, xác nhận cổng đồng tốc, cổng peer và ít nhất một đầu active. Kiểm tra show lacp interfaces và show vlans sau khi kích hoạt.",
      "Các IRB IPv4 dùng bảng định tuyến mặc định và có thể định tuyến giữa VLAN. Đối chiếu yêu cầu phân đoạn trước khi commit.",
      ...(virtualChassis ? [
        ...(frontPanelCheck ? [frontPanelCheck.replace(/\b(ge|xe|mge|et)-0\/0\//g, "$1-{member}/0/") +
          " Thay {member} bằng 0 hoặc 1 theo FPC, đối chiếu bằng show interfaces terse và show interfaces media."] : []),
        ...(family.name === "EX4300" ? ["Trước khi nối cáp dữ liệu, dùng show spanning-tree interface để xác nhận RSTP hoạt động trên cổng chuyển mạch của cả hai member."] : []),
        qfx5100Vc
          ? "Kiểm tra cấu hình Layer 2 xuất xưởng trên image chuẩn. Wizard gỡ VLAN default khỏi cổng access/trunk đã chọn và tháo unit 0 cùng RSTP riêng trên các member đưa vào AE. Đối chiếu nhóm cấu hình kế thừa và phụ thuộc của đúng các cổng này trước khi commit."
          : factoryPorts === "implicit"
          ? "Giữ các cổng data rời. Đối chiếu cấu hình trực tiếp và kế thừa trên từng cổng. Xử lý unit 0 hoặc RSTP riêng nếu còn trên cổng đưa vào AE. Wizard bật RSTP trên các cổng chuyển mạch và AE đã chọn."
          : factoryPorts === "rstp-all"
          ? "Giữ RSTP interface all, LLDP, VLAN mặc định và cổng quản trị. Đối chiếu cấu hình trực tiếp và kế thừa trên các cổng đã chọn. Tệp Interfaces tháo unit 0 mặc định chỉ trên member LACP đã chọn."
          : "Đối chiếu RSTP trực tiếp và kế thừa. Tệp Interfaces bật RSTP trên cổng chuyển tiếp và AE đã chọn, đồng thời gỡ RSTP riêng và unit 0 khỏi các cổng vật lý đưa vào AE. Giữ LLDP, VLAN mặc định và cổng quản trị.",
        "Đối chiếu nhóm và số AE hiện có trước khi nạp device-count. Dùng ít nhất một cổng trên mỗi member nếu một LAG cần dự phòng khi mất switch.",
      ] : factoryPorts === "implicit" ? [
        nativeSwitchChecks[device.model],
        "Giữ cáp dữ liệu rời. Đối chiếu FPC 0 standalone, tốc độ, tên cổng và cấu hình kế thừa. Chỉ nạp LACP khi thành viên không có unit 0 hoặc RSTP cấu hình riêng. Breakout, Virtual Chassis và EVPN cần cấu hình riêng.",
        ...(family.name === "QFX5100" ? [
          "QFX5100 có cấu hình xuất xưởng khác nhau tùy image. Kiểm tra các cổng access/trunk đã chọn và xử lý family inet/DHCP hoặc membership VLAN xung đột trong candidate trước khi nạp.",
        ] : []),
      ] : family.name === "EX4300" ? [
        "Giữ RSTP interface all, LLDP, VLAN mặc định và cổng quản trị. Wizard chỉ tháo unit 0 trên member LACP đã chọn. Phạm vi cổng là RJ45 standalone FPC 0. Module uplink, cổng QSFP+ và Virtual Chassis cần quy trình riêng.",
      ] : frontPanelCheck ? [
        frontPanelCheck,
        "Giữ RSTP interface all, LLDP và VLAN mặc định. Wizard chỉ tháo unit 0 trên member LACP đã chọn. PIC 1, module PIC 2, breakout và Virtual Chassis cần quy trình riêng.",
      ] : ["Giữ RSTP, LLDP, VLAN mặc định và cổng quản trị theo thiết kế. Phạm vi cổng là RJ45 standalone. Uplink SFP+, Virtual Chassis, định tuyến động và thay đổi thiết bị đang chạy cần quy trình riêng."]),
    ],
  };
}
