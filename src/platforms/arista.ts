import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port } from "../model.ts";
import type { PlatformAdapter } from "../platform.ts";
import { resolvePortSelection } from "../portRange.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from "../validator.ts";

const manual = "https://www.arista.com/en/um-eos";
const eosVersion = "4.34.9.2M";
const release = { label: `Arista · EOS ${eosVersion}`, url: "https://www.arista.com/en/support/advisories-notices/security-advisory/25040-security-advisory-0218" };
const hardware = { label: "Arista · 720XP Specifications", url: "https://www.arista.com/en/products/720xp-series/specifications" };
const frontPanel = { label: "Arista · 720XP Front Panel", url: "https://www.arista.com/en/qsg-720xp-series-1ru/720xp-series-1ru-front-panel" };
const datasheet720 = { label: "Arista · 720XP PoE, VLAN và LACP", url: "https://www.arista.com/assets/data/pdf/Datasheets/CCS-720XP-Datasheet.pdf" };
const initial = { label: "Arista · 720XP Initial Configuration", url: "https://www.arista.com/en/qsg-720xp-series-1ru/720xp-series-1ru-configuring-the-switch" };
const hardware7010 = { label: "Arista · 7010X Data Sheet", url: "https://www.arista.com/assets/data/pdf/Datasheets/7010TX-Datasheet.pdf" };
const frontPanel7010 = { label: "Arista · 7010TX Front Panel", url: "https://www.arista.com/en/qsg-7010-series-1ru/7010-series-1ru-front-panel" };
const initial7010 = { label: "Arista · 7010TX Initial Configuration", url: "https://www.arista.com/en/qsg-7010-series-1ru/7010-series-1ru-configuring-the-switch" };
const eosVersion7020 = "4.33.11.2M";
const support7020 = { label: "Arista · 7020R EOS 4.33 Software Support", url: "https://www.arista.com/en/support/advisories-notices/end-of-support/21089-end-of-software-support-for-7280r-r2-7500r-r2-and-7020r-series" };
const hardware7020 = { label: "Arista · 7020R Data Sheet", url: "https://www.arista.com/assets/data/pdf/Datasheets/7020R-48_Datasheet.pdf" };
const capacity7020 = { label: "Arista · 7020TR/TRA LAG Capacity", url: "https://www.arista.com/assets/data/pdf/Datasheets/Arista7020RSeries_QnA.pdf" };
const frontPanel7020 = { label: "Arista · 7020R Front Panel", url: "https://www.arista.com/en/qsg-7020-series-1ru-gen3/7020-series-1ru-gen3-front-panel" };
const initial7020 = { label: "Arista · 7020R Initial Configuration", url: "https://www.arista.com/en/qsg-7020-series-1ru-gen3/7020-series-1ru-gen3-configuring-the-switch" };
const hardware7050 = { label: "Arista · 7050X3 Data Sheet", url: "https://www.arista.com/assets/data/pdf/Datasheets/7050X3-Datasheet.pdf" };
const frontPanel7050 = { label: "Arista · 7050X3 Front Panel", url: "https://www.arista.com/en/qsg-7050-series-1ru-gen3/7050-series-1ru-gen3-front-panel" };
const initial7050 = { label: "Arista · 7050X3 Initial Configuration", url: "https://www.arista.com/en/qsg-7050-series-1ru-gen3/7050-series-1ru-gen3-configuring-the-switch" };
const interface7050 = { label: "Arista · 7050X3 QSFP interface numbering", url: "https://www.arista.com/assets/data/pdf/Datasheets/7050X3-Series-Q%26A.pdf" };
const architecture7050 = { label: "Arista · 7050X3 Port Mapping and Speed Groups", url: "https://www.arista.com/assets/data/pdf/Whitepapers/7050X3_Architecture_WP.pdf" };
const compatibility = { label: "Arista · EOS 4.34 và model tương thích", url: "https://www.arista.com/en/support/advisories-notices/security-advisory/24074-security-advisory-0140" };
const hardware7060 = { label: "Arista · 7060X4 Data Sheet", url: "https://www.arista.com/assets/data/pdf/Datasheets/7060X4-Datasheet.pdf" };
const frontPanel7060 = { label: "Arista · 7060X4 Front Panel", url: "https://www.arista.com/en/qsg-7060-series-1ru-gen3/7060-series-1ru-gen3-front-panel" };
const initial7060 = { label: "Arista · 7060X4 Initial Configuration", url: "https://www.arista.com/en/qsg-7060-series-1ru-gen3/7060-series-1ru-gen3-configuring-the-switch" };
const interface7060 = { label: "Arista · 7060X4 OSFP, QSFP-DD và SFP+", url: "https://www.arista.com/assets/data/pdf/Datasheets/7060X4-Series-Q_A.pdf" };
const hardware7280 = { label: "Arista · 7280R3 Data Sheet", url: "https://www.arista.com/assets/data/pdf/Datasheets/7280R3-Data-Sheet.pdf" };
const frontPanel7280 = { label: "Arista · 7280R3 Front Panel", url: "https://www.arista.com/en/qsg-7280r3-series/7280r3-series-front-panel" };
const initial7280 = { label: "Arista · 7280R3 Initial Configuration", url: "https://www.arista.com/en/qsg-7280r3-series/7280r3-series-configuring-the-switch" };
const interface7280 = { label: "Arista · 7280R3 Port Mapping", url: "https://www.arista.com/assets/data/pdf/Whitepapers/7280R3-Platform-Architecture-WP.pdf" };
const management = { label: "Arista · EOS Session Management", url: `${manual}/eos-session-management-commands` };
const system = { label: "Arista · EOS Switch Administration", url: `${manual}/eos-switch-administration-commands` };
const time = { label: "Arista · EOS System Clock and Time Protocols", url: `${manual}/eos-system-clock-and-time-protocols` };
const switching = { label: "Arista · EOS VLANs", url: `${manual}/eos-virtual-lans-vlans` };
const lacp = { label: "Arista · EOS Port Channels and LACP", url: `${manual}/eos-port-channels-and-lacp` };
const ethernet = { label: "Arista · EOS Ethernet Port Naming", url: `${manual}/eos-ethernet-ports` };
const eosSources = [management, system, time, switching, lacp];
const models7010 = ["DCS-7010TX-48", "DCS-7010TX-48C", "DCS-7010TX-48-DC", "DCS-7010TX-48C-DC"] as const;
const models7020 = ["DCS-7020TR-48", "DCS-7020TRA-48"] as const;
const limits7010 = { activeVlans: 1024, lagGroups: 52, lagMembers: 8 };
const limits7020 = { lagGroups: 54, lagMembers: 32 };

