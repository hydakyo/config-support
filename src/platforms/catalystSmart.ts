import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, ProjectInput, Source } from "../model.ts";
import type { PlatformAdapter, PlatformOutput } from "../platform.ts";
import { catalyst1300StackDevice, catalyst1300PortsResolver } from "../catalyst1300Catalog.ts";
import { compactPortRange, portNameMap, resolvePortSelection } from "../portRange.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname, type ParsedAddress } from "../validator.ts";

const root = "https://www.cisco.com/c/en/us/td/docs/switches/campus-lan-switches-access";
const releaseUrl = "https://www.cisco.com/c/dam/en/us/td/docs/switches/campus-lan-switches-access/Catalyst-1200-and-1300-Switches/release-notes/rn_cat-1200-1300.pdf";
const c1300xRelease = `${root}/Catalyst-1300x/release_notes/rn-c1300x-4-10-3-26.html`;
const portDiagram = "https://www.cisco.com/c/dam/global/en_sg/solutions/small-business/pdfs/cisco-business-brochure-apjc.pdf";
const os = "Catalyst 1200/1300";
const models = [
  { suffix: "24T-4G", copper: 24, uplink: "sfp" },
  { suffix: "48T-4G", copper: 48, uplink: "sfp" },
  { suffix: "8T-E-2G", copper: 8, uplink: "combo" },
  { suffix: "8P-E-2G", copper: 8, uplink: "combo" },
  { suffix: "8FP-2G", copper: 8, uplink: "combo" },
  { suffix: "16T-2G", copper: 16, uplink: "sfp" },
  { suffix: "16P-2G", copper: 16, uplink: "sfp" },
  { suffix: "24P-4G", copper: 24, uplink: "sfp" },
  { suffix: "24FP-4G", copper: 24, uplink: "sfp" },
  { suffix: "48P-4G", copper: 48, uplink: "sfp" },
  { suffix: "24T-4X", copper: 24, uplink: "sfpPlus" },
  { suffix: "24P-4X", copper: 24, uplink: "sfpPlus" },
  { suffix: "24FP-4X", copper: 24, uplink: "sfpPlus" },
  { suffix: "48T-4X", copper: 48, uplink: "sfpPlus" },
  { suffix: "48P-4X", copper: 48, uplink: "sfpPlus" },
] as const;
const c1300Models = [
  { suffix: "16FP-2G", copper: 16, uplink: "sfp" },
  { suffix: "48FP-4G", copper: 48, uplink: "sfp" },
  { suffix: "16P-4X", copper: 16, uplink: "sfpPlus" },
  { suffix: "48FP-4X", copper: 48, uplink: "sfpPlus" },
] as const;
const c1300TenGigabitModels = [
  { suffix: "24XS", media: "10 GbE SFP+", evidence: "https://community.cisco.com/t5/switching/c1300-24xs-port-led/td-p/5266690" },
  { suffix: "24XT", media: "10 GbE RJ45", evidence: "https://community.cisco.com/t5/switching/catalyst-c1300-24xt-ip-helper-address-procedure/td-p/5347043" },
].map((layout) => ({ ...layout, copper: 0, uplink: "integrated10G" as const }));
const c1300xModels = [
  { suffix: "24T-4X", copper: 24, uplink: "sfpPlus" },
  { suffix: "24P-4X", copper: 24, uplink: "sfpPlus" },
  { suffix: "48T-4X", copper: 48, uplink: "sfpPlus" },
  { suffix: "48P-4X", copper: 48, uplink: "sfpPlus" },
  { suffix: "10NU-2X", copper: 10, uplink: "sfpPlus", multiGig: { media: "5 GbE RJ45 · PoE++", prefix: "fi" } },
  { suffix: "24MU-4X", copper: 24, uplink: "sfpPlus", multiGig: { media: "2.5 GbE RJ45 · PoE+/PoE++ theo cổng", prefix: "tw" } },
  { suffix: "24NGU-4X", copper: 24, uplink: "sfpPlus", mixed5G: 8 },
  { suffix: "48NGU-4X", copper: 48, uplink: "sfpPlus", mixed5G: 8 },
] as const;

const families = [
  { family: "1200", version: "4.1.9.94", maxLag: 4, maxVlans: 254, maxSvi: 15, models },
  { family: "1300", version: "4.1.9.94", maxLag: 8, maxVlans: 4076, maxSvi: 127, models: [...models, ...c1300Models, ...c1300TenGigabitModels] },
  { family: "1300X", version: "4.10.3.26", maxLag: 8, maxVlans: 4076, maxSvi: 255, models: c1300xModels },
] as const;

