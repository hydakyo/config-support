import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, ProjectInput, Source } from "../model.ts";
import type { PlatformAdapter, PlatformField, PlatformOutput } from "../platform.ts";
import { catalyst1000SimDevice } from "../catalyst1000Catalog.ts";
import { catalystNativeReviewKey, catalystUplinkFields, invalidCatalystUplinkFields, observedCatalystUplinks, requiredCatalystUplinks, unmatchedCatalystUplinks,
  withCatalystUplinks } from "../catalystUplinks.ts";
import { portNameMap, resolvePortSelection } from "../portRange.ts";
import { stackPortsResolver, stackwiseDevice } from "../stackwiseCatalog.ts";
import { stackwiseVirtualPortsResolver, svlMaxUserPortChannel, svlReservedVlan } from "../stackwiseVirtualCatalog.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname, type ParsedAddress } from "../validator.ts";

const hardware = {
  "1000": "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst1000/hardware/installation/24_48_port_hig/b_c1000_24_48_hig/product_overview.html",
  "9200": "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9200/hardware/install/b-c9200-hig/product_overview.html",
  "9300": "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/hardware/install/b_c9300_hig/Product-overview.html",
  "9500": "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9500/hardware/install/b_catalyst_9500_hig/9500_product-overview.html",
};
const compactC1000Hardware = "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst1000/hardware/installation/8_16_port_hig/b_c1000_8_16_hig/product_overview.html";
const c9200cxHardware = "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9200/hardware/install/b-c9200cx-hig/b-c9200cx-product-overview.html";
const c9200DataSheet = "https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9200-series-switches/nb-06-cat9200-ser-data-sheet-cte-en.html";
const c9300DataSheet = "https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9300-series-switches/nb-06-cat9300-ser-data-sheet-cte-en.html";
const c9300Architecture = "https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9300-series-switches/nb-06-cat9300-architecture-cte-en.html";
const c9300xCopperFrontPanels = "https://www.cisco.com/c/dam/m/cs_cz/training-events/webinars/tech-club-webinars/techclub-catalyst-9000-switching-update-may23.pdf";
const c9500xHardware = "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9500/hardware/install/b-c9500x-hig/9500x_product-overview.html";
const c9500xPortGroups = "https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9600-series-switches/222066-understand-port-group-restrictions-on-c9.html";
const c9500Routing = "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9500/software/release/17-18/configuration_guide/rtng/b_1718_rtng_9500_cg/configuring_ip_unicast_routing.html";
const catalystRecommendedReleases = "https://www.cisco.com/c/en/us/support/docs/switches/catalyst-9300-series-switches/214814-recommended-releases-for-catalyst-9200-9.html";
const c9200Releases = [
  { family: "9200", version: "17.15.6", minor: "15", maxGroup: 48, maxStp: 128 },
  { family: "9200", version: "17.18.4", minor: "18", maxGroup: 48, maxStp: 128 },
  { family: "9200", version: "17.18.5", minor: "18", maxGroup: 48, maxStp: 128 },
] as const;
const c9300RecommendedReleases = [
  { family: "9300", version: "17.15.6", minor: "15", maxGroup: 128, maxStp: 300 },
  { family: "9300", version: "17.18.4", minor: "18", maxGroup: 128, maxStp: 300 },
] as const;
const c1000Base = "https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst1000/software/releases/15_2_7_e";
const c1000Guide = (path: string) => `${c1000Base}/configuration_guides/${path}.html`;
const c1000Stacking = c1000Guide("stacking/b_1527e_single_ip_management_c1000_cg");
const c1000Interfaces = c1000Guide("int_hw/b_1527e_int_and_hw_c1000_cg/configuring_interface_characteristics");
const c1000Lifecycle = "https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-1000-series-switches/catalyst-1000-series-switches-eol.html";
const releases = [
  ...c9300RecommendedReleases,
  { family: "9300", version: "17.18.5", minor: "18", maxGroup: 128, maxStp: 300 },
  ...c9200Releases,
  { family: "9500", version: "17.18.5", minor: "18", maxGroup: 128, maxStp: 1000 },
  ...["15.2(7)E14", "15.2(7)E13", "15.2(7)E12"].map((version) =>
    ({ family: "1000", version, minor: "7", maxGroup: 6, maxStp: 64 }) as const),
] as const;