type CopperRackModel = typeof models7010[number] | typeof models7020[number];

function copperRackModel(sku: CopperRackModel): DeviceCatalogEntry {
  const tr7020 = models7020.some((model) => model === sku);
  const version = tr7020 ? eosVersion7020 : eosVersion;
  const ports = Array.from({ length: tr7020 ? 54 : 52 }, (_, index): Port => {
    const number = index + 1;
    const uplink = number > 48;
    const media = uplink ? (tr7020 ? "1/10 GbE SFP/SFP+" : "1/10/25 GbE SFP28")
      : (tr7020 ? "100/1000BASE-T RJ45" : "10/100/1000BASE-T RJ45");
    return {
      name: `Ethernet${number}`, label: String(number),
      role: uplink ? (tr7020 ? "Uplink SFP+" : "Uplink SFP28") : "Cổng dữ liệu RJ45",
      media,
      physical: true, vlan: true, lacp: true,
      verification: uplink ? "Cổng SFP một lane. Đối chiếu transceiver và tốc độ." : "Cổng đồng tích hợp trên mặt trước.",
    };
  });
  const sources = tr7020 ? [
    { ...release, label: `Arista · EOS ${version}` }, support7020, hardware7020, capacity7020, frontPanel7020, initial7020,
  ] : [release, hardware7010, frontPanel7010, initial7010];
  return {
    vendor: "arista", model: sku, os: "EOS", version, build: "",
    product: `Arista ${sku}`, ports, reservedNames: ["default", "all"],
    sources: [...sources, ethernet, ...eosSources],
  };
}

