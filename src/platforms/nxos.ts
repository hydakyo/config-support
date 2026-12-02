import type { BaselineItem, Block, DeviceCatalogEntry, Issue, ProjectInput, Source } from "../model.ts";
import type { PlatformAdapter, PlatformOutput } from "../platform.ts";
import { portNameMap, resolvePortSelection } from "../portRange.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname, type ParsedAddress } from "../validator.ts";

const ciscoDocs = "https://www.cisco.com/c/en/us/td/docs";
const releases = [
  { version: "10.4(8)M", train: "104x", releaseSlug: "1048", scaleSlug: "1048" },
  { version: "10.6(4)M", train: "106x", releaseSlug: "1064M", scaleSlug: "1064m" },
  { version: "10.3(9)M", train: "103x", releaseSlug: "1039", scaleSlug: "1039" },
  { version: "10.4(3)F", train: "104x", releaseSlug: "1043", scaleSlug: "1043" },
] as const;

function releaseDocs({ train, releaseSlug, scaleSlug }: (typeof releases)[number]) {
  const base = `${ciscoDocs}/dcn/nx-os/nexus9000/${train}`;
  const legacy = train === "103x";
  const system = legacy
    ? `${base}/configuration/system-management/cisco-nexus-9000-series-nx-os-system-management-configuration-guide-103x`
    : `${ciscoDocs}/switches/datacenter/nexus9000/sw/${train}/config-guides/${train === "106x" ? "sys-mgmt/" : ""}cisco-nexus-9000-series-nx-os-system-management-configuration-guide-release-${train}`;
  const fundamentals = `${base}/configuration/fundamentals/cisco-nexus-9000-${legacy ? "" : "series-"}nx-os-fundamentals-configuration-guide-${legacy ? "" : "release-"}${train}`;
  const interfaces = `${base}/configuration/interfaces/cisco-nexus-9000-${legacy ? "" : "series-"}nx-os-interfaces-configuration-guide-${legacy ? "" : "release-"}${train}`;
  const dns = `${base}/${train === "106x" ? "configuration/" : ""}unicast-routing-configuration/cisco-nexus-9000-series-nx-os-unicast-routing-configuration-guide${legacy ? "-release-103x" : ""}`;
  return {
    release: `${base}/release-notes/cisco-nexus-9000-nxos-release-notes-${releaseSlug}.html`,
    scale: `${base}/configuration/scalability/cisco-nexus-9000-series-nx-os-verified-scalability-guide-${scaleSlug}.html`,
    identity: `${fundamentals}/m-basic-device-management.html`,
    terminal: `${fundamentals}/m-configuring-terninal-settings.html`,
    ssh: `${base}/configuration/security/cisco-nexus-9000-series-nx-os-security-configuration-guide-release-${train}/m-configuring-ssh-and-telnet.html`,
    logging: `${system}/m-configuring-system-message-logging${train === "104x" ? "" : "-10x"}.html`,
    ntp: `${system}/m-configuring-ntp-10x.html`,
    dns: `${dns}/m_configuring_dns.html`,
    vlan: `${base}/configuration/layer-2-switching/cisco-nexus-9000-${legacy ? "" : "series-"}nx-os-layer-2-switching-configuration-guide-${train}/m-configuring-vlans.html`,
    l2: `${interfaces}/${legacy ? "b-cisco-nexus-9000-nx-os-interfaces-configuration-guide-93x_chapter_0100" : "m_configuring_layer_2_interfaces_9x"}.html`,
    lacp: `${interfaces}/${legacy ? "b-cisco-nexus-9000-nx-os-interfaces-configuration-guide-93x_chapter_010000" : "m_configuring_port_channels_93x"}.html`,
    svi: `${interfaces}/${legacy ? "b-cisco-nexus-9000-nx-os-interfaces-configuration-guide-93x_chapter_0101" : "m_configuring_layer_3_interfaces_9x"}.html`,
    vxlan: `${base}/configuration/vxlan/cisco-nexus-9000-series-nx-os-vxlan-configuration-guide-release-${train}/m_configuring_vxlan_93x.html`,
  };
}