function ethernetPort(number: number, media: string, role: string, prefix = "gi"): Port {
  return {
    name: `${prefix}1/0/${number}`, label: role === "Uplink" && prefix === "te" ? `SFP ${number}` : String(number), role, media,
    physical: true, vlan: true, lacp: true,
    verification: "Cisco CLI và sơ đồ mặt trước · unit 1, slot 0",
  };
}

const variants = families.flatMap((family) => {
  const xSeries = family.family === "1300X";
  const cliPath = xSeries
    ? "Catalyst-1300x/CLI_Release_4_10_0_xx/c1300x-cli-guide"
    : `Catalyst-1200-and-1300-Switches/cli/C${family.family}-cli`;
  const guide = (chapter: string) => `${root}/${cliPath}/${chapter}.html`;
  const hardwareFamily = xSeries ? "1300" : family.family;
  const docs = {
    hardware: `https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-${hardwareFamily}-series-switches/nb-06-cat${hardwareFamily}-ser-data-sheet-cte-en.html`,
    naming: guide("introduction"),
    system: guide("system-management-commands"),
    web: guide("web-server-commands"),
    telnet: guide("telnet_ssh-and-slogin-commands"),
    logs: guide("syslog-commands"),
    dns: guide("dns-client-commands"),
    sntp: guide("clock-commands"),
    vlan: guide("vlan-commands"),
    lag: guide("port-channel-commands"),
    lacp: guide("lacp-commands"),
    ethernet: guide("ethernet-configuration-commands"),
    stack: guide("stack-commands"),
    ip: guide("ip-addressing-commands"),
    routing: guide("ip-routing-protocol-independent-commands"),
  };
  const sources: Source[] = [
    { label: `Cisco · Firmware ${family.version}`, url: xSeries ? c1300xRelease : releaseUrl },
    { label: `Cisco · Catalyst ${family.family} phần cứng và giới hạn`, url: docs.hardware },
    { label: "Cisco · Cổng mặt trước", url: xSeries
      ? `${root}/Catalyst-1300x/Release4_10_0_82/c1300x-administration-guide/m_get-to-know-your-switch.html` : portDiagram },
    { label: "Cisco · Tên interface và cú pháp CLI", url: docs.naming },
    { label: "Cisco · Quản trị hệ thống", url: docs.system },
    { label: "Cisco · HTTP và HTTPS", url: docs.web },
    { label: "Cisco · Telnet và SSH", url: docs.telnet },
    { label: "Cisco · Syslog", url: docs.logs },
    { label: "Cisco · DNS", url: docs.dns },
    { label: "Cisco · SNTP", url: docs.sntp },
    { label: "Cisco · VLAN, access và trunk", url: docs.vlan },
    { label: "Cisco · LACP và port-channel", url: docs.lag },
    { label: "Cisco · Trạng thái LACP theo cổng", url: docs.lacp },
    { label: "Cisco · Ethernet và shutdown", url: docs.ethernet },
    ...(family.family === "1200" ? [] : [{ label: "Cisco · Stack và cổng network", url: docs.stack }]),
    ...(xSeries ? [{ label: "Cisco · Ví dụ dùng uplink 10 GbE ở chế độ network",
      url: "https://www.cisco.com/c/en/us/support/docs/smb/switches/Catalyst-switches/kmgmt3844-configure-ospf-on-cisco-catalyst-1300x-switches-using-cli.html" }]
      : family.family === "1300" ? [{ label: "Cisco · Tên uplink SFP+ và trạng thái stacking",
        url: `${root}/Catalyst-1200-and-1300-Switches/Stacking_Guide/stacking-manual.html` }] : []),
    { label: "Cisco · Địa chỉ IPv4 trên VLAN", url: docs.ip },
    { label: "Cisco · IPv4 routing và bảng định tuyến", url: docs.routing },
  ];
  return family.models.map((layout) => {
    const { suffix, copper, uplink } = layout;
    const integrated = "evidence" in layout ? layout : undefined;
    const multiGig = "multiGig" in layout ? layout.multiGig : undefined;
    const mixed5G = "mixed5G" in layout ? layout.mixed5G : 0;
    const model = `C${family.family}-${suffix}`;
    const stackable = family.family !== "1200" && (uplink === "sfpPlus" || Boolean(integrated));
    const gigabitMedia = suffix.includes("P-") ? "10/100/1000 RJ45 · PoE+" : "10/100/1000 RJ45";
    const copperPorts = Array.from({ length: copper }, (_, index): Port => {
      if (mixed5G) return {
        name: `rj45-${index + 1}`, label: `RJ45 ${index + 1}`, role: "Downlink",
        media: `1/5 GbE theo cổng · ${copper - mixed5G} cổng 1 GbE, ${mixed5G} cổng 5 GbE`,
        physical: false, vlan: false, lacp: false, cliNameVerified: false,
        verification: "Cisco datasheet xác nhận số lượng, cần đối chiếu tên CLI theo cổng",
      };
      return ethernetPort(index + 1, multiGig?.media ?? gigabitMedia, "Downlink", multiGig?.prefix);
    });
    const uplinkPorts: Port[] = integrated
      ? [...Array.from({ length: 24 }, (_, index): Port => ({
        ...ethernetPort(index + 1, index < 20 ? integrated.media : "10 GbE RJ45/SFP+ combo", "Data", "te"),
        verification: "Tên CLI theo kết quả show interfaces status trên đúng model, đối chiếu với Cisco datasheet.",
        note: index < 20 ? undefined : "Cổng combo dùng một môi trường truyền dẫn cho mỗi interface.",
      })), { name: "oob", label: "OOB", role: "Quản trị riêng", media: "1 GbE RJ45",
        physical: false, vlan: false, lacp: false, verification: "Cổng quản trị riêng theo Cisco datasheet." }]
      : uplink === "sfpPlus"
      ? Array.from({ length: suffix.endsWith("-2X") ? 2 : 4 }, (_, index): Port => ({
        ...ethernetPort(index + 1, xSeries ? "10 GbE SFP28 · 25 GbE stacking" : "10 GbE SFP+", "Uplink", "te"),
        ...(family.family === "1200" ? { name: `sfp-plus-${index + 1}`, physical: false, vlan: false, lacp: false,
          cliNameVerified: false, verification: "Cisco datasheet xác nhận cổng vật lý" } : {}),
        note: "Đối chiếu tên CLI và tốc độ 10 GbE bằng show interfaces status trước khi dùng.",
      }))
      : Array.from({ length: copper < 24 ? 2 : 4 }, (_, index) => ethernetPort(
        copper + index + 1, uplink === "combo" ? "1 GbE RJ45/SFP combo" : "1 GbE SFP", "Uplink"));
    const device: DeviceCatalogEntry = {
      vendor: "cisco", os, model, version: family.version, build: "", product: `Cisco Catalyst ${model}`,
      ports: [...copperPorts, ...uplinkPorts],
      reservedNames: ["default"], sources: integrated
        ? [...sources, { label: `Cisco Community · Kết quả show interfaces status của ${model}`, url: integrated.evidence }]
        : sources,
    };
    const maxSvi = family.family === "1300" && (uplink === "sfpPlus" || integrated) ? 255 : family.maxSvi;
    return { maxLag: family.maxLag, maxVlans: family.maxVlans, maxSvi, uplink, device, docs, xSeries, stackable, mixed5G };
  });
});