function model720xp(model: string, count: 24 | 48, multiGig?: "5G" | "10G"): DeviceCatalogEntry {
  const sku = `CCS-720XP-${model}`;
  const ports = Array.from({ length: count }, (_, index): Port => {
    const fasterBank = multiGig === "5G" && index >= count - 8;
    const media = multiGig === "10G" ? "100M/1/2.5/5/10 GbE RJ45"
      : fasterBank ? "100M/1/2.5/5 GbE RJ45" : multiGig ? "100M/1/2.5 GbE RJ45" : "10/100/1000BASE-T RJ45";
    const poe = multiGig === "10G" ? "PoE 90 W" : fasterBank ? "PoE 60 W" : "PoE+ 30 W";
    return {
      name: `Ethernet${index + 1}`, label: String(index + 1), role: multiGig ? "Downlink PoE" : "Downlink PoE+",
      media, physical: true, vlan: true, lacp: true,
      verification: `Cổng đồng tích hợp của 720XP · ${poe}. Đối chiếu show interfaces status.`,
    };
  });
  return {
    vendor: "arista", model: sku, os: "EOS", version: eosVersion, build: "",
    product: `Arista ${sku}`, ports, reservedNames: ["default", "all"],
    sources: [release, compatibility, hardware, frontPanel, datasheet720, initial, ...eosSources],
  };
}

const downlink7050 = {
  sfp: { media: "1/10 GbE SFP/SFP+", role: "Cổng dữ liệu SFP+" },
  copper: { media: "1/2.5/5/10 GbE RJ45", role: "Cổng dữ liệu RJ45" },
};

function model7050(sku: string, downlinks: number, qsfp: number, type?: keyof typeof downlink7050): DeviceCatalogEntry {
  const ports = sfpQsfpPorts("7050X3", downlinks, qsfp);
  return {
    vendor: "arista", model: sku, os: "EOS", version: eosVersion, build: "",
    product: `Arista ${sku}`, reservedNames: ["default", "all"],
    ports: type ? ports.map((port, index) => index >= downlinks ? port : {
      ...port, ...downlink7050[type], verification: "Cổng dữ liệu tích hợp của 7050X3. Đối chiếu show interfaces status.",
    }) : ports,
    sources: [release, compatibility, hardware7050, frontPanel7050, initial7050, interface7050, architecture7050, ethernet, ...eosSources],
  };
}

function sfpQsfpPorts(series: string, sfp: number, qsfp: number, lastOneGig = sfp): Port[] {
  return Array.from({ length: sfp + qsfp }, (_, index): Port => {
    const number = index + 1;
    const uplink = number > sfp;
    const oneGig = number <= lastOneGig;
    return {
      name: `Ethernet${number}${uplink ? "/1" : ""}`, label: String(number),
      role: uplink ? "Uplink QSFP28" : "Cổng dữ liệu SFP28",
      media: uplink ? "40/100 GbE QSFP28" : oneGig ? "1/10/25 GbE SFP28" : "10/25 GbE SFP28",
      physical: true, vlan: true, lacp: true,
      verification: uplink ? "Interface chính /1 khi QSFP28 chạy nguyên cổng." : `Cổng SFP28 tích hợp của ${series}.`,
    };
  });
}

function model7060(sku: "DCS-7060DX4-32" | "DCS-7060PX4-32", connector: "QSFP-DD" | "OSFP"): DeviceCatalogEntry {
  const ports = Array.from({ length: 34 }, (_, index): Port => {
    const number = index + 1;
    const uplink = number <= 32;
    return {
      name: `Ethernet${number}${uplink ? "/1" : ""}`, label: String(number),
      role: uplink ? `Uplink ${connector}` : "Cổng dữ liệu SFP+",
      media: uplink ? `400 GbE ${connector}` : "1/10 GbE SFP/SFP+",
      physical: true, vlan: true, lacp: true,
      verification: uplink ? "Interface chính /1 khi cổng chạy 400G nguyên cổng." : "Cổng SFP+ độc lập của 7060X4.",
    };
  });
  return {
    vendor: "arista", model: sku, os: "EOS", version: eosVersion, build: "",
    product: `Arista ${sku}`, ports, reservedNames: ["default", "all"],
    sources: [release, compatibility, hardware7060, frontPanel7060, initial7060, interface7060, ...eosSources],
  };
}