const fxReleases = ["10.4(8)M", "10.6(4)M"] as const;
const models: { model: string; downlink?: string; uplink: string; uplinks: number; maxSvis: number;
  hardware: string; versions: readonly (typeof releases)[number]["version"][]; hardwareCheck?: string }[] = [
  {
    model: "N9K-C93180YC-FX3", downlink: "SFP28 · 100M/1/10/25 GbE", uplink: "QSFP28 · 10/25/40/50/100 GbE",
    uplinks: 6, maxSvis: 510, versions: [...fxReleases, "10.4(3)F"],
    hardware: `${ciscoDocs}/dcn/hw/nx-os/nexus9000/93180yc-fx3/cisco-nexus-93180yc-fx3-nx-os-mode-switch-hardware-installation-guide/m_overview1.html`,
  },
  {
    model: "N9K-C93108TC-FX3", downlink: "BASE-T · 100M/1/10 GbE", uplink: "QSFP28 · 40/100 GbE",
    uplinks: 6, maxSvis: 510, versions: fxReleases,
    hardware: `${ciscoDocs}/switches/datacenter/nexus9000/hw/n93108tc-fx3/cisco-nexus-93108tc-fx3-nx-os-mode-switch-hardware-installation-guide/m_overview1.html`,
  },
  {
    model: "N9K-C93180YC-FX", downlink: "SFP28 · 1/10/25 GbE", uplink: "QSFP28 · 40/100 GbE",
    uplinks: 6, maxSvis: 1000, versions: fxReleases,
    hardware: `${ciscoDocs}/switches/datacenter/nexus9000/hw/n93180ycfx_hig/guide/b_n93180ycFX_nxos_hardware_installation_guide/b_n93180ycFX_nxos_hardware_installation_guide_chapter_01010.html`,
    hardwareCheck: "Đối chiếu các cổng SFP28 đã chọn đang ở chế độ Ethernet. Profile không chuyển đổi cổng Fibre Channel hoặc cấu hình FCoE.",
  },
  {
    model: "N9K-C93180YC-EX", downlink: "SFP28 · 1/10/25 GbE", uplink: "QSFP28 · 40/100 GbE",
    uplinks: 6, maxSvis: 1000, versions: ["10.3(9)M"],
    hardware: `${ciscoDocs}/switches/datacenter/nexus9000/hw/n93180ycex_hig/guide/b_n93180ycex_nxos_mode_hardware_install_guide/b_n93180ycex_nxos_mode_hardware_install_guide_chapter_01.html`,
  },
  {
    model: "N9K-C93108TC-EX", downlink: "BASE-T · 100M/1/10 GbE", uplink: "QSFP28 · 40/100 GbE",
    uplinks: 6, maxSvis: 1000, versions: ["10.3(9)M"],
    hardware: `${ciscoDocs}/switches/datacenter/nexus9000/hw/n93108tcex_hig/guide/b_c93108tcex_nxos_mode_hardware_install_guide/b_c93108tcex_nxos_mode_hardware_install_guide_chapter_01.html`,
  },
  {
    model: "N9K-C93240YC-FX2", downlink: "SFP28 · 1/10/25 GbE", uplink: "QSFP28 · 40/100 GbE",
    uplinks: 12, maxSvis: 1000, versions: fxReleases,
    hardware: `${ciscoDocs}/switches/datacenter/nexus9000/hw/n93240ycfx2_hig/guide/b_n93240YC-FX2_nxos_hardware_installation_guide/b_n93240YC-FX2_nxos_hardware_installation_guide_chapter_01.html`,
    hardwareCheck: "Kiểm tra Ethernet1/49–60 theo cấu hình cổng thực tế. Nếu dùng module SFP-10G-T-X, đối chiếu giới hạn vị trí và module liền kề theo chiều airflow trong tài liệu phần cứng.",
  },
  {
    model: "N9K-C9336C-FX2", uplink: "QSFP28 · 40/100 GbE",
    uplinks: 36, maxSvis: 1000, versions: fxReleases,
    hardware: `${ciscoDocs}/switches/datacenter/nexus9000/hw/n9336cfx2_hig/guide/b_n9336cFX2_nxos_hardware_installation_guide/b_n9336cFX2_nxos_hardware_installation_guide_chapter_01.html`,
  },
];