type Variant = (typeof variants)[number];
type Report = (path: string, message: string, line?: number) => void;

function rows(value: string, key: string, report: Report) {
  const normalized = value.replace(/\r\n/g, "\n");
  if (/[^\x20-\x7e\n]/.test(normalized)) {
    report(key, "Dùng ký tự ASCII in được, mỗi mục trên một dòng.");
    return [];
  }
  return normalized.split("\n").flatMap((line, index) =>
    line.trim() ? [{ line: index + 1, parts: line.split(",").map((part) => part.trim()) }] : []);
}

function servers(value: string, maximum: number, key: string, report: Report): string[] {
  if (!value) return [];
  const ips = value.split(/[ ,]+/).filter(Boolean);
  if (!ips.length || ips.length > maximum || new Set(ips).size !== ips.length || !ips.every(isUnicastIpv4)) {
    report(key, `Nhập tối đa ${maximum} IPv4 unicast khác nhau, cách nhau bằng khoảng trắng.`);
    return [];
  }
  return ips;
}

function switchport(mode: string, vlanSpec: string, native: string, vlans: Map<string, unknown>): string[] | string {
  if (mode === "access") {
    if (native || !integerInRange(vlanSpec, 2, 4077)) return "Mode access cần một VLAN ID từ 2 đến 4077. Để trống native VLAN.";
    if (!vlans.has(vlanSpec)) return `Khai báo VLAN ${vlanSpec} trong ô VLAN và SVI.`;
    return [" switchport mode access", ` switchport access vlan ${vlanSpec}`];
  }
  if (mode !== "trunk") return "Nhập đúng mode access hoặc trunk.";
  const allowed = vlanSpec.split("+");
  if (new Set(allowed).size !== allowed.length || !allowed.every((id) => integerInRange(id, 2, 4077))) {
    return "Nhập VLAN trunk từ 2 đến 4077, cách nhau bằng dấu + và mỗi VLAN chỉ xuất hiện một lần.";
  }
  const missing = allowed.find((id) => !vlans.has(id));
  if (missing) return `Khai báo VLAN ${missing} trong ô VLAN và SVI.`;
  if (!allowed.includes(native)) return "Nhập native VLAN thuộc danh sách VLAN trunk.";
  const ranges: { first: number; last: number }[] = [];
  for (const id of allowed.map(Number).sort((a, b) => a - b)) {
    const previous = ranges.at(-1);
    if (previous?.last === id - 1) previous.last = id;
    else ranges.push({ first: id, last: id });
  }
  const list = ranges.map(({ first, last }) => first === last ? String(first) : `${first}-${last}`).join(",");
  return [" switchport mode trunk", ` switchport trunk native vlan ${native}`, ` switchport trunk allowed vlan ${list}`];
}