function references({ family, minor, version }: (typeof releases)[number], model: string, compact: boolean) {
  const base = `https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst${family}/software/release/17-${minor}`;
  const guide = (section: string, name: string, page: string) =>
    `${base}/configuration_guide/${section}/b_17${minor}_${name}_${family}_cg/${page}.html`;
  const system = (page: string) => guide("sys_mgmt", "sys_mgmt", page);
  const vlan = (page: string) => guide("vlan", "vlan", page);
  const layer2 = (page: string) => guide("lyr2", "lyr2", page);
  const docs = family === "1000" ? {
    releases: `${c1000Base}/release_notes/ol_15_2_7_e_c1000.html`,
    hardware: compact ? compactC1000Hardware : hardware[family],
    interfaces: `${c1000Base}/command_reference/b_1527e_1000_cr/vlan_commands.html`,
    management: c1000Guide("sys_mgmt/b_1527e_sys_mgmt_c1000_cg/m_sm_swadmin_cg"),
    logs: c1000Guide("sys_mgmt/b_1527e_sys_mgmt_c1000_cg/configuring_system_message_logs"),
    vty: c1000Guide("sec/b_1527e_security_c1000_cg/control_switch_access_passwds"),
    ssh: c1000Guide("sec/b_1527e_security_c1000_cg/secure_shell_v2"),
    http: c1000Guide("sec/b_1527e_security_c1000_cg/configuring_web_auth"),
    vtp: c1000Guide("vlan/b_1527e_vlan_c1000_cg/configuring_vtp"),
    vlans: c1000Guide("vlan/b_1527e_vlan_c1000_cg/configuring_vlan"),
    trunks: c1000Guide("vlan/b_1527e_vlan_c1000_cg/configuring_vlan_trunks"),
    etherchannel: c1000Guide("lyr2/b_1527e_layer2_c1000_cg/configuring_etherchannels"),
    stp: c1000Guide("lyr2/b_1527e_layer2_c1000_cg/configuring_spanning_tree_protocol"),
  } : {
    releases: `${base}/release_notes/ol-17-${minor}-${family}.html`,
    hardware: model.startsWith("C9200CX-") ? c9200cxHardware : model.startsWith("C9500X-") ? c9500xHardware : hardware[family],
    interfaces: guide("int_hw", "int_and_hw", "configuring_interface_characteristics"),
    management: system("administering_the_device"),
    logs: system("configuring_system_message_logs"),
    vty: system("line_auto_consolidation"),
    ssh: guide("sec", "sec", "secure_shell_version_2_support"),
    http: "https://www.cisco.com/c/en/us/td/docs/ios-xml/ios/https/configuration/xe-17/https-xe-17-book/HTTPS--HTTP_Server_and_Client_with_SSL_3-0.html",
    vtp: vlan("configuring_vtp"),
    vlans: vlan("configuring_vlans"),
    trunks: vlan("configuring_vlan_trunks"),
    etherchannel: layer2("configuring_etherchannels"),
    stp: layer2("configuring_spanning_tree_protocol"),
  };
  const sources: Source[] = [
    { label: `Cisco · Release Notes ${family === "1000" ? "IOS" : "IOS XE"} ${version} và PID được hỗ trợ`, url: docs.releases },
    { label: `Cisco · Cổng vật lý Catalyst ${family}`, url: docs.hardware },
    ...(model.startsWith("C9200CX-") ? [{ label: "Cisco · Phần cứng và uplink Catalyst 9200CX", url: c9200DataSheet }] : []),
    ...(model.startsWith("C9200L-") ? [
      { label: "Cisco · Tốc độ uplink và StackWise-80 Catalyst 9200L", url: c9200DataSheet },
      { label: "Cisco · IOS XE khuyến nghị cho Catalyst 9200L", url: catalystRecommendedReleases },
    ] : []),
    ...(family === "1000" ? [
      { label: "Cisco · Đánh số cổng và cổng combo", url: c1000Interfaces },
      { label: "Cisco · Single IP Management trên SKU Gigabit", url: c1000Stacking },
      { label: "Cisco · Vòng đời Catalyst 1000", url: c1000Lifecycle },
    ] : []),
    ...(model.startsWith("C9300L-") ? [
      { label: "Cisco · Tốc độ uplink và StackWise-320 Catalyst 9300L", url: c9300DataSheet },
      { label: "Cisco · IOS XE khuyến nghị cho Catalyst 9300L", url: catalystRecommendedReleases },
    ] : []),
    ...(model.startsWith("C9300X-") ? [
      { label: "Cisco · Downlink tích hợp và module uplink Catalyst 9300X", url: c9300DataSheet },
      { label: "Cisco · IOS XE khuyến nghị cho Catalyst 9300X", url: catalystRecommendedReleases },
    ] : []),
    ...(/^C9300X-(?:24HX|48HX|48TX)$/.test(model) ? [
      { label: "Cisco · Đánh số downlink và sơ đồ cổng đồng Catalyst 9300X", url: c9300Architecture },
      { label: "Cisco · Mặt trước các SKU Catalyst 9300X Multigigabit", url: c9300xCopperFrontPanels },
    ] : []),
    ...(model === "C9500X-60L4D" ? [{ label: "Cisco · Nhóm cổng SFP56 và tốc độ Catalyst 9500X", url: c9500xPortGroups }] : []),
    ...(defaultSviRouting(model) ? [{ label: "Cisco · Định tuyến IPv4 mặc định trên Catalyst 9500 High Performance", url: c9500Routing }] : []),
    { label: "Cisco · Interface và SVI", url: docs.interfaces },
    { label: "Cisco · NTP và DNS", url: docs.management },
    { label: "Cisco · System logging", url: docs.logs },
    { label: "Cisco · Line VTY", url: docs.vty },
    { label: "Cisco · SSHv2", url: docs.ssh },
    { label: "Cisco · HTTP/HTTPS", url: docs.http },
    { label: "Cisco · VTP", url: docs.vtp },
    { label: "Cisco · VLAN", url: docs.vlans },
    { label: "Cisco · 802.1Q trunk", url: docs.trunks },
    { label: "Cisco · EtherChannel", url: docs.etherchannel },
    { label: "Cisco · Spanning Tree", url: docs.stp },
  ];
  return { docs, sources };
}

interface PortRange {
  count: number;
  prefix: string;
  media: string;
  role: "Downlink" | "Uplink";
  first?: number;
}

function portsIn(range: PortRange): Port[] {
  const { count, prefix, media, role, first = 1 } = range;
  return Array.from({ length: count }, (_, index) => ({
    name: `${prefix}${first + index}`,
    label: `${role === "Uplink" ? media.split(" ").at(-1) + " " : ""}${first + index}`,
    ...(role === "Uplink" && first > 1 ? { frontPanelNumber: String(first + index) } : {}),
    media, role, physical: true, vlan: true, lacp: true,
    verification: "Cổng tích hợp · switch number 1 · đối chiếu module và tốc độ thực tế",
  }));
}

const copper = (count: number, power?: "PoE+" | "UPOE"): PortRange =>
  ({ count, prefix: "Gi1/0/", media: power ? `10/100/1000 RJ45 · ${power}` : "10/100/1000 RJ45", role: "Downlink" });
const c9300xCopper = (count: number, power?: "UPOE+"): PortRange => ({
  count, prefix: "Te1/0/", media: power ? `100 Mbps / 1/2.5/5/10 Gbps RJ45 · ${power}` : "100 Mbps / 1/2.5/5/10 Gbps RJ45", role: "Downlink",
});
const fixedSfp: PortRange = { count: 4, prefix: "Gi1/1/", media: "1 Gbps SFP", role: "Uplink" };
const fixedSfpPlus: PortRange = { count: 4, prefix: "Te1/1/", media: "1/10 Gbps SFP+", role: "Uplink" };

const c1000FeUplinks: Port[] = ["1 Gbps RJ45/SFP combo", "1 Gbps SFP"].flatMap((media, index) =>
  [1, 2].map((number) => ({
    name: `uplink-${index + 1}-${number}`, label: `${media} ${number}`, media, role: "Uplink",
    physical: false, vlan: false, lacp: false, cliNameVerified: false as const,
    verification: "Cisco Hardware Installation Guide · số cổng theo SKU",
    note: "Đối chiếu tên CLI và loại uplink bằng show interfaces status trên thiết bị.",
  })));

const c9200cxUplinks: Port[] = ["1 Gbps RJ45", "10 Gbps SFP+"].flatMap((media, index) =>
  [1, 2].map((number) => ({
    name: `uplink-${index + 1}-${number}`, label: `${media} ${number}`, media, role: "Uplink",
    physical: false, vlan: false, lacp: false, cliNameVerified: false as const,
    verification: "Cisco Hardware Guide và datasheet xác nhận số cổng vật lý",
    note: "Đối chiếu tên CLI trên thiết bị trước khi cấu hình uplink.",
  })));