const devices = models.flatMap(({ model, downlink, uplink, uplinks, maxSvis, hardware, versions, hardwareCheck }) => {
  const downlinks = downlink ? 48 : 0;
  return releases.filter(({ version }) => versions.includes(version)).map((release) => {
    const docs = releaseDocs(release);
    const sources: Source[] = [
      { label: `Cisco · NX-OS ${release.version} và PID được hỗ trợ`, url: docs.release },
      { label: `Cisco · Giới hạn Nexus NX-OS ${release.version}`, url: docs.scale },
      { label: `Cisco · Cổng vật lý và tốc độ ${model}`, url: hardware },
      { label: "Cisco · Hostname", url: docs.identity },
      { label: "Cisco · Console và VTY", url: docs.terminal },
      { label: "Cisco · SSH và Telnet", url: docs.ssh },
      { label: "Cisco · Local syslog", url: docs.logging },
      { label: "Cisco · NTP", url: docs.ntp },
      { label: "Cisco · DNS", url: docs.dns },
      { label: "Cisco · VLAN và khoảng dự trữ", url: docs.vlan },
      { label: "Cisco · Layer 2 access/trunk", url: docs.l2 },
      { label: "Cisco · Port-channel và LACP", url: docs.lacp },
      { label: "Cisco · VLAN interface IPv4", url: docs.svi },
      { label: "Cisco · Ánh xạ VLAN sang VXLAN VNI", url: docs.vxlan },
    ];
    const catalog: DeviceCatalogEntry = {
      vendor: "cisco", os: "NX-OS", model, version: release.version, build: "",
      product: `Nexus ${model}`,
      ports: Array.from({ length: downlinks + uplinks }, (_, index) => {
        const isDownlink = downlink !== undefined && index < downlinks;
        return {
          name: `Ethernet1/${index + 1}`, label: `${index + 1}`,
          media: isDownlink ? downlink : uplink,
          role: isDownlink ? "Downlink" : "Uplink", physical: true, lacp: true, vlan: true,
          verification: "Cổng vật lý, không breakout. Đối chiếu tốc độ theo cáp, module và transceiver.",
        };
      }),
      reservedNames: ["mgmt0"],
      sources,
    };
    return { catalog, docs, maxSvis, hardwareCheck };
  });
});

type Report = (key: string, message: string, line?: number) => void;

export function nxosRows(raw: string, field: string, report: Report): { row: number; values: string[] }[] {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (/[^\x20-\x7e\n]/.test(normalized)) {
    report(field, "Dùng ký tự ASCII in được và mỗi mục trên một dòng.");
    return [];
  }
  return normalized.split("\n").flatMap((line, index) =>
    line.trim() ? [{ row: index + 1, values: line.split(",").map((part) => part.trim()) }] : [],
  );
}

function servers(raw: string, max: number, field: string, report: Report): string[] {
  if (!raw) return [];
  const addresses = raw.split(/[ ,]+/).filter(Boolean);
  if (!addresses.length || addresses.length > max || !addresses.every(isUnicastIpv4) ||
    new Set(addresses).size !== addresses.length) {
    report(field, `Nhập tối đa ${max} địa chỉ IPv4 unicast khác nhau, cách nhau bằng khoảng trắng.`);
    return [];
  }
  return addresses;
}

export function nxosSwitchport(mode: string, vlans: string, native: string,
  declared: Pick<ReadonlyMap<string, unknown>, "has">): { lines: string[]; vlanCount: number } | undefined {
  if (mode === "access" && !native && declared.has(vlans)) {
    return { lines: [" switchport", " switchport mode access", ` switchport access vlan ${vlans}`], vlanCount: 1 };
  }
  if (mode !== "trunk") return undefined;
  const allowed = vlans.split("+");
  if (!allowed.includes(native) || !allowed.every((id) => declared.has(id)) ||
    new Set(allowed).size !== allowed.length) return undefined;
  allowed.sort((a, b) => Number(a) - Number(b));
  return {
    lines: [" switchport", " switchport mode trunk", ` switchport trunk native vlan ${native}`,
      ` switchport trunk allowed vlan ${allowed.join(",")}`],
    vlanCount: allowed.length,
  };
}