function network(values: Record<string, string>, variant: Variant, report: Report, stacked: boolean) {
  const vlans = new Map<string, { name: string; address?: ParsedAddress }>();
  const names = new Set(["default"]);
  for (const { line, parts } of rows(values.vlans ?? "", "vlans", report)) {
    const [id, name = "", cidr = ""] = parts;
    const address = parseCidr(cidr);
    if (parts.length > 3 || !integerInRange(id, 2, 4077) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(name) ||
      (cidr && (!address || !integerInRange(cidr.split("/")[1], 8, 30)))) {
      report("vlans", `Dòng ${line}: nhập VLAN 2–4077, tên ASCII 1–32 ký tự và IPv4/CIDR /8–/30 nếu cần SVI.`, line);
    } else if (vlans.has(id) || names.has(name.toLowerCase())) {
      report("vlans", `Dòng ${line}: ID hoặc tên VLAN trùng hoặc dành riêng.`, line);
    } else if (address && [...vlans.values()].some((other) =>
      other.address && other.address.first <= address.last && address.first <= other.address.last)) {
      report("vlans", `Dòng ${line}: subnet SVI chồng lấn với VLAN khác.`, line);
    } else {
      names.add(name.toLowerCase());
      vlans.set(id, { name, address });
    }
  }
  if (vlans.size > variant.maxVlans) report("vlans", `Tối đa ${variant.maxVlans} VLAN mới khi giữ VLAN mặc định.`);
  const sviCount = [...vlans.values()].filter(({ address }) => address).length;
  if (sviCount > variant.maxSvi) {
    report("vlans", `Tối đa ${variant.maxSvi} SVI IPv4 mới để dành chỗ cho interface quản trị mặc định.`);
  }
  if ((values.routingIntent && values.routingIntent !== "enabled") || (sviCount > (stacked ? 0 : 1) && values.routingIntent !== "enabled")) {
    report("routingIntent", stacked
      ? "IP routing bật mặc định. Xác nhận thiết kế cho phép định tuyến IPv4, kể cả từ VLAN quản trị mặc định."
      : "IP routing bật mặc định. Xác nhận thiết kế cho phép định tuyến IPv4 trước khi xuất nhiều SVI.");
  }

  const lines: string[] = [];
  if (vlans.size) {
    lines.push("vlan database", ...[...vlans].map(([id, { name }]) => ` vlan ${id} name ${name}`), " exit");
  }
  const allowedPorts = new Map(variant.device.ports.filter(({ physical, lacp }) => physical && lacp).map(({ name, media }) => [name, media]));
  const eligibleNames = portNameMap(variant.device.ports);
  const selectPorts = stacked ? catalyst1300PortsResolver(variant.device)
    : (value: string) => resolvePortSelection(value, eligibleNames, variant.device.os);
  const usedPorts = new Set<string>();
  const trunks: string[] = [];
  let hasPortRange = false;
  for (const { line, parts } of rows(values.ports ?? "", "ports", report)) {
    if (parts.length < 3 || parts.length > 4) {
      report("ports", `Dòng ${line}: nhập cổng hoặc dải cổng, mode, VLAN và native VLAN nếu dùng trunk.`, line);
      continue;
    }
    const [selection, mode, id, native = ""] = parts;
    const ports = selectPorts(selection);
    const commands = switchport(mode, id, native, vlans);
    if (typeof ports === "string") report("ports", `Dòng ${line}: ${ports}`, line);
    if (typeof commands === "string") report("ports", `Dòng ${line}: ${commands}`, line);
    if (typeof ports === "string" || typeof commands === "string") continue;

    const duplicate = ports.names.find((port) => usedPorts.has(port));
    if (duplicate) {
      report("ports", `Dòng ${line}: cổng ${duplicate} đã được gán ở dòng khác.`, line);
      continue;
    }
    ports.names.forEach((port) => usedPorts.add(port));
    if (mode === "trunk") trunks.push(...ports.names);
    const selectors = ports.ranges.flatMap((range) => {
      const first = range[0];
      const last = range.at(-1)!;
      if (range.length === 1 || first.replace(/\d+$/, "") !== last.replace(/\d+$/, "")) return range;
      const compact = compactPortRange(range, eligibleNames);
      if (!compact) return range;
      hasPortRange = true;
      return [`range ${compact}`];
    });
    for (const selector of selectors) lines.push(`interface ${selector}`, ...(mode === "trunk" ? [" shutdown"] : []), ...commands, " exit");
  }

  const groups = new Set<string>();
  const staged: string[] = [];
  const assignments: string[] = [];
  for (const { line, parts } of rows(values.lacp ?? "", "lacp", report)) {
    const [id, list = "", mode, vlanSpec = "", native = ""] = parts;
    const selection = selectPorts(list);
    if (typeof selection === "string") {
      report("lacp", `Dòng ${line}: ${selection}`, line);
      continue;
    }
    const { names: members } = selection;
    const commands = switchport(mode, vlanSpec, native, vlans);
    const assigned = members.find((member) => usedPorts.has(member));
    if (parts.length > 5 || !integerInRange(id, 1, variant.maxLag) || groups.has(id) ||
      members.length < 2 || members.length > 8 ||
      members.some((member) => !allowedPorts.has(member)) ||
      new Set(members.map((member) => allowedPorts.get(member))).size !== 1) {
      report("lacp", `Dòng ${line}: chọn nhóm 1–${variant.maxLag} chưa dùng và 2–8 cổng khác nhau, cùng loại trong danh mục.`, line);
      continue;
    }
    if (assigned) {
      report("lacp", `Dòng ${line}: cổng ${assigned} đã được gán ở dải cổng hoặc nhóm LACP khác.`, line);
      continue;
    }
    if (typeof commands === "string") {
      report("lacp", `Dòng ${line}: ${commands}`, line);
      continue;
    }
    groups.add(id);
    for (const member of members) {
      usedPorts.add(member);
      staged.push(member);
      assignments.push(`interface ${member}`, ` channel-group ${id} mode auto`, " exit");
    }
    assignments.push(`interface port-channel ${id}`, ...(stacked ? [" shutdown"] : []), ...commands, " exit");
  }
  if (!stacked) lines.push(...staged.flatMap((port) => [`interface ${port}`, " shutdown", " exit"]));
  lines.push(...assignments);
  for (const [id, { address }] of vlans) {
    if (address) lines.push(`interface vlan ${id}`, ` ip address ${address.address} ${address.mask}`, " exit");
  }
  return {
    lines, staged, trunks, hasPortRange,
    switching: {
      vlans: [...vlans].map(([id, { name }]) => ({ id, name })),
      usedPorts,
      lag: { groups, minId: 1, maxId: variant.maxLag, maxMembers: 8 },
    },
  };
}