const layouts = {
  "1000": [
    ...[8, 16].flatMap((count) =>
      (count === 8 ? ["T", "T-E", "P", "P-E", "FP", "FP-E"] : ["T", "T-E", "P", "P-E", "FP"]).map((suffix) => ({
        model: `C1000-${count}${suffix}-2G-L`, compact: true,
        ranges: [copper(count, suffix.startsWith("T") ? undefined : "PoE+"), { ...fixedSfp, count: 2, first: count + 1, prefix: "Gi1/0/",
          media: count === 8 ? "1 Gbps RJ45/SFP combo" : "1 Gbps SFP" }],
      }))),
    ...[24, 48].flatMap((count) => ["T", "P", "FP"].flatMap((suffix) => [
      { model: `C1000-${count}${suffix}-4G-L`, ranges: [copper(count, suffix === "T" ? undefined : "PoE+"), { ...fixedSfp, first: count + 1, prefix: "Gi1/0/" }] },
      { model: `C1000-${count}${suffix}-4X-L`, ranges: [copper(count, suffix === "T" ? undefined : "PoE+"), { ...fixedSfpPlus, prefix: "Te1/0/", media: "10 Gbps SFP+" }] },
    ])),
    ...[24, 48].flatMap((count) => ["T", "P"].map((suffix) => ({
      model: `C1000FE-${count}${suffix}-4G-L`,
      ranges: [{ count, prefix: "Fa1/0/", media: suffix === "P" ? "10/100 RJ45 · PoE+" : "10/100 RJ45", role: "Downlink" as const }],
    }))),
  ],
  "9200": [
    ...c9200Releases.flatMap(({ version }) => [24, 48].flatMap((count) => [
      { model: `C9200L-${count}T-4G`, version, ranges: [copper(count), fixedSfp] },
      { model: `C9200L-${count}T-4X`, version, ranges: [copper(count), fixedSfpPlus] },
      { model: `C9200L-${count}P-4G`, version, ranges: [copper(count, "PoE+"), fixedSfp] },
      { model: `C9200L-${count}P-4X`, version, ranges: [copper(count, "PoE+"), fixedSfpPlus] },
    ])),
    ...[24, 48].flatMap((count) => c9200Releases.flatMap(({ version }) => [
      { model: `C9200-${count}T`, version, ranges: [copper(count)] },
      { model: `C9200-${count}P`, version, ranges: [copper(count, "PoE+")] },
    ])),
    ...[8, 12].map((count) => ({ model: `C9200CX-${count}P-2X2G`, version: "17.18.5", ranges: [copper(count, "PoE+")] })),
  ],
  "9300": [
    ...[24, 48].map((count) => ({ model: `C9300-${count}T`, ranges: [copper(count)] })),
    ...c9300RecommendedReleases.flatMap(({ version }) => [
      ...[24, 48].flatMap((count) => [
        { model: `C9300L-${count}T-4G`, version, ranges: [copper(count), fixedSfp] },
        { model: `C9300L-${count}T-4X`, version, ranges: [copper(count), fixedSfpPlus] },
        { model: `C9300L-${count}P-4G`, version, ranges: [copper(count, "PoE+"), fixedSfp] },
        { model: `C9300L-${count}P-4X`, version, ranges: [copper(count, "PoE+"), fixedSfpPlus] },
      ]),
      { model: "C9300L-48PF-4G", version, ranges: [copper(48, "PoE+"), fixedSfp] },
      { model: "C9300L-48PF-4X", version, ranges: [copper(48, "PoE+"), fixedSfpPlus] },
      ...[12, 24].map((count) => ({ model: `C9300X-${count}Y`, version,
        ranges: [{ count, prefix: "Twe1/0/", media: "1/10/25 Gbps SFP28", role: "Downlink" as const }] })),
      { model: "C9300X-24HX", version, ranges: [c9300xCopper(24, "UPOE+")] },
      { model: "C9300X-48HX", version, ranges: [c9300xCopper(48, "UPOE+")] },
      { model: "C9300X-48TX", version, ranges: [c9300xCopper(48)] },
    ]),
    { model: "C9300L-24T-4X", version: "17.18.5", ranges: [copper(24), fixedSfpPlus] },
    { model: "C9300L-48T-4G", version: "17.18.5", ranges: [copper(48), fixedSfp] },
    { model: "C9300-24P", version: "17.18.5", ranges: [copper(24, "PoE+")] },
    { model: "C9300-48P", version: "17.18.5", ranges: [copper(48, "PoE+")] },
    { model: "C9300-48U", version: "17.18.5", ranges: [copper(48, "UPOE")] },
  ],
  "9500": [
    ...[24, 48].map((count): { model: string; ranges: PortRange[] } => ({
      model: `C9500-${count}Y4C`,
      ranges: [
        { count, prefix: "Twe1/0/", media: "1/10/25 Gbps SFP28", role: "Downlink" },
        { count: 4, first: count + 1, prefix: "Hu1/0/", media: "40/100 Gbps QSFP28", role: "Uplink" },
      ],
    })),
    { model: "C9500X-28C8D", version: "17.18.5", ranges: [
      { count: 14, prefix: "Hu1/0/", media: "40/100 Gbps QSFP28", role: "Downlink" },
      { count: 8, first: 15, prefix: "Fou1/0/", media: "40/100/400 Gbps QSFP-DD", role: "Uplink" },
      { count: 14, first: 23, prefix: "Hu1/0/", media: "40/100 Gbps QSFP28", role: "Downlink" },
    ] },
    { model: "C9500X-60L4D", version: "17.18.5", ranges: [
      { count: 30, prefix: "Fif1/0/", media: "10/25/50 Gbps SFP56", role: "Downlink" },
      { count: 4, first: 31, prefix: "Fou1/0/", media: "40/100/400 Gbps QSFP-DD", role: "Uplink" },
      { count: 30, first: 35, prefix: "Fif1/0/", media: "10/25/50 Gbps SFP56", role: "Downlink" },
    ] },
  ],
} satisfies Record<keyof typeof hardware, { model: string; version?: string; compact?: boolean; ranges: PortRange[] }[]>;

const variants = releases.flatMap((release) => {
  const { family, version } = release;
  return layouts[family].filter((layout) => !("version" in layout) || layout.version === version).map((layout) => {
    const { model, ranges } = layout;
    const isC9200cx = model.startsWith("C9200CX-");
    const isC1000Fe = model.startsWith("C1000FE-");
    const isC9500x = model.startsWith("C9500X-");
    const { docs, sources } = references(release, model, "compact" in layout && layout.compact === true);
    const device: DeviceCatalogEntry = {
      vendor: "cisco", os: family === "1000" ? "IOS" : "IOS XE", model, version, build: "", product: `Catalyst ${model}`,
      ports: [...ranges.flatMap(portsIn), ...(isC9200cx ? c9200cxUplinks : []), ...(isC1000Fe ? c1000FeUplinks : [])],
      reservedNames: [], sources,
    };
    return { ...release, maxStp: isC9500x ? 4000 : release.maxStp, device, docs, isC9200cx, isC1000Fe, isC9500x,
      portSummary: ranges.map(({ count, media }) => `${count} cổng ${media}`).join(" và ") };
  });
});
type Variant = (typeof variants)[number];