function model7280(sku: string, sfp: 40 | 48): DeviceCatalogEntry {
  return {
    vendor: "arista", model: sku, os: "EOS", version: eosVersion, build: "",
    product: `Arista ${sku}`, reservedNames: ["default", "all"],
    ports: sfpQsfpPorts("7280R3", sfp, sfp === 40 ? 6 : 8, sfp === 40 ? 36 : 48),
    sources: [release, compatibility, hardware7280, frontPanel7280, initial7280, interface7280, ethernet, ...eosSources],
  };
}

function block(title: string, lines: string[], file: Block["file"]): Block {
  return { title, cli: ["configure terminal", ...lines, "end", ""].join("\n"), file };
}

type Report = (key: string, message: string, line?: number) => void;

function rows(value: string | undefined, field: string, report: Report) {
  if (!value) return [];
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(value) || /\r(?!\n)/.test(value)) {
    report(field, "Chỉ nhập ký tự ASCII in được và mỗi mục trên một dòng.");
    return [];
  }
  return value.split(/\r?\n/).flatMap((line, index) => line.trim() ? [{
    line: index + 1, parts: line.trim().split(/[ \t]+/),
  }] : []);
}

function prepareNetwork(
  values: Record<string, string>, device: DeviceCatalogEntry, report: Report,
  limits?: { lagGroups: number; lagMembers: number; activeVlans?: number },
) {
  const configuredVlans = new Map<string, string>();
  const names = new Set(device.reservedNames);
  const networks: NonNullable<ReturnType<typeof parseCidr>>[] = [];
  const vlans: string[] = [];
  const interfaces: string[] = [];
  const activation = { physical: new Set<string>(), bundles: [] as string[], svis: [] as string[] };
  for (const { line, parts: [id, name, cidr, ...extra] } of rows(values.vlans, "vlans", report)) {
    const ip = cidr ? parseCidr(cidr) : undefined;
    if (!integerInRange(id, 2, 4094) || configuredVlans.has(id) || !name ||
      !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name) || names.has(name.toLowerCase()) || extra.length) {
      report("vlans", `Dòng ${line}: nhập VLAN ID 2–4094 và tên ASCII 1–32 ký tự. ID và tên phải duy nhất.`, line);
      continue;
    }
    if (cidr && (!ip || networks.some((other) => ip.first <= other.last && other.first <= ip.last))) {
      report("vlans", `Dòng ${line}: IPv4/CIDR của SVI không hợp lệ hoặc mạng bị chồng lấn.`, line);
      continue;
    }
    configuredVlans.set(id, name);
    names.add(name.toLowerCase());
    vlans.push(`vlan ${id}`, ` name ${name}`, " exit");
    if (ip) {
      networks.push(ip);
      activation.svis.push(`Vlan${id}`);
      interfaces.push(`interface Vlan${id}`, " shutdown", ` ip address ${cidr}`, " exit");
    }
  }
  if (limits?.activeVlans && configuredVlans.size >= limits.activeVlans) {
    report("vlans", `Tối đa ${limits.activeVlans - 1} VLAN mới, dành một mục cho VLAN 1.`);
  }

  function switchport([mode, native, allowed, ...extra]: string[]) {
    if (extra.length || !configuredVlans.has(native)) return;
    if (mode === "access" && allowed === undefined) {
      return [" switchport", " switchport mode access", ` switchport access vlan ${native}`];
    }
    if (mode !== "trunk" || !allowed) return;
    const members = allowed.split(",");
    if (!members.includes(native) || new Set(members).size !== members.length ||
      members.some((id) => !configuredVlans.has(id))) return;
    return [" switchport", " switchport mode trunk", ` switchport trunk native vlan ${native}`,
      ` switchport trunk allowed vlan ${members.sort((a, b) => Number(a) - Number(b)).join(",")}`];
  }

  const physical = new Map(device.ports.filter(({ lacp }) => lacp).map((port) => [port.name, port]));
  const groups = new Set<string>();
  for (const { line, parts: [id, mode, rawMembers, ...vlan] } of rows(values.lacp, "lacp", report)) {
    const members = rawMembers?.split(",") ?? [];
    const config = switchport(vlan);
    if (!integerInRange(id, 1, 2000) || groups.has(id) || !["active", "passive"].includes(mode) ||
      members.length < 2 || new Set(members).size !== members.length ||
      members.some((name) => !physical.has(name) || activation.physical.has(name)) || !config) {
      report("lacp", `Dòng ${line}: nhập Port-Channel 1–2000, active/passive, ít nhất hai cổng riêng và VLAN access hoặc trunk hợp lệ.`, line);
      continue;
    }
    if (limits && members.length > limits.lagMembers) {
      report("lacp", `Dòng ${line}: tối đa ${limits.lagMembers} cổng cho mỗi Port-Channel trên model đã chọn.`, line);
      continue;
    }
    if (new Set(members.map((name) => physical.get(name)?.role)).size !== 1) {
      report("lacp", `Dòng ${line}: chọn các cổng cùng loại media. Đối chiếu tốc độ thực tế và cấu hình ở đầu đối diện.`, line);
      continue;
    }
    groups.add(id);
    for (const name of members) activation.physical.add(name);
    const bundle = `Port-Channel${id}`;
    activation.bundles.push(bundle);
    interfaces.push(`interface ${bundle}`, " shutdown", ...config, " no port-channel lacp fallback", " exit");
    for (const name of members) {
      interfaces.push(`interface ${name}`, " switchport", ` channel-group ${id} mode ${mode}`, " exit");
    }
  }
  if (limits && groups.size > limits.lagGroups) {
    report("lacp", `Tối đa ${limits.lagGroups} Port-Channel trên model đã chọn.`);
  }

  const switchports = new Map(device.ports.filter(({ physical, vlan, cliNameVerified }) => physical && vlan && cliNameVerified !== false)
    .map(({ name }) => [name, name]));
  for (const { line, parts: [selection, ...vlan] } of rows(values.ports, "ports", report)) {
    const selected = resolvePortSelection(selection, switchports);
    if (typeof selected === "string") {
      report("ports", `Dòng ${line}: ${selected}`, line);
      continue;
    }
    const conflict = selected.names.find((name) => activation.physical.has(name));
    if (conflict) {
      report("ports", `Dòng ${line}: cổng ${conflict} đã gán ở dòng khác hoặc dùng trong LACP.`, line);
      continue;
    }
    const config = switchport(vlan);
    if (!config) {
      report("ports", `Dòng ${line}: chọn access hoặc trunk và dùng VLAN đã khai báo. Trunk cần native VLAN thuộc danh sách VLAN trunk.`, line);
      continue;
    }
    for (const name of selected.names) {
      activation.physical.add(name);
      interfaces.push(`interface ${name}`, ...config, " exit");
    }
  }

  const shutdown = [...activation.physical].flatMap((name) => [`interface ${name}`, " shutdown", " exit"]);
  return {
    lines: [...shutdown, ...vlans, ...interfaces], activation,
    switching: {
      vlans: [...configuredVlans].map(([id, name]) => ({ id, name })),
      usedPorts: activation.physical,
      lag: { groups, minId: 1, maxId: 2000, maxMembers: limits?.lagMembers, maxGroups: limits?.lagGroups, memberGrouping: "role" as const },
    },
  };
}