function block(title: string, lines: string[], file?: Block["file"]): Block {
  return { title, file, cli: ["configure terminal", ...lines, "end", ""].join("\n") };
}

function generate(input: ProjectInput, target: DeviceCatalogEntry): PlatformOutput {
  return render(input, target, false);
}

export function renderCatalyst1300Stack(input: ProjectInput, target: DeviceCatalogEntry): PlatformOutput {
  return render(input, target, true);
}

function render(input: ProjectInput, target: DeviceCatalogEntry, stacked: boolean): PlatformOutput {
  const variant = variants.find(({ device }) => [input.device, target].every((entry) =>
    entry.vendor === device.vendor && entry.model === device.model && entry.version === device.version && entry.build === device.build));
  const stackDevice = stacked && variant ? catalyst1300StackDevice(variant.device) : undefined;
  if (!variant || target.os !== os || (stacked && !stackDevice)) {
    return { issues: [{ path: "device.version", section: "device", severity: "error", message: "Tổ hợp Catalyst và firmware này chưa được hỗ trợ." }],
      blocks: [], preflight: [], checks: [] };
  }
  const values = input.platform ?? {};
  const issues: Issue[] = [];
  const report = (section: Issue["section"]): Report => (key, message, line) =>
    issues.push({ path: `platform.${key}`, section, severity: "error", message, ...(line === undefined ? {} : { line }) });
  const hostname = input.device.hostname;
  const hostnameValid = validHostname(hostname) && /^[A-Za-z]/.test(hostname);
  if (!hostnameValid) {
    issues.push({ path: "device.hostname", section: "device", severity: "error", message: "Nhập hostname 1–24 ký tự ASCII, bắt đầu bằng chữ cái." });
  }
  const dns = servers(values.dns ?? "", 8, "dns", report("baseline"));
  const sntp = servers(values.sntp ?? "", 2, "sntp", report("baseline"));
  const baselineReady = issues.length === 0;
  const baseline = [`hostname ${hostname}`, "no ip http server", "no ip telnet server", "logging on", "logging buffered 1000 informational"];
  if (dns.length) baseline.push(`ip name-server ${dns.join(" ")}`, "ip domain lookup");
  if (sntp.length) baseline.push("no sntp server", ...sntp.map((address) => `sntp server ${address} poll`),
    "sntp unicast client enable", "clock source sntp");
  const product = stacked ? "Catalyst 1300 Stack" : variant.xSeries ? "Catalyst 1300X" : "Catalyst 1200/1300";
  const blocks = baselineReady ? [block(`Cisco · Baseline ${product}`, baseline)] : [];
  const requestedNetwork = [values.vlans, values.ports, values.lacp].some((value) => value?.trim());
  const { lines, staged, trunks, hasPortRange, switching } = network(values, { ...variant, device: stackDevice ?? variant.device }, report("interfaces"), stacked);
  if (requestedNetwork && !stacked && values.factoryReviewed !== "yes") {
    report("interfaces")("factoryReviewed", "Xác nhận switch xuất xưởng, console độc lập, cáp dữ liệu đang rời và các cổng đã chọn ở chế độ network.");
  }
  const networkReady = hostnameValid && lines.length > 0 && !issues.some(({ section }) => section === "interfaces");
  const networkDesigned = hostnameValid && lines.length > 0 &&
    !issues.some(({ section, path }) => section === "interfaces" && path !== "platform.factoryReviewed" && path !== "platform.routingIntent");
  const networkBlock = networkDesigned ? block(`Cisco · VLAN, SVI và LACP ${product}`, lines, "02-interfaces.cli") : undefined;
  if (networkReady && networkBlock) blocks.push(networkBlock);
  if (networkReady && staged.length && target.model === "C1300-48P-4X") {
    issues.push({ path: "platform.lacp", section: "interfaces", severity: "warning",
      message: "Cisco CSCww15606 ghi nhận LAG trên C1300-48P-4X có thể mất khoảng 5 phút để chuyển tiếp lại sau chuyển trạng thái STP." });
  }

  const docs = variant.docs;
  const control = (code: string, label: string, value: string, evidence: string, url: string,
    status: BaselineItem["status"] = baselineReady ? "emit" : "missing"): BaselineItem => ({
    id: code, code, label, group: product, value, status,
    source: status === "manual" ? "Thiết kế quản trị" : "Baseline khuyến nghị", criterion: value, evidence, url,
  });
  const controls = [
    control("CAT-SYS-01", "Hostname", hostname, "Đối chiếu prompt và running-config.", docs.system),
    control("CAT-ADM-01", "HTTP thường", "Tắt", "Kiểm tra show ip http.", docs.web),
    control("CAT-ADM-02", "Telnet", "Tắt", "Kiểm tra running-config và thử kết nối từ mạng quản trị.", docs.telnet),
    control("CAT-ADM-03", "HTTPS và SSH", "Kiểm tra truy cập quản trị, chứng chỉ và xác thực", "Kiểm tra show ip https và thử đăng nhập bằng đường quản trị riêng.", docs.web, "manual"),
    control("CAT-LOG-01", "Nhật ký cục bộ", "1000 bản ghi · Informational", "Kiểm tra show logging.", docs.logs),
    control("CAT-OPS-01", "DNS", dns.join(", ") || "Chưa nhập", "Kiểm tra show hosts và thử phân giải tên.", docs.dns, dns.length && baselineReady ? "emit" : "missing"),
    control("CAT-OPS-02", "SNTP", sntp.join(", ") || "Thiết bị mới có 5 máy chủ công cộng mặc định",
      "Kiểm tra danh sách bằng show sntp configuration và trạng thái bằng show sntp status.",
      docs.sntp, sntp.length && baselineReady ? "emit" : "missing"),
  ];
  return {
    issues, blocks, controls, switching,
    ...(networkBlock && !networkReady ? { previewBlocks: [{ ...networkBlock, file: "02-interfaces.cli" }] } : {}),
    preflight: ["show version", "show inventory", ...(variant.stackable ? ["show stack", "show stack configuration"] : []),
      "show interfaces status", "show vlan", "show vlan internal usage", "show interfaces port-channel",
      "show running-config", ...(stacked ? ["show ip interface"] : []), "show ip route", "show ip http", "show ip https", "show sntp configuration"],
    checks: [
      stacked ? "Nạp một lần qua console của unit Active. Giữ cáp dữ liệu rời và kiểm tra truy cập HTTPS trước khi chuyển sang quản trị từ xa."
        : `Xác nhận ${target.model}, firmware ${target.version}, unit 1/slot 0 và trạng thái xuất xưởng. Nạp qua console, giữ cáp dữ liệu rời và kiểm tra truy cập HTTPS trước khi chuyển sang quản trị từ xa.`,
      ...(variant.stackable && !stacked ? ["Dùng show stack và show stack configuration để xác nhận switch standalone và các cổng đã chọn ở chế độ network."] : []),
      ...(variant.uplink === "sfpPlus" ? [
        variant.stackable
          ? `Dùng show interfaces status để đối chiếu ${stacked ? "tên uplink theo unit" : "tên te1/0"} và tốc độ 10 GbE của uplink ${variant.xSeries ? "SFP28" : "SFP+"}. Với LACP, kiểm tra module và tốc độ từng member ở cả hai đầu.`
          : "Dùng show interfaces status để đối chiếu tên CLI của SFP+. Profile này xuất CLI cho cổng RJ45.",
      ] : []),
      ...(variant.mixed5G ? ["Đối chiếu ánh xạ CLI của các cổng RJ45 1/5 GbE bằng show interfaces status. Wizard xuất CLI cho uplink 10 GbE đã đối chiếu."] : []),
      ...(variant.uplink === "combo" ? ["Mỗi uplink combo là một interface. Chọn một môi trường RJ45 hoặc SFP cho từng cổng và đối chiếu tốc độ thực tế trước khi dùng LACP."] : []),
      ...(variant.uplink === "integrated10G" ? [
        "Mọi cổng 10 GbE đều có thể được gán cho stack. Đối chiếu vai trò network của từng cổng được chọn. Cổng quản trị OOB dùng riêng.",
        "Các cổng te1/0/21–24 dùng một môi trường RJ45 hoặc SFP+ cho mỗi interface. Với LACP, đối chiếu cùng tốc độ và loại media thực tế ở hai đầu.",
        ...(staged.length ? ["Dùng show interfaces advertise <interface> để đối chiếu chế độ và tốc độ thương lượng giữa Port-Channel và các member trước khi bật cổng."] : []),
      ] : []),
      sntp.length
        ? "Cấu hình thay danh sách SNTP bằng các máy chủ đã nhập. Xác nhận danh sách bằng show sntp configuration và kiểm tra đồng bộ bằng show sntp status."
        : "Cấu hình xuất xưởng có 5 máy chủ SNTP công cộng. Đối chiếu danh sách bằng show sntp configuration trước khi kết nối mạng.",
      ...(networkReady ? [
        "IP routing bật mặc định. Dùng show ip route để kiểm tra các mạng kết nối trực tiếp và đối chiếu yêu cầu phân đoạn, kể cả đường đi từ VLAN quản trị mặc định.",
        "Dùng show vlan, show interfaces switchport và show interfaces port-channel để kiểm tra RSTP, native/allowed VLAN, IP quản trị và các VLAN nội bộ. Chia lệnh khi vượt 1000 dòng mỗi lần dán.",
      ] : []),
      ...(networkReady && hasPortRange ? [
        "Lệnh trong interface range chạy riêng trên từng cổng. Dừng khi có lỗi trên bất kỳ cổng nào. Đối chiếu mode, VLAN và trạng thái shutdown nếu dùng trunk trên từng cổng trước khi đấu nối hoặc bật cổng.",
      ] : []),
      ...(networkReady && trunks.length ? [
        `Các cổng trunk ${trunks.join(", ")} đang shutdown. Đối chiếu mode, native VLAN và allowed VLAN ở hai đầu trước khi bật từng cổng bằng no shutdown.`,
      ] : []),
      ...(networkReady && staged.length && stacked ? [
        `Đã sinh shutdown trên Port-Channel. Giữ cáp dữ liệu của các cổng ${staged.join(", ")} rời trong lúc tạo nhóm và đối chiếu VLAN/LACP ở hai đầu.`,
        "Chuẩn bị đầu đối diện phát LACP. Nối cáp đầu tiên, bật Port-Channel bằng no shutdown rồi kiểm tra show interfaces port-channel po<ID>. Đối chiếu LACP Partner System ID và trạng thái synchronization, collecting, distributing bằng show lacp ethernet <cổng> và show lacp ethernet <cổng> protocol-state. Xác minh từng đường trước khi nối đường tiếp theo.",
        "Nếu LACP hoặc VLAN không khớp, rút cáp vừa nối. Nếu cần cô lập cả nhóm, shutdown Port-Channel và kiểm tra link đã ngừng chuyển tiếp.",
      ] : networkReady && staged.length ? [
        `Các cổng ${staged.join(", ")} đang shutdown. Cisco có thể cho một cổng tham gia nhóm khi chưa nhận LACP PDU. Chuẩn bị peer chủ động phát LACP rồi bật một cổng bằng interface <cổng> và no shutdown.`,
        "Dùng show lacp ethernet <cổng> để xác nhận Partner System ID đúng thiết kế và khác 0, cùng trạng thái synchronization, collecting và distributing trên liên kết. Chỉ bật cổng tiếp theo khi kiểm tra đạt. Nếu kiểm tra thất bại, shutdown cổng vừa bật và kiểm tra cấu hình hai đầu.",
      ] : []),
      ...(networkReady && staged.length && target.model === "C1300-48P-4X" ? [
        "Đối chiếu CSCww15606 trong release notes và kiểm tra thời gian LAG chuyển tiếp lại sau khi STP đổi trạng thái trong lab.",
      ] : []),
      "Kiểm tra cấu hình và truy cập qua console rồi lưu theo quy trình bàn giao.",
    ],
  };
}