type SwitchportMode =
  | { kind: "access"; vlan: string }
  | { kind: "trunk"; vlans: string[]; native: string };
type Report = (field: string, message: string, line?: number) => void;

function cliBlock(title: string, lines: string[], file?: Block["file"]): Block {
  return { title, file, cli: ["configure terminal", ...lines, "end", ""].join("\n") };
}

function validVlan(value: string): boolean {
  return integerInRange(value, 2, 4094) && !(Number(value) >= 1002 && Number(value) <= 1005);
}

function ascending(values: string[]): string[] {
  return [...values].sort((first, second) => Number(first) - Number(second));
}

function parseSwitchport(mode: string, vlanSpec: string, native: string, declared: Set<string>): SwitchportMode | undefined {
  if (mode === "access" && native === "" && declared.has(vlanSpec)) {
    return { kind: "access", vlan: vlanSpec };
  }
  if (mode === "trunk") {
    const vlans = vlanSpec.split("+");
    if (vlans.every((id) => declared.has(id)) && new Set(vlans).size === vlans.length && vlans.includes(native)) {
      return { kind: "trunk", vlans: ascending(vlans), native };
    }
  }
}

function switchportCommands(mode: SwitchportMode, setMembershipFirst: boolean): string[] {
  const modeCommand = ` switchport mode ${mode.kind}`;
  const membership = mode.kind === "access" ? [` switchport access vlan ${mode.vlan}`]
    : [` switchport trunk native vlan ${mode.native}`, ` switchport trunk allowed vlan ${mode.vlans.join(",")}`];
  return [" switchport", ...(setMembershipFirst ? [...membership, modeCommand] : [modeCommand, ...membership])];
}

function parseRows(raw: string, field: string, report: Report): { row: number; parts: string[] }[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  if (/[\x00-\x09\x0B-\x1F\x7F-\uFFFF]/.test(lines.join("\n"))) {
    report(field, "Chỉ dùng ký tự ASCII in được và mỗi mục trên một dòng.");
    return [];
  }
  return lines.flatMap((line, index) =>
    line.trim() ? [{ row: index + 1, parts: line.split(",").map((part) => part.trim()) }] : [],
  );
}

function descriptionValid(value: string): boolean {
  return /^[A-Za-z0-9_. -]{0,64}$/.test(value);
}

type CiscoTopology = true | "single-ip" | "stackwise-virtual";

function defaultSviRouting(model: string): boolean {
  return model === "C9500-24Y4C" || model === "C9500-48Y4C";
}

function renderNetwork(input: Record<string, string>, variant: Variant, report: Report, topology?: CiscoTopology) {
  const virtual = topology === "stackwise-virtual";
  const stacked = Boolean(topology);
  const singleIp = topology === "single-ip";
  const maxGroup = virtual ? svlMaxUserPortChannel : variant.maxGroup;
  const setMembershipFirst = variant.family === "1000";
  const vlans = new Map<string, { name: string; address?: ParsedAddress }>();
  const names = new Set(["default", "fddi-default", "token-ring-default", "fddinet-default", "trnet-default"]);
  for (const { row, parts } of parseRows(input.vlans ?? "", "vlans", report)) {
    const [id, name = "", cidr = ""] = parts;
    const address = parseCidr(cidr);
    if (virtual && !variant.isC9500x && id === svlReservedVlan) {
      report("vlans", `Dòng ${row}: VLAN ${svlReservedVlan} dành riêng cho StackWise Virtual.`, row);
    } else if (variant.isC1000Fe && validVlan(id) && Number(id) > 1001) {
      report("vlans", `Dòng ${row}: profile C1000FE hỗ trợ VLAN ID 2–1001.`, row);
    } else if (parts.length > 3 || !validVlan(id) || !/^[A-Za-z0-9_.-]{1,32}$/.test(name) || (cidr && !address)) {
      report("vlans", `Dòng ${row}: nhập VLAN ID, tên ASCII 1–32 ký tự và IPv4/CIDR nếu cần. VLAN 1 và 1002–1005 dành riêng.`, row);
    } else if (vlans.has(id)) {
      report("vlans", `Dòng ${row}: VLAN ${id} bị lặp.`, row);
    } else if (names.has(name.toLowerCase())) {
      report("vlans", `Dòng ${row}: tên VLAN bị lặp hoặc dành riêng.`, row);
    } else if (address && [...vlans.values()].some((entry) =>
      entry.address && entry.address.first <= address.last && address.first <= entry.address.last,
    )) {
      report("vlans", `Dòng ${row}: subnet SVI trùng hoặc chồng lấn với VLAN khác.`, row);
    } else {
      vlans.set(id, { name, address });
      names.add(name.toLowerCase());
    }
  }
  const declared = new Set(vlans.keys());
  if (declared.size >= variant.maxStp) {
    report("vlans", `Tối đa ${variant.maxStp - 1} VLAN tùy chỉnh để dành chỗ cho VLAN 1 trong giới hạn ${variant.maxStp} phiên PVST+/Rapid PVST+.`);
  }

  let selectPorts: ReturnType<typeof stackPortsResolver>;
  if (virtual) selectPorts = stackwiseVirtualPortsResolver(variant.device);
  else if (stacked) selectPorts = stackPortsResolver(variant.device);
  else {
    const available = portNameMap(variant.device.ports);
    selectPorts = (value) => resolvePortSelection(value, available, variant.device.os);
  }
  const memberMedia = new Map(variant.device.ports.filter(({ lacp }) => lacp).map(({ name, media }) => [name, media]));
  const assigned = new Set<string>();
  const portConfig: string[] = [];
  for (const { row, parts } of parseRows(input.ports ?? "", "ports", report)) {
    const [selection, mode, id = "", native = "", description = ""] = parts;
    const ports = selectPorts(selection);
    const settings = parseSwitchport(mode, id, native, declared);
    if (typeof ports === "string") report("ports", `Dòng ${row}: ${ports}`, row);
    if (mode !== "access" && mode !== "trunk") {
      report("ports", `Dòng ${row}: nhập đúng mode access hoặc trunk.`, row);
    } else if (!settings) {
      const missing = [...new Set(id.split("+").filter((vlan) => validVlan(vlan) &&
        !(variant.isC1000Fe && Number(vlan) > 1001) && !(virtual && !variant.isC9500x && vlan === svlReservedVlan) && !declared.has(vlan)))];
      const reason = missing.length
        ? `VLAN ${missing.join(", ")} chưa được khai báo hợp lệ trong mục VLAN và SVI.`
        : mode === "access" ? "Access dùng một VLAN đã khai báo và để trống native VLAN."
        : "Trunk cần danh sách VLAN đã khai báo, mỗi ID xuất hiện một lần và native VLAN nằm trong danh sách.";
      report("ports", `Dòng ${row}: ${reason}`, row);
    }
    if (parts.length > 5 || !descriptionValid(description)) {
      report("ports", `Dòng ${row}: kiểm tra số trường và giới hạn mô tả ASCII 64 ký tự.`, row);
      continue;
    }
    if (typeof ports === "string" || !settings) continue;

    const duplicate = ports.names.find((port) => assigned.has(port));
    if (duplicate) {
      report("ports", `Dòng ${row}: cổng ${duplicate} đã được gán ở dòng khác.`, row);
      continue;
    }
    for (const port of ports.names) {
      assigned.add(port);
      portConfig.push(`interface ${port}`, ...switchportCommands(settings, setMembershipFirst), " switchport nonegotiate");
      if (description) portConfig.push(` description ${description}`);
      portConfig.push(" exit");
    }
  }

  const groups = new Set<string>();
  const groupConfig: string[] = [];
  for (const { row, parts } of parseRows(input.lacp ?? "", "lacp", report)) {
    const [id, mode, memberSpec, type, vlanSpec = "", native = "", description = ""] = parts;
    const selection = selectPorts(memberSpec ?? "");
    if (typeof selection === "string") {
      report("lacp", `Dòng ${row}: ${selection}`, row);
      continue;
    }
    const { names: members } = selection;
    if (singleIp && new Set(members.map((name) => name.split("/")[0].at(-1))).size > 1) {
      report("lacp", `Dòng ${row}: trên Catalyst 1000, mỗi nhóm LACP chỉ dùng cổng của một member.`, row);
      continue;
    }
    const settings = parseSwitchport(type, vlanSpec, native, declared);
    const conflict = members.find((member) => assigned.has(member));
    if (conflict) {
      report("lacp", `Dòng ${row}: cổng ${conflict} đã được gán ở cấu hình access/trunk hoặc nhóm LACP khác.`, row);
      continue;
    }
    if (parts.length > 7 || !integerInRange(id, 1, maxGroup) || groups.has(id) ||
      (mode !== "active" && mode !== "passive") || !settings || !descriptionValid(description) ||
      members.length < 2 || members.length > 8 ||
      members.some((member) => !memberMedia.has(member)) ||
      new Set(members.map((member) => memberMedia.get(member))).size !== 1) {
      report("lacp", `Dòng ${row}: nhập nhóm 1–${maxGroup} chưa dùng, mode active/passive, 2–8 cổng cùng loại chưa được gán và VLAN đã khai báo.`, row);
      continue;
    }
    groups.add(id);
    for (const member of members) {
      assigned.add(member);
      groupConfig.push(`interface ${member}`, ...switchportCommands(settings, setMembershipFirst),
        " switchport nonegotiate", ` channel-group ${id} mode ${mode}`, " exit");
    }
    groupConfig.push(`interface Port-channel${id}`, ...switchportCommands(settings, setMembershipFirst));
    if (description) groupConfig.push(` description ${description}`);
    groupConfig.push(" exit");
  }

  const vlanConfig: string[] = [];
  const sviConfig: string[] = [];
  for (const id of ascending([...declared])) {
    const entry = vlans.get(id)!;
    vlanConfig.push(`vlan ${id}`, ` name ${entry.name}`, " exit");
    if (entry.address) {
      sviConfig.push(`interface Vlan${id}`, ` ip address ${entry.address.address} ${entry.address.mask}`, " no shutdown", " exit");
    }
  }
  return {
    commands: [...vlanConfig, ...portConfig, ...groupConfig, ...sviConfig],
    hasSviAddresses: sviConfig.length > 0,
    switching: {
      vlans: [...vlans].map(([id, { name }]) => ({ id, name })),
      usedPorts: assigned,
      lag: { groups, minId: 1, maxId: maxGroup, maxMembers: 8 },
    },
  };
}