const fields: PlatformAdapter["fields"] = [
  { key: "dns", label: "Máy chủ DNS", hint: "Một hoặc hai IPv4 unicast trong default VRF, cách nhau bằng khoảng trắng." },
  { key: "ntp", label: "Máy chủ NTP", hint: "Một hoặc hai IPv4 unicast trong default VRF, cách nhau bằng khoảng trắng." },
  { key: "vlans", label: "VLAN và SVI", hint: "Mỗi dòng nhập VLAN ID, tên, IPv4/CIDR tùy chọn. Ví dụ 20 USERS 192.0.2.1/24.", multiline: true, section: "interfaces" },
  { key: "ports", label: "Cổng access hoặc trunk", hint: "Nhập cổng hoặc dải, ví dụ Ethernet1-4 access 20 hoặc Ethernet3 trunk 20 20,30. VLAN native phải có trong danh sách VLAN trunk.", multiline: true, section: "interfaces" },
  { key: "lacp", label: "Nhóm LACP", hint: "Ví dụ 10 active Ethernet1,Ethernet2 trunk 20 20,30 hoặc 10 active Ethernet1,Ethernet2 access 20.", multiline: true, section: "interfaces" },
  { key: "factoryReviewed", label: "Xác nhận cổng Arista", hint: "Đối chiếu tên cổng, show port-channel limits, VLAN nội bộ và ZTP theo checklist.",
    options: [{ value: "yes", label: "Đã kiểm tra switch mới độc lập, cổng xuất xưởng và VLAN sẵn sàng" }], section: "interfaces" },
];