const fields: PlatformAdapter["fields"] = [
    { key: "dns", label: "DNS IPv4", hint: "Tối đa 8 IPv4 unicast, cách nhau bằng khoảng trắng." },
    { key: "sntp", label: "SNTP IPv4", hint: "Tối đa 2 IPv4 unicast, cách nhau bằng khoảng trắng." },
    { key: "vlans", label: "VLAN và SVI", section: "interfaces", multiline: true, hint: "ID,Tên[,IPv4/CIDR]. Ví dụ 20,USERS,192.0.2.1/24." },
    { key: "routingIntent", label: "Định tuyến giữa các SVI", section: "interfaces",
      hint: "IP routing bật mặc định. Xác nhận theo thiết kế khi khai báo nhiều SVI IPv4.",
      options: [{ value: "enabled", label: "Cho phép định tuyến IPv4 giữa các SVI" }] },
    { key: "ports", label: "Cổng access hoặc trunk", section: "interfaces", multiline: true,
      hint: "Cổng hoặc dải,mode,VLAN[+VLAN][,native]." },
    { key: "lacp", label: "Nhóm LACP", section: "interfaces", multiline: true,
      hint: "ID,cổng hoặc dải,mode,VLAN[+VLAN][,native]. Ví dụ 1,1-2,trunk,20+30,20. Dùng + giữa các cổng hoặc dải rời." },
    { key: "factoryReviewed", label: "Xác nhận thiết bị xuất xưởng", section: "interfaces",
      options: [{ value: "yes", label: "Đã kiểm tra switch standalone, cổng ở chế độ network, console và cáp rời" }] },
];

export const catalystSmart: PlatformAdapter = {
  devices: variants.map(({ device }) => device),
  fields,
  fieldsForDevice(device) {
    const [first, second] = device.ports.filter(({ physical }) => physical);
    return fields.map((field) => {
      if (field.key === "lacp" && first && second) return { ...field,
        hint: `ID,cổng hoặc dải,mode,VLAN[+VLAN][,native]. Ví dụ 1,${first.name}+${second.name},trunk,20+30,20. Dùng + giữa các cổng hoặc dải rời.` };
      return field;
    });
  },
  generate,
};