interface VlanConfig {
  name: string;
  cidr: string;
  address?: ParsedAddress;
}

export function nxosVniMappings(raw: string, report: Report) {
  const bindings = new Map<string, string>();
  const used = new Set<string>();
  for (const { row, values } of nxosRows(raw, 'vxlanVnis', report)) {
    const [vlan, vni = ''] = values;
    if (values.length !== 2 || !integerInRange(vlan, 2, 3967) || !integerInRange(vni, 1, 16_777_214)) {
      report('vxlanVnis', `Dòng ${row}: nhập VLAN 2–3967 và VNI 1–16777214.`, row);
    } else if (bindings.has(vlan) || used.has(vni)) {
      report('vxlanVnis', `Dòng ${row}: VLAN hoặc VNI đã có trong một ánh xạ khác.`, row);
    } else {
      bindings.set(vlan, vni);
      used.add(vni);
    }
  }
  return bindings;
}

function networkCommands(input: Record<string, string>, { catalog: device, maxSvis }: (typeof devices)[number], report: Report) {
  const vlans = new Map<string, VlanConfig>();
  const names = new Set(["default"]);
  for (const { row, values } of nxosRows(input.vlans ?? "", "vlans", report)) {
    const [id, name = "", cidr = ""] = values;
    const address = parseCidr(cidr);
    if (values.length > 3 || !integerInRange(id, 2, 3967) || !/^[A-Za-z0-9]{1,32}$/.test(name) ||
      (cidr && !address)) {
      report("vlans", `Dòng ${row}: nhập VLAN 2–3967, tên 1–32 chữ hoặc số và địa chỉ host IPv4/CIDR nếu cần SVI.`, row);
    } else if (vlans.has(id) || names.has(name.toLowerCase())) {
      report("vlans", `Dòng ${row}: ID hoặc tên VLAN trùng hoặc dành riêng.`, row);
    } else if (address && [...vlans.values()].some((item) =>
      item.address && item.address.first <= address.last && address.first <= item.address.last,
    )) {
      report("vlans", `Dòng ${row}: subnet SVI chồng lấn với một VLAN khác.`, row);
    } else {
      names.add(name.toLowerCase());
      vlans.set(id, { name, cidr, address });
    }
  }

  const vnis = nxosVniMappings(input.vxlanVnis ?? '', report);
  for (const id of vnis.keys()) if (!vlans.has(id)) vlans.set(id, { name: '', cidr: '' });

  // NX-OS also creates VLAN 1's default SVI when enabling interface-vlan.
  if ([...vlans.values()].filter(({ address }) => address).length >= maxSvis) {
    report("vlans", `Tối đa ${maxSvis - 1} SVI tùy chỉnh, dành một SVI cho VLAN 1 trong giới hạn ${maxSvis} của ${device.model}.`);
  }
  const ports = new Map(device.ports.map((port) => [port.name, port]));
  const eligibleNames = portNameMap(device.ports);
  const used = new Set<string>();
  const portCommands: string[] = [];
  const enablePorts: string[] = [];
  let virtualPorts = 0;
  let logicalPorts = 0;
  const validDescription = (description: string) => /^[A-Za-z0-9_. -]{0,64}$/.test(description);
  const descriptionLine = (description: string) => description ? [` description ${description}`] : [];
  for (const { row, values } of nxosRows(input.ports ?? "", "ports", report)) {
    const [selection, mode, id = "", native = "", description = ""] = values;
    const selectedPorts = resolvePortSelection(selection, eligibleNames, device.os);
    const config = nxosSwitchport(mode, id, native, vlans);
    if (typeof selectedPorts === "string") {
      report("ports", `Dòng ${row}: ${selectedPorts} Model này có Ethernet1/1–${ports.size}.`, row);
      continue;
    }
    if (values.length > 5 || !config || !validDescription(description)) {
      report("ports", `Dòng ${row}: nhập mode access hoặc trunk, VLAN đã khai báo và mô tả ASCII tối đa 64 ký tự. Trunk cần native VLAN thuộc danh sách allowed.`, row);
      continue;
    }
    const conflict = selectedPorts.names.find((port) => used.has(port));
    if (conflict) {
      report("ports", `Dòng ${row}: cổng ${conflict} đã được gán ở dòng khác.`, row);
      continue;
    }
    for (const port of selectedPorts.names) {
      used.add(port);
      virtualPorts += config.vlanCount;
      logicalPorts += config.vlanCount;
      portCommands.push(`interface ${port}`, " shutdown", ...descriptionLine(description), ...config.lines, " exit");
      enablePorts.push(port);
    }
  }

  const groups = new Set<string>();
  const aggregateCommands: string[] = [];
  const enableAggregates: string[] = [];
  for (const { row, values } of nxosRows(input.lacp ?? "", "lacp", report)) {
    const [id, lacpMode, spec = "", mode, vlanIds = "", native = "", description = ""] = values;
    const selection = resolvePortSelection(spec, eligibleNames, device.os);
    if (typeof selection === "string") {
      report("lacp", `Dòng ${row}: ${selection}`, row);
      continue;
    }
    const { names: members } = selection;
    const conflict = members.find((member) => used.has(member));
    if (conflict) {
      report("lacp", `Dòng ${row}: cổng ${conflict} đã được gán ở cấu hình access/trunk hoặc nhóm LACP khác.`, row);
      continue;
    }
    const config = nxosSwitchport(mode, vlanIds, native, vlans);
    if (values.length > 7 || !integerInRange(id, 1, 4096) || groups.has(id) ||
      (lacpMode !== "active" && lacpMode !== "passive") || !config ||
      members.length < 2 || members.length > 16 || members.some((member) => !ports.get(member)?.lacp) ||
      new Set(members.map((member) => ports.get(member)?.media)).size !== 1 || !validDescription(description)) {
      report("lacp", `Dòng ${row}: chọn ID 1–4096 chưa dùng, active/passive, 2–16 cổng cùng loại chưa gán và VLAN hợp lệ.`, row);
      continue;
    }
    groups.add(id);
    virtualPorts += config.vlanCount * members.length;
    logicalPorts += config.vlanCount;
    const aggregate = `port-channel ${id}`;
    aggregateCommands.push(`interface ${aggregate}`, " shutdown", ...descriptionLine(description), ...config.lines, " exit");
    enableAggregates.push(aggregate);
    for (const member of members) {
      used.add(member);
      aggregateCommands.push(`interface ${member}`, " shutdown", ...config.lines, ` channel-group ${id} mode ${lacpMode}`, " exit");
      enablePorts.push(member);
    }
  }
  const unusedPorts = ports.size - used.size;
  if (virtualPorts + unusedPorts > 48000 || logicalPorts + unusedPorts > 22000) {
    report("vlans", `Vượt giới hạn Rapid PVST+ của ${device.model} khi tính VLAN trên cổng vật lý và cổng logic.`);
  }

  const vlanCommands: string[] = [];
  const sviCommands: string[] = [];
  const enableSvis: string[] = [];
  for (const [id, item] of [...vlans].sort(([a], [b]) => Number(a) - Number(b))) {
    const vni = vnis.get(id);
    vlanCommands.push(`vlan ${id}`, ...(item.name ? [` name ${item.name}`] : []), ...(vni ? [` vn-segment ${vni}`] : []), " exit");
    if (item.address) {
      sviCommands.push(`interface vlan ${id}`, " shutdown", ` ip address ${item.cidr}`, " exit");
      enableSvis.push(`vlan ${id}`);
    }
  }
  const commands = [
    ...(vnis.size ? ["feature nv overlay", "feature vn-segment-vlan-based"] : []),
    ...vlanCommands,
    ...(groups.size ? ["feature lacp"] : []),
    ...portCommands,
    ...aggregateCommands,
    ...(sviCommands.length ? ["feature interface-vlan", ...sviCommands] : []),
    ...[...enableSvis, ...enableAggregates, ...enablePorts].flatMap((name) => [`interface ${name}`, " no shutdown", " exit"]),
  ];
  return {
    commands,
    switching: {
      vlans: [...vlans].map(([id, { name }]) => ({ id, name })),
      usedPorts: used,
      lag: { groups, minId: 1, maxId: 4096, maxMembers: 16 },
    },
  };
}