export const arista: PlatformAdapter = {
  devices: [model720xp("24Y6", 24), model720xp("48Y6", 48), model7050("DCS-7050SX3-24YC4C-S", 24, 4), model7050("DCS-7050SX3-48YC8C", 48, 8),
    model7060("DCS-7060DX4-32", "QSFP-DD"), model7060("DCS-7060PX4-32", "OSFP"),
    model7280("DCS-7280SR3-40YC6", 40), model7280("DCS-7280SR3-48YC8", 48), model7280("DCS-7280SR3K-48YC8", 48),
    model720xp("24ZY4", 24, "5G"), model720xp("48ZC2", 48, "5G"), model720xp("48TXH-2C-S", 48, "10G"),
    model7050("DCS-7050SX3-48C8", 48, 8, "sfp"), model7050("DCS-7050SX3-48C8C", 48, 8, "sfp"),
    model7050("DCS-7050SX3-48YC8", 48, 8), model7050("DCS-7050SX3-48YC12", 48, 12), model7050("DCS-7050TX3-48C8", 48, 8, "copper"),
    ...[...models7010, ...models7020].map(copperRackModel)],
  fields,
  fieldsForDevice(device) {
    const [first, second] = device.ports.filter(({ physical, vlan, cliNameVerified }) => physical && vlan && cliNameVerified !== false);
    if (!first || !second) return fields;
    const last = first.name.includes("/") ? second.name : second.name.match(/\d+$/)?.[0];
    return fields.map((field) => field.key === "ports" ? { ...field,
      hint: `Nhập cổng hoặc dải, ví dụ ${first.name}-${last ?? second.name} access 20 hoặc ${first.name} trunk 20 20,30. VLAN native phải có trong danh sách VLAN trunk.`,
    } : field);
  },
  generate(input, device) {
    const tx7010 = models7010.some((model) => model === device.model);
    const tr7020 = models7020.some((model) => model === device.model);
    const x4 = device.model === "DCS-7060DX4-32" || device.model === "DCS-7060PX4-32";
    const tx3 = device.model === "DCS-7050TX3-48C8";
    const x3 = tx3 || device.model.startsWith("DCS-7050SX3-");
    const r3 = device.model.startsWith("DCS-7280SR3");
    const optical = tx7010 || tr7020 || x3 || x4 || r3;
    const multiGig = device.ports.some(({ media }) => media.startsWith("100M/1/2.5"));
    const bootstrap = tx7010 ? initial7010 : tr7020 ? initial7020 : r3 ? initial7280 : x4 ? initial7060 : x3 ? initial7050 : initial;
    const values = input.platform ?? {};
    const issues: Issue[] = [];
    const report: Report = (key, message, line) => {
      issues.push({ path: `platform.${key}`, message, severity: "error", section: "interfaces", ...(line === undefined ? {} : { line }) });
    };
    const controls: BaselineItem[] = [];
    const control = (id: string, label: string, value: string, evidence: string, url: string, status: BaselineItem["status"] = "emit") => {
      controls.push({ id, code: `EOS-${String(controls.length + 1).padStart(2, "0")}`, label, value, group: "EOS",
        source: "Baseline đề xuất", status, criterion: value, evidence, url });
    };
    const hostnameValid = validHostname(input.device.hostname);
    const baseline = [
      `hostname ${input.device.hostname}`,
      "management telnet", " shutdown", " exit",
      "management api http-commands", " shutdown", " exit",
      "logging buffered informational",
      "no ntp serve all",
    ];
    control("hostname", "Hostname", "Đặt hostname theo hồ sơ thiết bị", "Đối chiếu show hostname.", system.url, hostnameValid ? "emit" : "missing");
    control("remote", "Quản trị từ xa", "Tắt Telnet và eAPI HTTP commands", "Đối chiếu hai mục management trong show running-config all.", management.url);
    control("syslog", "Nhật ký cục bộ", "Ghi log sự kiện ở mức informational", "Kiểm tra show logging.", system.url);
    control("ntp-server", "Dịch vụ NTP", "Tắt NTP server toàn cục trên switch mới", "Đối chiếu show running-config all và kiểm tra cấu hình NTP riêng trên các interface nếu có.", time.url);
    for (const [key, command, check] of [["dns", "ip name-server", "show ip name-server"], ["ntp", "ntp server", "show ntp associations"]] as const) {
      if (!values[key]?.trim()) continue;
      const addresses = values[key].trim().split(/[ ,\t]+/);
      if (addresses.length > 2 || new Set(addresses).size !== addresses.length || addresses.some((ip) => !isUnicastIpv4(ip))) {
        issues.push({ path: `platform.${key}`, message: "Nhập tối đa hai địa chỉ IPv4 unicast khác nhau.",
          severity: "error", section: "baseline" });
        continue;
      }
      baseline.push(...addresses.map((ip) => `${command} ${ip}`));
      const label = key.toUpperCase();
      control(key, label, `Máy chủ ${label} trong default VRF theo hồ sơ thiết bị`, `Kiểm tra ${check}.`, key === "ntp" ? time.url : system.url);
    }
    control("provision", "Console, SSH và ZTP", "Hoàn tất bootstrap, tài khoản quản trị và mạng quản trị theo thiết kế",
      "Đối chiếu đường vào console, tài khoản đã duyệt và trạng thái ZTP trước khi nạp CLI.", bootstrap.url, "manual");

    if ([values.vlans, values.ports, values.lacp].some((value) => value?.trim()) && values.factoryReviewed !== "yes") {
      report("factoryReviewed", "Xác nhận switch mới đã bootstrap, cổng mặc định chưa gán Port-Channel, VLAN và Port-Channel dự kiến còn trống, cáp dữ liệu chưa nối.");
    }
    const { lines, activation, switching } = prepareNetwork(values, device, report, tx7010 ? limits7010 : tr7020 ? limits7020 : undefined);
    const blocks = hostnameValid ? [block("Arista EOS · Baseline", baseline, "01-baseline.cli")] : [];
    const checks = [
      "Dùng console trên switch mới. Nếu không sử dụng ZTP, hoàn tất zerotouch cancel theo quy trình Arista trước khi nạp CLI. Lệnh này khởi động lại thiết bị.",
      "Trước khi áp dụng baseline, xác nhận luồng bootstrap qua HTTPS, CloudVision và công cụ quản trị không cần eAPI HTTP/HTTPS trên switch.",
      "Đối chiếu cấu hình xuất xưởng, tên cổng, VLAN đang dùng và VLAN nội bộ. Kiểm tra STP, quản trị ngoài băng và trạng thái IP routing theo thiết kế.",
      "EOS configure terminal cập nhật running-config ngay. Dùng show port-channel limits để đối chiếu nhóm cổng và số member. Trước khi kích hoạt, xác nhận các member cùng tốc độ, MTU và ít nhất một đầu LACP active.",
      tx7010
        ? "Phạm vi gồm RJ45 Ethernet1–48 và uplink SFP28 Ethernet49–52. Đối chiếu transceiver, tốc độ và FEC theo thiết kế. Cấu hình riêng cổng quản trị, MLAG, VRF và định tuyến."
        : tr7020
        ? "Phạm vi gồm RJ45 Ethernet1–48 và uplink SFP+ Ethernet49–54. Đối chiếu transceiver và tốc độ theo thiết kế. Cấu hình riêng cổng quản trị, MLAG, VRF và định tuyến."
        : x4
        ? "Đối chiếu transceiver, tốc độ và FEC. Cổng 1–32 phải ở chế độ 400G nguyên cổng với tên /1. Cổng SFP+ 33–34 dùng tên Ethernet33–Ethernet34. Breakout, MLAG, VRF và định tuyến cần cấu hình riêng."
        : x3 || r3 ? "Đối chiếu tốc độ, FEC và chế độ cổng hiện tại theo catalog. Cổng QSFP28 phải chạy 40/100G nguyên cổng với tên /1. Breakout, QSA, MLAG, VRF và định tuyến cần cấu hình riêng."
        : "Phạm vi wizard là cổng RJ45 downlink standalone. Xử lý SFP28, MLAG, VRF, định tuyến và các cổng đã có cấu hình theo thiết kế riêng.",
    ];
    if (tx7010) checks.push(`Đối chiếu giới hạn ${limits7010.lagMembers} cổng mỗi Port-Channel, ${limits7010.lagGroups} nhóm và ${limits7010.activeVlans} VLAN hoạt động, tính cả VLAN 1.`);
    if (tr7020) checks.push(`Đối chiếu model, EOS ${eosVersion7020} và giới hạn Port-Channel thực tế. Profile cho phép tối đa ${limits7020.lagMembers} member mỗi nhóm theo tài liệu 7020TR/TRA.`);
    if (tx3) checks.push("Kiểm tra tốc độ đã thương lượng của RJ45 qua show interfaces status và đối chiếu cáp với tốc độ thiết kế.");
    if (device.model === "DCS-7050SX3-48YC12") {
      checks.push("Đối chiếu các nhóm bốn cổng SFP28 trong dải 1–48. Mỗi nhóm chạy 25G hoặc dùng 1/10G theo tài liệu Arista.");
    }
    if (device.model === "DCS-7280SR3-40YC6") {
      checks.push("Cổng SFP28 37–40 chỉ hỗ trợ 10/25G. Dùng QSFP28 ở 40/100G nguyên cổng và kiểm tra hai cổng trong mỗi cặp lẻ/chẵn 41–46 trước khi áp dụng.");
    }
    if (multiGig) checks.push("Đối chiếu tốc độ thương lượng của từng cổng RJ45 qua show interfaces status, nhất là khi ghép hai nhóm cổng có tốc độ tối đa khác nhau. Kiểm tra ngân sách PoE theo thiết kế.");
    if (hostnameValid && lines.length && !issues.some(({ section }) => section === "interfaces")) {
      blocks.push(block("Arista EOS · VLAN, cổng, LACP và SVI", lines, "02-interfaces.cli"));
      const selected = [...activation.physical, ...activation.bundles, ...activation.svis];
      if (selected.length) {
        checks.push(`Khi sẵn sàng và có xác nhận, vào từng interface sau để chạy no shutdown theo thứ tự: ${selected.join(", ")}.`);
      }
      checks.push("Kiểm tra show interfaces status, show port-channel summary, show lacp neighbor, show spanning-tree và show ip interface brief sau khi kích hoạt.");
    }
    return { issues, blocks, controls, checks, switching, preflight: [
      "show version", "show inventory", "show interfaces status", "show running-config", "show vlan", "show vlan internal usage",
      ...(optical ? ["show interfaces hardware", "show interfaces transceiver"] : []),
      "show port-channel limits", "show port-channel summary", "show spanning-tree", "show ip interface brief",
    ] };
  },
};