function ipv4Servers(raw: string, maximum: number, field: string, report: Report): string[] {
  if (!raw) return [];
  const servers = raw.split(/[ ,]+/).filter(Boolean);
  if (servers.length === 0 || servers.length > maximum ||
    new Set(servers).size !== servers.length || !servers.every(isUnicastIpv4)) {
    report(field, `Nhập 1–${maximum} IPv4 unicast khác nhau, cách nhau bằng dấu phẩy hoặc khoảng trắng.`);
    return [];
  }
  return servers;
}

function findVariant(input: ProjectInput, device: DeviceCatalogEntry) {
  return variants.find(({ device: entry }) =>
    entry.model === device.model && entry.version === device.version && entry.build === device.build &&
    entry.vendor === device.vendor && entry.os === device.os &&
    input.device.model === entry.model && input.device.version === entry.version &&
    input.device.build === entry.build && input.device.vendor === entry.vendor,
  );
}

function generate(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput {
  const variant = findVariant(input, device);
  if (!variant) {
    return {
      issues: [{ path: "device.version", message: "Tổ hợp Catalyst và phiên bản IOS/IOS XE chưa được hỗ trợ.", severity: "error", section: "device" }],
      blocks: [], preflight: [], checks: [],
    };
  }
  return render(input, variant);
}

export function renderCiscoStackwise(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput {
  const variant = findVariant(input, device);
  const inventory = variant && stackwiseDevice(variant.device);
  if (!variant || !inventory) {
    return {
      issues: [{ path: "deployment.kind", message: "Chọn hai Catalyst cùng model và phiên bản có profile StackWise.", severity: "error", section: "device" }],
      blocks: [], preflight: [], checks: [],
    };
  }
  return render(input, { ...variant, device: inventory }, true);
}

export function renderCatalyst1000Sim(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput {
  const variant = findVariant(input, device);
  const inventory = variant && catalyst1000SimDevice(variant.device);
  if (!variant || !inventory) {
    return { issues: [{ path: "deployment.kind", severity: "error", section: "device",
      message: "Chọn Catalyst 1000 Gigabit 24/48 cổng đúng model và IOS có profile Single IP Management." }],
    blocks: [], preflight: [], checks: [] };
  }
  return render(input, { ...variant, device: inventory }, "single-ip");
}

export function renderCiscoStackwiseVirtual(input: ProjectInput, device: DeviceCatalogEntry, inventory: DeviceCatalogEntry): PlatformOutput {
  const variant = findVariant(input, device);
  if (!variant) return {
    issues: [{ path: "deployment.kind", section: "device", severity: "error",
      message: "Chọn Catalyst 9500 và phiên bản IOS XE có profile StackWise Virtual." }],
    blocks: [], preflight: [], checks: [],
  };
  return render(input, { ...variant, device: inventory }, "stackwise-virtual");
}

function render(input: ProjectInput, variant: Variant, topology?: CiscoTopology): PlatformOutput {
  const { device, docs } = variant;
  const stacked = Boolean(topology);
  const singleIp = topology === "single-ip";
  const virtual = topology === "stackwise-virtual";
  const scope = virtual ? "StackWise Virtual" : singleIp ? "Single IP Management" : stacked ? "StackWise" : "Cisco";
  const isC1000 = variant.family === "1000";
  const values = input.platform ?? {};
  const issues: Issue[] = [];
  const blocks: Block[] = [];
  const report = (section: Issue["section"]): Report => (field, message, line) =>
    issues.push({ path: `platform.${field}`, message, severity: "error", section, ...(line === undefined ? {} : { line }) });
  const baselineError = report("baseline");
  const timeout = values.timeout || "5";
  const hostname = input.device.hostname;
  const hostnameValid = validHostname(hostname) && /^[A-Za-z]/.test(hostname);
  if (!hostnameValid) {
    issues.push({ path: "device.hostname", message: "Nhập hostname 1–24 ký tự ASCII, bắt đầu bằng chữ cái và kết thúc bằng chữ hoặc số.", severity: "error", section: "device" });
  }
  if (!integerInRange(timeout, 1, 30)) baselineError("timeout", "Nhập timeout từ 1 đến 30 phút.");
  if (values.ssh && values.ssh !== "ready") baselineError("ssh", "Chọn trạng thái SSH hợp lệ.");
  const ntp = ipv4Servers(values.ntp ?? "", 2, "ntp", baselineError);
  const dns = ipv4Servers(values.dns ?? "", 6, "dns", baselineError);
  const baselineReady = issues.length === 0;
  if (baselineReady) {
    const lines = [`hostname ${hostname}`, "no ip http server", "vtp mode off",
      "service timestamps log datetime msec show-timezone", isC1000 ? "logging buffered 8192" : "logging buffered 102400 informational"];
    if (dns.length) lines.push(`ip name-server ${dns.join(" ")}`);
    for (const server of ntp) lines.push(`ntp server ${server}`);
    if (values.ssh === "ready") lines.push("ip ssh version 2");
    lines.push("line console 0", ` exec-timeout ${timeout} 0`, " exit", "line vty 0 15", ` exec-timeout ${timeout} 0`);
    if (values.ssh === "ready") lines.push(" transport input ssh");
    lines.push(" exit");
    blocks.push(cliBlock(`${scope} · Baseline ${device.os}`, lines, stacked ? "01-baseline.cli" : undefined));
  }
  const modular = !topology || topology === true;
  const inventory = modular ? withCatalystUplinks(device, values, stacked) : device;
  const { commands: network, switching, hasSviAddresses } = renderNetwork(values,
    inventory === device ? variant : { ...variant, device: inventory }, report("interfaces"), topology);
  if (modular) for (const field of invalidCatalystUplinkFields(device, values, stacked)) {
    report("interfaces")(field, "Chọn uplink module tương thích với chassis.");
  }
  if (isC1000 && !singleIp && [values.vlans, values.ports, values.lacp].some((value) => value?.trim()) && values.factoryReviewed !== "yes") {
    report("interfaces")("factoryReviewed", variant.isC1000Fe
      ? "Xác nhận C1000FE, cổng Fast Ethernet đã đối chiếu, VLAN/nhóm dự kiến còn trống và chưa nối cáp dữ liệu."
      : "Xác nhận C1000 độc lập, cổng uplink đang ở chế độ network, VLAN/nhóm dự kiến còn trống và chưa nối cáp dữ liệu.");
  }
  const networkDesigned = hostnameValid && network.length > 0 &&
    !issues.some(({ section, path }) => section === "interfaces" && path !== "platform.factoryReviewed");
  const requiredUplinks = modular && networkDesigned ? requiredCatalystUplinks(device, values, stacked, switching.usedPorts) : [];
  const missingUplinks = unmatchedCatalystUplinks(input, stacked, requiredUplinks);
  const observedUplinks = observedCatalystUplinks(input, stacked);
  if (missingUplinks.length) issues.push({ path: stacked ? "deployment.observation" : "platform.uplinkInventory",
    section: "interfaces", severity: "error", pending: true,
    message: `Đối chiếu ${missingUplinks.map(({ member, pid }) => `${stacked ? `member ${member} · ` : ""}${pid}${
      observedUplinks ? ` (đã đọc ${observedUplinks[member] || "chưa có PID"})` : ""}`).join(", ")} bằng show inventory trước khi tải tệp VLAN và cổng.` });
  const nativeReviewKey = stacked || missingUplinks.length ? "" : catalystNativeReviewKey(requiredUplinks);
  if (nativeReviewKey && input.catalystUplinkObservation?.nativeReviewKey !== nativeReviewKey) {
    issues.push({ path: "platform.uplinkNative", section: "interfaces", severity: "error", pending: true,
      message: `Đối chiếu ${nativeReviewKey} đang ở chế độ nguyên cổng trước khi tải tệp VLAN và cổng.` });
  }
  const networkReady = networkDesigned && !issues.some(({ section }) => section === "interfaces");
  const networkDetail = [
    !baselineReady && "Kiểm tra show vtp status và xác nhận VTP ở chế độ Off trước khi nạp VLAN.",
    requiredUplinks.length > 0 && "Đối chiếu PID, cổng nguyên module và tốc độ mỗi liên kết trước khi nạp.",
  ].filter(Boolean).join(" ");
  const networkBlock = networkDesigned ? { ...cliBlock(`${scope} · VLAN, SVI và LACP`, network, "02-interfaces.cli"),
    ...(networkDetail && { detail: networkDetail }) } : undefined;
  if (networkReady && networkBlock) blocks.push(networkBlock);

  const controls: BaselineItem[] = [
    { id: "cisco-vty", code: "IOS-ADM-01", group: "Quản trị", label: "Timeout console và VTY", value: `${timeout} phút`,
      source: values.timeout ? "Người dùng nhập" : "Profile nội bộ", status: baselineReady ? "emit" : "missing",
      criterion: "Phiên quản trị hết hạn khi không thao tác.", evidence: "Kiểm tra line con 0 và line vty 0 15.", url: docs.vty },
    { id: "cisco-http", code: "IOS-ADM-02", group: "Quản trị", label: "HTTP thường", value: "Tắt HTTP", source: "Profile nội bộ",
      status: baselineReady ? "emit" : "missing", criterion: "Không quản trị qua HTTP không mã hóa.",
      evidence: "Kiểm tra show ip http server status. Quyết định HTTPS/WebUI theo thiết kế.", url: docs.http },
    { id: "cisco-ssh", code: "IOS-ADM-03", group: "Quản trị", label: "SSH và VTY",
      value: values.ssh === "ready" ? "SSHv2, VTY 0–15 chỉ nhận SSH" : "Cần khóa và xác thực SSH đã kiểm tra",
      source: "Theo thiết kế", status: values.ssh === "ready" ? (baselineReady ? "emit" : "missing") : "manual",
      criterion: "Xác nhận khóa RSA, tài khoản hoặc AAA và đăng nhập SSH qua kết nối riêng trước khi đổi transport.",
      evidence: "Kiểm tra show ip ssh và truy cập bằng một phiên quản trị thử.", url: docs.ssh },
    { id: "cisco-logs", code: "IOS-LOG-01", group: "Vận hành", label: "Nhật ký cục bộ",
      value: isC1000 ? "8192 byte, timestamp" : "102400 byte, informational, timestamp",
      source: "Profile nội bộ", status: baselineReady ? "emit" : "missing", criterion: "Log bộ nhớ có timestamp.",
      evidence: "Kiểm tra show logging. Log bộ nhớ mất khi khởi động lại.", url: docs.logs },
    { id: "cisco-vtp", code: "IOS-SW-01", group: "Layer 2", label: "VTP", value: "Off", source: "Profile nội bộ",
      status: baselineReady ? "emit" : "missing", criterion: "Switch mới quản lý VLAN cục bộ và không chuyển tiếp quảng bá VTP.",
      evidence: "Kiểm tra show vtp status trước khi cắm trunk.", url: docs.vtp },
    ...[
      { id: "ntp", code: "IOS-OPS-01", label: "NTP", servers: ntp, evidence: "Kiểm tra show ntp associations và đồng hồ." },
      { id: "dns", code: "IOS-OPS-02", label: "DNS", servers: dns, evidence: "Thử phân giải tên với resolver đã phê duyệt." },
    ].map(({ id, code, label, servers, evidence }): BaselineItem => ({
      id: `cisco-${id}`, code, label, group: "Vận hành", value: servers.join(", ") || "Cần địa chỉ IPv4",
      source: "Người dùng nhập", status: baselineReady && servers.length ? "emit" : "missing",
      criterion: "Chỉ dùng máy chủ được phê duyệt và đi được qua bảng định tuyến mặc định.",
      evidence, url: docs.management,
    })),
  ];

  return {
    issues, blocks, controls, switching,
    ...(networkBlock && !networkReady ? { previewBlocks: [{ ...networkBlock, file: "02-interfaces.cli" }] } : {}),
    preflight: ["show version", "show inventory",
      ...(virtual ? [] : singleIp ? ["show switch detail", "show switch hstack-ports"]
        : stacked ? ["show switch detail", "show switch stack-ports summary", "show redundancy"]
        : variant.isC9200cx || variant.isC1000Fe ? [] : [isC1000 ? "show switch hstack-ports" : "show switch"]),
      "show interfaces status", "show vtp status",
      ...(device.model === "C9500X-60L4D" ? ["show hw-module slot 1 port-group speed"] : []),
      "show vlan brief", "show etherchannel summary", "show ip ssh", "show ip http server status"],
    checks: [
      ...(requiredUplinks.length ? ["Đối chiếu uplink module bằng show inventory và tên cổng, transceiver, tốc độ bằng show interfaces status. Với LACP, dùng các liên kết cùng tốc độ."] : []),
      virtual
        ? "Nạp baseline và cấu hình VLAN/SVI, cổng/MEC một lần qua console Active đã xác minh. Giữ cáp dữ liệu rời khi nạp."
        : singleIp
        ? `Xác nhận hai ${device.model} mới chạy IOS ${device.version}, cả hai Ready. Nạp cấu hình một lần qua console Master hiện tại.`
        : stacked
        ? `Xác nhận hai ${device.model} mới cùng ${device.os} ${device.version}, member 1 và 2 đều Ready và cả hai cáp StackWise hoạt động. Nạp cấu hình một lần qua console của stack active. Profile hỗ trợ ${variant.portSummary} trên mỗi member.`
        : `Xác nhận ${device.model} mới, chạy độc lập với ${device.os} ${device.version} và switch number 1. Profile hỗ trợ ${variant.portSummary}. Dùng console trước khi đổi VTY hoặc tắt HTTP.`,
      ...(variant.isC9200cx ? [
        "Xác nhận tên cổng bằng show interfaces status. Catalyst 9200CX không hỗ trợ stack. Hai uplink RJ45 và hai uplink SFP+ cần đối chiếu tên CLI trên thiết bị trước khi cấu hình riêng.",
      ] : []),
      ...(!stacked && device.model.startsWith("C9200L-") ? [
        "Đối chiếu uplink cố định và tốc độ module bằng show interfaces status. StackWise-80 hỗ trợ tối đa 8 switch 9200L cùng cấp license. Cấu hình stack cần thiết kế riêng.",
      ] : []),
      ...(!stacked && device.model.startsWith("C9300L-") ? [
        "Đối chiếu uplink cố định và tốc độ module bằng show interfaces status. StackWise-320 hỗ trợ tối đa 8 switch tương thích cùng cấp license. Cấu hình stack cần thiết kế riêng.",
      ] : []),
      ...(stacked && /^C(?:9200|9300)L-.*-4X$/.test(device.model) ? [
        "Profile dùng tên uplink Te ở 10 GbE. Đối chiếu media và tên interface thực tế trước khi cấu hình.",
      ] : []),
      ...(device.model.startsWith("C9300X-") ? [
        `Đối chiếu tên cổng downlink tích hợp và tốc độ ${device.model.endsWith("Y") ? "SFP28" : "RJ45 Multigigabit"} bằng show interfaces status. Kiểm tra riêng module uplink, breakout và vòng StackWise-1T nếu ghép cặp.`,
      ] : []),
      ...(isC1000 ? [
        variant.isC1000Fe
          ? "Đối chiếu cổng Fa bằng show interfaces status. Profile xuất CLI trên cổng Fast Ethernet. Uplink combo và SFP cần đối chiếu tên CLI trên thiết bị để cấu hình riêng."
          : singleIp ? "Dùng show switch hstack-ports để xác nhận các uplink dành cho dữ liệu vẫn là N/W Port ở cả Operational Status và Next Reload Status."
            : "Đối chiếu show switch hstack-ports để xác nhận cổng uplink là N/W Port ở cả Operational Status và Next Reload Status. Với uplink combo, chỉ cắm một đầu RJ45 hoặc SFP trên mỗi cổng và dùng cùng loại môi trường truyền dẫn cho cả nhóm.",
        "Giữ cáp dữ liệu rời khi nạp cấu hình. Trước khi kết nối, đối chiếu cổng chưa dùng và shutdown theo thiết kế.",
      ] : []),
      ...(isC1000 && device.model.endsWith("-4X-L") ? ["Profile xuất CLI uplink cho cổng Te khi dùng SFP+ 10G. Uplink lắp SFP 1G có tên Gi tương ứng, cần đối chiếu và cấu hình riêng."] : []),
      ...(virtual ? [variant.isC9500x
        ? `Đối chiếu số member và cổng native theo dây đã đấu. Wizard dùng nhóm Port-channel 1–${svlMaxUserPortChannel}.`
        : "Đối chiếu số member và cổng native theo dây đã đấu. Dành riêng VLAN 4094 và Port-channel 127–128 cho StackWise Virtual."]
        : variant.isC9500x ? [
        "Giữ cáp dữ liệu rời khi nạp cấu hình. Đối chiếu tên cổng, transceiver và tốc độ hai đầu trước khi nối cáp. Profile dùng cổng mặt trước ở chế độ native. Thiết kế riêng cho breakout, QSA và StackWise Virtual.",
      ] : variant.family === "9500" ? ["Đối chiếu tên cổng native, transceiver và tốc độ hai đầu. Profile dùng SFP28 và QSFP28 theo sơ đồ mặt trước. Kiểm tra riêng chế độ breakout, QSA và StackWise Virtual."] : []),
      ...(device.model === "C9500X-28C8D" ? [
        "Dùng show interfaces status để xác nhận cả cổng Hu được chọn và cổng liền kề. Breakout trên cổng Hu lẻ làm cổng Hu chẵn kế tiếp mất hoạt động.",
      ] : []),
      ...(device.model === "C9500X-60L4D" ? [
        "Đối chiếu show hw-module slot 1 port-group speed trước khi lắp optic. Hai cổng SFP56 cùng port group phải dùng optic cùng tốc độ. Chọn tốc độ port group theo thiết kế trước khi kết nối.",
      ] : []),
      "Kiểm tra AAA, tài khoản khẩn cấp, nguồn được phép quản trị và chính sách HTTPS, SNMP, syslog theo thiết kế. Chỉ dùng tùy chọn SSH sau khi kiểm tra được khóa RSA và xác thực. Kiểm tra riêng nếu có VTY ngoài 0–15.",
      "NTP/DNS dùng bảng định tuyến mặc định. Đối chiếu reachability, VRF và yêu cầu xác thực theo thiết kế trước khi cấu hình.",
      ...(networkReady ? [
        "Nạp baseline và xác nhận VTP off bằng show vtp status trước Interfaces. Dùng VLAN, cổng và Port-channel ID chưa được gán cho thiết kế khác. Xác nhận STP, native VLAN và allowed VLAN trùng hai đầu trước khi kết nối uplink.",
        "Kiểm tra show vlan brief, show interfaces trunk, show etherchannel summary, show spanning-tree và show ip interface brief. Xác nhận LACP có ít nhất một đầu active và các member cùng tốc độ/duplex.",
        ...(stacked && !singleIp && switching.lag.groups.size ? ["Với LACP đi qua cả hai member, xác nhận cổng của từng member đã tham gia cùng Port-channel bằng show etherchannel summary."] : []),
        ...(hasSviAddresses && defaultSviRouting(device.model)
          ? ["IP routing bật mặc định. Các SVI có địa chỉ trong cùng bảng định tuyến có thể chuyển tiếp giữa các VLAN. Kiểm tra phân đoạn và các đường IP được phép trước khi nối cáp dữ liệu."]
          : ["SVI chỉ lên khi VLAN có cổng hoạt động theo thiết kế. Tệp Interfaces giữ trạng thái IP routing hiện tại."]),
      ] : []),
      "Lưu cấu hình sau khi review và xác nhận truy cập. Kiểm tra lại running-config và startup-config theo quy trình bàn giao.",
    ],
  };
}

const fields: PlatformField[] = [
    { key: "timeout", label: "Timeout console và VTY (phút)", hint: "Mặc định 5. Phạm vi profile 1–30." },
    { key: "ssh", label: "SSH và truy cập VTY", options: [
      { value: "", label: "Kiểm tra và cấu hình thủ công" },
      { value: "ready", label: "Đã thử SSH, có console · ép SSHv2 và chỉ nhận SSH" },
    ] },
    { key: "ntp", label: "NTP IPv4", hint: "Tối đa hai địa chỉ, cách nhau bằng khoảng trắng. Bảng định tuyến mặc định." },
    { key: "dns", label: "DNS IPv4", hint: "Tối đa sáu địa chỉ, cách nhau bằng khoảng trắng. Bảng định tuyến mặc định." },
    { key: "vlans", label: "VLAN và SVI", multiline: true, section: "interfaces",
      hint: "Mỗi dòng ID,Tên[,IPv4/CIDR]. Ví dụ 20,Users,192.0.2.1/24 hoặc 30,Voice." },
    { key: "ports", label: "Cổng access hoặc trunk", multiline: true, section: "interfaces",
      hint: "Cổng hoặc dải,mode,VLAN[+VLAN][,native][,mô tả]." },
    { key: "lacp", label: "Nhóm LACP", multiline: true, section: "interfaces",
      hint: "Nhóm,active/passive,cổng hoặc dải,mode,VLAN[+VLAN][,native][,mô tả]. Ví dụ 10,active,1-2,trunk,20+30,30. Dùng + giữa các cổng hoặc dải rời." },
];

export const cisco: PlatformAdapter = {
  devices: variants.map(({ device }) => device),
  fields,
  fieldsForDevice: (device) => {
    return [
      ...fields.map((field) => {
        if (field.key === "lacp" && device.os === "IOS") return { ...field,
          hint: "Nhóm 1–6,active/passive,cổng hoặc dải,mode,VLAN[+VLAN][,native][,mô tả]. Ví dụ 1,active,1-2,access,20. Dùng + giữa các cổng hoặc dải rời." };
        if (field.key === "vlans" && device.model.startsWith("C1000FE-")) return { ...field, hint: `${field.hint} VLAN ID 2–1001.` };
        if (field.key === "vlans" && defaultSviRouting(device.model)) return { ...field,
          hint: `${field.hint} IP routing bật mặc định. Khi gán IP cho nhiều SVI, đối chiếu định tuyến giữa các VLAN với thiết kế phân đoạn.` };
        return field;
      }),
      ...catalystUplinkFields(device),
      ...(device.os === "IOS" ? [{ key: "factoryReviewed", label: "Xác nhận cổng Catalyst 1000", section: "interfaces" as const, options: [
        { value: "", label: "Chưa đối chiếu" },
        { value: "yes", label: "Switch độc lập, cổng đã đối chiếu, cáp dữ liệu chưa nối" },
      ] }] : []),
    ];
  },
  generate,
};