export function nxosBlock(title: string, lines: string[], file?: Block["file"]): Block {
  return { title, file, cli: ["configure terminal", ...lines, "end", ""].join("\n") };
}

function nxosProfile(target: Pick<DeviceCatalogEntry, "vendor" | "model" | "version" | "build">) {
  return devices.find(({ catalog }) => catalog.vendor === target.vendor && catalog.model === target.model &&
    catalog.version === target.version && catalog.build === target.build);
}

export function nxosSviLimit(target: DeviceCatalogEntry) {
  return nxosProfile(target)?.maxSvis;
}

function generate(input: ProjectInput, target: DeviceCatalogEntry): PlatformOutput {
  const match = nxosProfile(input.device);
  if (!match || target.vendor !== match.catalog.vendor || target.os !== match.catalog.os ||
    target.model !== match.catalog.model || target.version !== match.catalog.version || target.build !== match.catalog.build) {
    return { issues: [{ path: "device.version", message: "Tổ hợp Nexus/NX-OS này chưa hỗ trợ.", severity: "error", section: "device" }],
      blocks: [], preflight: [], checks: [] };
  }
  const { catalog: device, docs, hardwareCheck } = match;
  const values = input.platform ?? {};
  const vxlanRequested = Boolean(values.vxlanVnis?.trim());
  const blocks: Block[] = [];
  const issues: Issue[] = [];
  const report = (section: Issue["section"]): Report => (key, message, line) =>
    issues.push({ path: `platform.${key}`, section, message, severity: "error", ...(line === undefined ? {} : { line }) });
  const hostname = input.device.hostname;
  const hostnameValid = validHostname(hostname);
  if (!hostnameValid) {
    issues.push({ path: "device.hostname", section: "device", severity: "error", message: "Nhập hostname 1–24 ký tự ASCII, chữ, số và dấu gạch ngang." });
  }
  const baselineError = report("baseline");
  const timeout = values.timeout || "5";
  if (!integerInRange(timeout, 1, 30)) baselineError("timeout", "Nhập thời gian từ 1 đến 30 phút.");
  const dns = servers(values.dns ?? "", 6, "dns", baselineError);
  const ntp = servers(values.ntp ?? "", 2, "ntp", baselineError);
  const vrf = values.vrf || "management";
  if (vrf !== "default" && vrf !== "management") baselineError("vrf", "Chọn VRF management hoặc default.");
  const baselineReady = issues.length === 0;
  if (baselineReady) {
    const lines = [
      `switchname ${hostname}`, "no feature telnet", "logging logfile messages 6 size 4194304",
      "logging timestamp milliseconds", "line console", ` exec-timeout ${timeout}`, " exit",
      "line vty", ` exec-timeout ${timeout}`, " exit",
    ];
    if (dns.length) {
      if (vrf === "management") lines.push("vrf context management", ` ip name-server ${dns.join(" ")}`, " exit");
      else lines.push(`ip name-server ${dns.join(" ")}`);
    }
    for (const address of ntp) lines.push(`ntp server ${address} use-vrf ${vrf}`);
    blocks.push(nxosBlock("Cisco · Baseline NX-OS", lines));
  }
  const { commands: network, switching } = networkCommands(values, match, report("interfaces"));
  if (network.length && values.factoryReviewed !== "yes") {
    report("interfaces")("factoryReviewed", "Xác nhận Nexus độc lập, cổng và VLAN đã đối chiếu, cáp dữ liệu chưa kết nối.");
  }
  const networkReady = hostnameValid && network.length > 0 && !issues.some(({ section }) => section === "interfaces");
  const networkDesigned = hostnameValid && network.length > 0 &&
    !issues.some(({ section, path }) => section === "interfaces" && path !== "platform.factoryReviewed");
  const networkBlock = networkDesigned ? nxosBlock(vxlanRequested ? "Cisco · Mạng và ánh xạ VLAN–VNI" : "Cisco · VLAN, LACP và SVI NX-OS", network, "02-interfaces.cli") : undefined;
  if (networkReady && networkBlock) blocks.push(networkBlock);
  const status = baselineReady ? "emit" : "missing";
  const controls: BaselineItem[] = [
    { id: "nx-hostname", code: "NX-SYS-01", group: "Thiết bị", label: "Hostname", value: hostname || "Chưa nhập",
      source: "Người dùng nhập", status, criterion: "Tên duy nhất theo danh mục thiết bị.",
      evidence: "Đối chiếu prompt và running-config.", url: docs.identity },
    { id: "nx-vty", code: "NX-ADM-01", group: "Quản trị", label: "Timeout console và VTY",
      value: `${timeout} phút`, source: values.timeout ? "Người dùng nhập" : "Profile nội bộ", status,
      criterion: "Phiên hết hạn khi không thao tác.", evidence: "Kiểm tra console và cấu hình line vty.", url: docs.terminal },
    { id: "nx-telnet", code: "NX-ADM-02", group: "Quản trị", label: "Telnet", value: "Tắt",
      source: "Profile nội bộ", status, criterion: "Không nhận phiên Telnet.",
      evidence: "Đối chiếu show feature và thử truy cập từ mạng quản trị.", url: docs.ssh },
    { id: "nx-ssh", code: "NX-ADM-03", group: "Quản trị", label: "SSHv2 và xác thực", value: "Theo thiết kế",
      source: "Profile nội bộ", status: "manual", criterion: "Xác minh khóa máy chủ và AAA hoặc tài khoản quản trị được duyệt.",
      evidence: "Kiểm tra show ssh server và thử đăng nhập qua đường quản trị độc lập.", url: docs.ssh },
    { id: "nx-log", code: "NX-LOG-01", group: "Vận hành", label: "Nhật ký tại thiết bị", value: "Informational · 4 MiB · mili giây",
      source: "Profile nội bộ", status, criterion: "Ghi nhật ký hệ thống có timestamp và dung lượng file được giới hạn.",
      evidence: "Kiểm tra show logging info và show logging timestamp.", url: docs.logging },
    ...[
      { id: "ntp", code: "NX-OPS-01", label: "NTP", list: ntp, url: docs.ntp, evidence: "Kiểm tra show ntp peer-status." },
      { id: "dns", code: "NX-OPS-02", label: "DNS", list: dns, url: docs.dns, evidence: "Kiểm tra show hosts và thử phân giải tên." },
    ].map(({ id, code, label, list, url, evidence }): BaselineItem => ({
      id: `nx-${id}`, code, label, group: "Vận hành", value: list.length ? `${list.join(", ")} · VRF ${vrf}` : "Chưa nhập",
      source: "Người dùng nhập", status: list.length && baselineReady ? "emit" : "missing",
      criterion: "Dùng địa chỉ được phê duyệt và có đường đi trong VRF đã chọn.", evidence, url,
    })),
  ];
  return {
    issues, blocks, controls, switching,
    ...(networkBlock && !networkReady ? { previewBlocks: [{ ...networkBlock, file: "02-interfaces.cli" }] } : {}),
    preflight: ["show version", "show inventory", "show interface status", "show vlan brief",
      "show port-channel summary", "show feature", "show vrf", ...(vxlanRequested ? ["show system vlan reserved", "show vlan vn-segment", "show running-config interface nve1"] : [])],
    checks: [
      `Đối chiếu PID ${device.model}, NX-OS ${device.version}, chế độ NX-OS độc lập, cổng vật lý chưa breakout và transceiver hợp lệ. Dùng console nếu trước đây còn dùng Telnet.`,
      "Kiểm tra VRF management/default đã có IP và reachability trước khi dùng DNS/NTP. Hoàn thiện AAA, khóa SSH, giới hạn truy cập và syslog từ xa theo thiết kế.",
      ...(vxlanRequested ? [
        "Đối chiếu license và bảng VLAN–VNI đang dùng. Xác nhận VLAN chưa thuộc vùng dự trữ, VNI phù hợp với fabric và các peer cần dùng cùng ánh xạ trước khi nạp.",
        "Gói này tạo ánh xạ Layer 2. Thiết kế NVE, underlay, BGP EVPN và phương thức replication phải được xác định theo fabric. Kiểm tra ánh xạ bằng show vlan vn-segment.",
        `Tham chiếu cấu hình VXLAN của Cisco: ${docs.vxlan}`,
      ] : []),
      ...(networkReady ? [
        ...(hardwareCheck ? [hardwareCheck] : []),
        "Giữ cáp dữ liệu rời khi nạp cấu hình qua console. Tệp dựng VLAN, port-channel và SVI trước khi bật cổng. Dừng nếu bất kỳ lệnh nào báo lỗi, rồi kiểm tra cấu hình trước khi nối cáp.",
        "Đối chiếu mode access/trunk, native và allowed VLAN hai đầu, tốc độ, duplex và STP. Ít nhất một phía LACP phải active.",
        "SVI IPv4 nằm trong VRF default; các SVI có thể định tuyến giữa các subnet. Đối chiếu chính sách phân đoạn và VLAN 1 do feature interface-vlan tạo trước khi đưa switch vào mạng.",
        "Kiểm tra show vlan brief, show interface trunk, show port-channel summary, show spanning-tree và show ip interface brief.",
      ] : []),
      "Xác nhận cấu hình và truy cập qua console rồi mới lưu startup-config theo quy trình bàn giao.",
    ],
  };
}

export const nxos: PlatformAdapter = {
  devices: devices.map(({ catalog }) => catalog),
  fields: [
    { key: "timeout", label: "Timeout console và VTY NX-OS (phút)", hint: "Mặc định 5 phút, phạm vi profile 1–30." },
    { key: "vrf", label: "VRF cho DNS/NTP NX-OS", options: [
      { value: "management", label: "management (mặc định)" },
      { value: "default", label: "default" },
    ] },
    { key: "dns", label: "DNS IPv4 NX-OS", hint: "Tối đa 6 địa chỉ, cách nhau bằng khoảng trắng." },
    { key: "ntp", label: "NTP IPv4 NX-OS", hint: "Tối đa 2 địa chỉ, cách nhau bằng khoảng trắng." },
    { key: "vlans", label: "VLAN và SVI NX-OS", section: "interfaces", multiline: true,
      hint: "Mỗi dòng ID,Tên[,IPv4/CIDR]. Ví dụ 20,Users,192.0.2.1/24 hoặc 30,Native." },
    { key: "vxlanVnis", label: "Ánh xạ VLAN–VNI Layer 2", section: "interfaces", multiline: true,
      hint: "Mỗi dòng VLAN,VNI. Ví dụ 200,10200. Khai báo tên VLAN ở bảng VLAN nếu cần." },
    { key: "ports", label: "Cổng access/trunk NX-OS", section: "interfaces", multiline: true,
      hint: "Cổng hoặc dải,mode,VLAN[+VLAN][,native][,mô tả]." },
    { key: "lacp", label: "Nhóm LACP NX-OS", section: "interfaces", multiline: true,
      hint: "ID,active/passive,cổng hoặc dải,mode,VLAN[+VLAN][,native][,mô tả]. Ví dụ 10,active,1-2,trunk,20+30,30. Dùng + giữa các cổng hoặc dải rời." },
    { key: "factoryReviewed", label: "Xác nhận cổng NX-OS", section: "interfaces",
      options: [{ value: "yes", label: "Đã đối chiếu Nexus độc lập, cổng, VLAN và cáp dữ liệu" }] },
  ],
  generate,
};
