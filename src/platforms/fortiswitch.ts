import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformField, PlatformOutput } from "../platform.ts";
import { portNameMap, resolvePortSelection } from "../portRange.ts";
import { integerInRange, validHostname } from "../validator.ts";

const docs = {
  release: (version: string) => `https://docs.fortinet.com/document/fortiswitch/${version}/fortiswitchos-release-notes/784383/introduction`,
  specs: "https://www.fortinet.com/products/ethernet-switches",
  defaults: (version: string) => `https://docs.fortinet.com/document/fortiswitch/${version}/fortiswitchos-release-notes/10296/special-notices`,
  matrix: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/742a8550-038e-11f1-8b43-d2943efe5b2f/FortiSwitch-7.6.6-Feature-Matrix.pdf",
  matrix768: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/93eddeda-6f20-11f1-a33a-02356ffb40d9/FortiSwitch-7.6.7-Feature-Matrix.pdf",
  topology: "https://docs.fortinet.com/document/fortiswitch/7.6.5/fortiswitchos-administration-guide/163696/configuring-auto-topology",
  discovery: "https://community.fortinet.com/fortiswitch-36/technical-tip-preventing-automatic-fortilink-adoption-on-standalone-fortiswitch-in-l2-extended-networks-229855",
  cloud: "https://docs.fortinet.com/document/fortilan-cloud/24.2.0/fortilan-cloud-user-guide/60914/getting-started",
  system: "https://docs.fortinet.com/document/fortiswitch/7.6.4/fortiswitchos-cli-reference/500379/config-system",
  vlans: "https://docs.fortinet.com/document/fortiswitch/7.6.5/fortiswitchos-administration-guide/146335/configuring-vlans",
  lag: "https://docs.fortinet.com/document/fortiswitch/7.6.3/fortiswitchos-administration-guide/352388/link-aggregation-groups",
};
const releases = [{ version: "7.6.6", build: "1137" }, { version: "7.6.8", build: "1164" }];
const reservedNames = ["internal", "mgmt", "fortilink", "default", "all"] as const;
const qsg108f = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/db0e275b-d07d-11eb-97f7-00505692583a/FortiSwitch-108F-Series-QSG.pdf";
const ssh108 = "https://community.fortinet.com/fortiswitch-36/troubleshooting-tip-fortiswitch-108-model-ssh-issue-in-versions-7-6-6-7-6-7-7-6-8-230193";
const qsg124f = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/67241563-25de-11eb-96b9-00505692583a/FortiSwitch-124F-Series-QSG.pdf";
const qsg148f = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/3f38a8b3-0a5f-11eb-96b9-00505692583a/FortiSwitch-148F-Series-QSG.pdf";
const qsg124g = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/1c64a2db-dd9e-11ef-8766-ca4255feedd9/FortiSwitch-124G-Series-QSG.pdf";
const accessSpecs = "https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/FortiSwitch_Secure_Access_Series.pdf";
const campusSpecs = "https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/ja_jp/fortiswitch-campus-series.pdf";
interface Hardware {
  model: string;
  accessCount: number;
  guide: string;
  specs?: string;
  dedicatedMgmt?: boolean;
  fiberAccess?: boolean;
  gigabitUplinks?: boolean;
  multigig?: boolean;
  poe?: { ports?: number; budget?: number; btPorts?: number };
}
const fs224e = { accessCount: 24, dedicatedMgmt: true, gigabitUplinks: true, specs: accessSpecs,
  guide: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/e80c525a-202f-11e9-b6f6-f8bc1258b856/FortiSwitch-224E-Series-QSG.pdf" };
const fs248e = { ...fs224e, accessCount: 48,
  guide: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/e6a256ac-202f-11e9-b6f6-f8bc1258b856/FortiSwitch-248E-Series-QuickStart.pdf" };
const fs424e = { accessCount: 24, dedicatedMgmt: true, specs: campusSpecs,
  guide: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/c36c41d3-1aae-11ea-9384-00505692583a/FortiSwitch-424E-Series-QSG.pdf" };
const fs448e = { ...fs424e, accessCount: 48,
  guide: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/9f94e4e9-920c-11ea-aafb-00505692583a/FortiSwitch-448E-Series-QSG.pdf" };
const hardware: Hardware[] = [
  { model: "FS-124F", accessCount: 24, guide: qsg124f },
  { model: "FS-148F", accessCount: 48, guide: qsg148f },
  { model: "FS-124F-POE", accessCount: 24, guide: qsg124f, poe: { ports: 12, budget: 185 } },
  { model: "FS-124F-FPOE", accessCount: 24, guide: qsg124f, poe: { ports: 24, budget: 370 } },
  { model: "FS-148F-POE", accessCount: 48, guide: qsg148f, poe: { ports: 24, budget: 370 } },
  { model: "FS-148F-FPOE", accessCount: 48, guide: qsg148f, poe: { ports: 48, budget: 740 } },
  { model: "FS-124G", accessCount: 24, guide: qsg124g, multigig: true },
  { model: "FS-124G-FPOE", accessCount: 24, guide: qsg124g, multigig: true, poe: { ports: 24, budget: 780, btPorts: 8 } },
  { model: "FS-108F", accessCount: 8, guide: qsg108f },
  { model: "FS-108F-POE", accessCount: 8, guide: qsg108f, poe: { budget: 65 } },
  { model: "FS-108F-FPOE", accessCount: 8, guide: qsg108f, poe: { ports: 8, budget: 130 } },
  { model: "FS-224E", ...fs224e },
  { model: "FS-224E-POE", ...fs224e, poe: { ports: 12, budget: 180 } },
  { model: "FS-248E-POE", ...fs248e, poe: { ports: 24, budget: 370 } },
  { model: "FS-248E-FPOE", ...fs248e, poe: { ports: 48, budget: 740 } },
  { model: "FS-424E", ...fs424e },
  { model: "FS-424E-POE", ...fs424e, poe: { ports: 24, budget: 250 } },
  { model: "FS-424E-FPOE", ...fs424e, poe: { ports: 24, budget: 421 } },
  { model: "FS-424E-FIBER", ...fs424e, fiberAccess: true },
  { model: "FS-448E", ...fs448e },
  { model: "FS-448E-POE", ...fs448e, poe: { ports: 48, budget: 421 } },
  // The QuickStart Guide and datasheet give different power budgets for this SKU.
  { model: "FS-448E-FPOE", ...fs448e, poe: { ports: 48 } },
];

const mgmtPort: Port = { name: "mgmt", label: "MGMT", role: "Quản trị ngoài băng", media: "10/100 Mbps RJ45",
  physical: false, vlan: false, lacp: false, verification: "Fortinet QuickStart Guide · cổng MGMT",
  note: "Cổng quản trị riêng. Đối chiếu cấu hình qua console." };

const devices: DeviceCatalogEntry[] = releases.flatMap(({ version, build }) =>
  hardware.filter(({ accessCount }) => version === "7.6.8" || accessCount !== 8).map(({
    model, accessCount, guide, specs, dedicatedMgmt, fiberAccess, gigabitUplinks, multigig, poe,
  }) => ({
  vendor: "fortinet", model, product: `FortiSwitch ${model.slice(3)}`, os: "FortiSwitchOS", version, build, reservedNames,
  ports: [
    ...Array.from({ length: accessCount + (accessCount === 8 ? 2 : multigig ? 6 : 4) }, (_, index): Port => {
      const downlink = index < accessCount;
      const power = poe?.ports && index < poe.ports ? (index < (poe.btPorts ?? 0) ? "PoE++ (802.3bt)" : "PoE+ (802.3af/at)") : "";
      return {
        name: `port${index + 1}`, label: `Port ${index + 1}${power ? ` · ${power}` : ""}`, frontPanelNumber: String(index + 1),
        media: downlink ? (fiberAccess ? "1 Gbps SFP" : multigig ? "10/100/1000/2500 Mbps RJ45" : "10/100/1000 Mbps RJ45")
          : (accessCount === 8 || gigabitUplinks ? "1 Gbps SFP" : multigig ? "100 Mbps / 1/10 Gbps SFP+" : "1/10 Gbps SFP+"),
        note: model === "FS-108F" && index === 7 ? "Có thể nhận nguồn PoE trên cổng này." : undefined,
        role: downlink ? "Downlink" : "Uplink", physical: true, vlan: true, lacp: true,
        verification: "Fortinet QuickStart Guide · số cổng mặt trước",
      };
    }),
    ...(dedicatedMgmt ? [mgmtPort] : []),
  ],
  sources: [
    { label: `Fortinet · FortiSwitchOS ${version} build ${build} và model hỗ trợ`, url: docs.release(version) },
    { label: `Fortinet · Sơ đồ cổng ${model}`, url: guide },
    ...(specs || poe ? [{ label: "Fortinet · Thông số phần cứng, LAG và PoE", url: specs ?? docs.specs }] : []),
    ...(accessCount === 8 ? [{ label: "Fortinet · Lỗi SSH sau khi nâng cấp dòng 108", url: ssh108 }] : []),
    { label: "Fortinet · Feature Matrix và giới hạn LACP", url: version === "7.6.8" ? docs.matrix768 : docs.matrix },
    { label: "Fortinet · Khởi động thiết bị mới và auto-network", url: docs.defaults(version) },
    { label: "Fortinet · Auto-topology", url: docs.topology },
    { label: "Fortinet · Tắt FortiLink CAPWAP discovery", url: docs.discovery },
    { label: "Fortinet · VLAN và tagging", url: docs.vlans },
    { label: "Fortinet · Link aggregation", url: docs.lag },
  ],
})));

const fields: PlatformField[] = [
  { key: "factoryReviewed", label: "Xác nhận FortiSwitch mới chạy standalone", options: [
    { value: "", label: "Chưa đối chiếu" },
    { value: "yes", label: "Đã đối chiếu · dùng console, chưa cắm cáp dữ liệu và chưa có trunk" },
  ] },
  { key: "timeout", label: "Timeout quản trị (phút)", hint: "Mặc định 5. Phạm vi profile 1–30." },
  { key: "vlans", label: "VLAN", section: "interfaces", multiline: true, hint: "Mỗi dòng ID,Mô tả. Ví dụ 20,Users. Dải 2–4092." },
  { key: "ports", label: "Cổng access và trunk", section: "interfaces", multiline: true,
    hint: "Khai báo native VLAN và ít nhất một VLAN tagged trong danh sách trunk." },
  { key: "lacp", label: "Nhóm LACP", section: "interfaces", multiline: true,
    hint: "Ví dụ uplink,active,port3+port4,trunk,20+30,30. Mỗi nhóm 2–8 member cùng loại cổng." },
];

type Report = (field: string, message: string, line?: number) => void;
type VlanSettings = { native: string; tagged: string[]; access: boolean };

function rows(raw: string | undefined) {
  return (raw ?? "").split(/\r?\n/).flatMap((line, index) => line.trim()
    ? [{ line: index + 1, parts: line.split(",").map((part) => part.trim()) }] : []);
}

function vlanSettings(mode: string, list: string, native: string, vlans: Map<string, string>): VlanSettings | undefined {
  if (mode === "access" && !native && vlans.has(list)) return { native: list, tagged: [], access: true };
  const allowed = list.split("+");
  if (mode === "trunk" && allowed.length >= 2 && allowed.includes(native) &&
    new Set(allowed).size === allowed.length && allowed.every((id) => vlans.has(id))) {
    return { native, tagged: allowed.filter((id) => id !== native).sort((a, b) => Number(a) - Number(b)), access: false };
  }
}

function table(path: string, entries: string[][]): string[] {
  return entries.length ? [`config ${path}`, ...entries.flat(), "end"] : [];
}

function entry(name: string, commands: string[]): string[] {
  return [`    edit ${name}`, ...commands.map((command) => `        ${command}`), "    next"];
}

function renderNetwork(values: Record<string, string>, device: DeviceCatalogEntry, report: Report) {
  const vlans = new Map<string, string>();
  for (const { line, parts: [id, description = "", ...extra] } of rows(values.vlans)) {
    if (extra.length || !integerInRange(id, 2, 4092) || !/^[A-Za-z0-9][A-Za-z0-9_. -]{0,30}$/.test(description) || vlans.has(id)) {
      report("vlans", `Dòng ${line}: dùng VLAN ID 2–4092 chưa khai báo và mô tả ASCII 1–31 ký tự.`, line);
    } else vlans.set(id, description);
  }

  const ports = new Map(device.ports.filter(({ lacp }) => lacp).map(({ name, media }) => [name, media]));
  const switchports = portNameMap(device.ports);
  const assigned = new Set<string>();
  const interfaces = new Map<string, VlanSettings>();
  for (const { line, parts: [selection, mode, list = "", native = "", ...extra] } of rows(values.ports)) {
    const selected = resolvePortSelection(selection, switchports);
    if (typeof selected === "string") {
      report("ports", `Dòng ${line}: ${selected}`, line);
      continue;
    }
    const conflict = selected.names.find((port) => assigned.has(port));
    if (conflict) {
      report("ports", `Dòng ${line}: cổng ${conflict} đã gán ở dòng khác.`, line);
      continue;
    }
    const settings = vlanSettings(mode, list, native, vlans);
    if (extra.length || !settings) {
      report("ports", `Dòng ${line}: chọn access hoặc trunk và dùng VLAN đã khai báo. Trunk cần native VLAN và ít nhất một VLAN tagged.`, line);
      continue;
    }
    for (const port of selected.names) {
      assigned.add(port);
      interfaces.set(port, settings);
    }
  }

  const names = new Set<string>([...reservedNames, ...ports.keys()]);
  const lagGroups = new Set<string>();
  const groups: string[][] = [];
  for (const { line, parts: [name, mode, memberSpec = "", portMode, list = "", native = "", ...extra] } of rows(values.lacp)) {
    const members = memberSpec.split("+");
    const settings = vlanSettings(portMode, list, native, vlans);
    const conflict = members.find((port) => assigned.has(port));
    if (conflict) {
      report("lacp", `Dòng ${line}: cổng ${conflict} đã gán ở dòng cổng access/trunk hoặc nhóm LACP khác.`, line);
      continue;
    }
    if (extra.length || !/^[A-Za-z][A-Za-z0-9_-]{0,14}$/.test(name) || names.has(name.toLowerCase()) ||
      (mode !== "active" && mode !== "passive") || !settings || members.length < 2 || members.length > 8 ||
      new Set(members).size !== members.length || members.some((port) => !ports.has(port)) ||
      new Set(members.map((port) => ports.get(port))).size !== 1) {
      report("lacp", `Dòng ${line}: dùng tên LACP riêng 1–15 ký tự, active/passive, 2–8 member cùng loại chưa gán và VLAN đã khai báo.`, line);
      continue;
    }
    const groupName = name.toLowerCase();
    names.add(groupName);
    lagGroups.add(groupName);
    members.forEach((port) => assigned.add(port));
    interfaces.set(name, settings);
    groups.push(entry(`"${name}"`, [`set mode lacp-${mode}`, "set member-withdrawal-behavior block",
      `set members ${members.map((port) => `"${port}"`).join(" ")}`]));
  }

  const commands = [
    ...table("switch vlan", [...vlans].map(([id, description]) => entry(id, [`set description "${description}"`]))),
    ...table("switch physical-port", [...assigned].map((port) => entry(`"${port}"`, ["set lldp-profile default"]))),
    ...table("switch trunk", groups),
    ...table("switch interface", [...interfaces].map(([name, settings]) => entry(`"${name}"`, [
      `set native-vlan ${settings.native}`, "unset untagged-vlans",
      settings.tagged.length ? `set allowed-vlans ${settings.tagged.join(",")}` : "unset allowed-vlans",
      `set discard-mode ${settings.access ? "all-tagged" : "none"}`, "set stp-state enabled", "set edge-port disabled",
    ]))),
  ];
  return {
    commands,
    switching: {
      vlans: [...vlans].map(([id, name]) => ({ id, name })),
      usedPorts: assigned,
      lag: { groups: lagGroups, maxMembers: 8 },
    },
  };
}

function generate(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput {
  const { model, vendor } = input.device;
  const poe = hardware.find((entry) => entry.model === model)?.poe;
  const matched = devices.find((entry) => entry.model === model && entry.vendor === vendor &&
    entry.version === input.device.version && entry.build === input.device.build);
  const issues: Issue[] = [];
  const blocks: Block[] = [];
  if (!matched || device.model !== model || device.vendor !== vendor || device.version !== matched.version || device.build !== matched.build) {
    return { issues: [{ path: "device.version", message: "Tổ hợp FortiSwitchOS, model và build chưa được hỗ trợ.",
      severity: "error", section: "device" }], blocks, preflight: [], checks: [] };
  }

  const values = input.platform ?? {};
  const hostname = input.device.hostname;
  const timeout = values.timeout || "5";
  const hostnameValid = validHostname(hostname);
  if (!hostnameValid) issues.push({ path: "device.hostname", message: "Nhập hostname ASCII hợp lệ.", severity: "error", section: "device" });
  if (!integerInRange(timeout, 1, 30)) issues.push({ path: "platform.timeout", message: "Nhập timeout từ 1 đến 30 phút.", severity: "error", section: "baseline" });
  const waiting = values.factoryReviewed !== "yes";
  const baselineValid = issues.length === 0;
  if (waiting) issues.push({ path: "platform.factoryReviewed", message: "Xác nhận switch mới chạy standalone, dùng console, chưa cắm cáp dữ liệu và bảng trunk trống.", severity: "error", section: "baseline", pending: true });
  const ready = issues.length === 0;
  const previewBlocks: NonNullable<PlatformOutput["previewBlocks"]> = [];
  if (baselineValid) {
    const baseline = { title: "FortiSwitch · Baseline standalone", file: "01-baseline.cli" as const, cli: [
      "config system global", `    set hostname "${hostname}"`, `    set admintimeout ${timeout}`, "    set strong-crypto enable", "end",
      "config switch auto-network", "    set status disable", "end",
      "config switch global", "    set auto-fortilink-discovery disable", "    set auto-isl disable", "end",
      "config switch-controller global", "    set ac-discovery-type disable", "end",
      "config system flan-cloud", "    set status disable", "end", "",
    ].join("\n") };
    if (ready) blocks.push(baseline);
    else previewBlocks.push(baseline);
  }

  const { commands: network, switching } = renderNetwork(values, matched, (field, message, line) =>
    issues.push({ path: `platform.${field}`, message, severity: "error", section: "interfaces", ...(line === undefined ? {} : { line }) }));
  if (hostnameValid && network.length && !issues.some(({ section }) => section === "interfaces")) {
    const interfaces = { title: "FortiSwitch · VLAN và LACP", file: "02-interfaces.cli" as const, cli: [...network, ""].join("\n"),
      ...(!ready && { detail: "Nạp qua console standalone. Giữ cáp dữ liệu rời đến khi đã kiểm tra auto-network, auto-ISL, FortiLink, CAPWAP và FortiLAN Cloud discovery đều đã tắt." }) };
    if (!waiting) blocks.push(interfaces);
    else previewBlocks.push(interfaces);
  }

  const controls: BaselineItem[] = [
    { id: "fsw-standalone", code: "FSW-SW-01", label: "Standalone", group: "Layer 2", source: "Profile nội bộ", value: "Tắt auto-network, auto-ISL, FortiLink và FortiLAN Cloud discovery",
      status: ready ? "emit" : "missing", criterion: "Dùng thiết bị mới và CLI qua console.", evidence: "Đối chiếu auto-network, switch global, switch-controller global và flan-cloud trước khi nối cáp.", url: docs.discovery },
    { id: "fsw-admin", code: "FSW-ADM-01", label: "Quản trị", group: "Quản trị", source: "Profile nội bộ", value: `Strong crypto và timeout ${timeout} phút`,
      status: ready ? "emit" : "missing", criterion: "Giới hạn phiên nhàn rỗi và dùng mật mã mạnh.", evidence: "Kiểm tra show full-configuration system global.", url: docs.system },
  ];
  return { issues, blocks, controls, switching,
    ...(previewBlocks.length ? { previewBlocks } : {}),
    preflight: ["get system status", "show system interface", "show switch physical-port", "show switch interface", "show switch trunk",
      "show full-configuration switch auto-network", "show full-configuration switch global", "show full-configuration switch-controller global",
      "show full-configuration system flan-cloud"],
    checks: [
      `Đối chiếu PID ${matched.model}, FortiSwitchOS ${matched.version} build ${matched.build}, chế độ standalone và bảng trunk trống. Giữ cáp dữ liệu rời trong khi nạp qua console.`,
      "Nạp Baseline trước. Xác minh auto-FortiLink, CAPWAP (ac-discovery-type), auto-ISL, auto-network và FortiLAN Cloud đã tắt. Kiểm tra địa chỉ IP quản trị, DHCP client trên internal, tài khoản admin và dịch vụ quản trị theo thiết kế trước khi nối mạng.",
      "VLAN 1 là native mặc định của các cổng chưa cấu hình. Nếu đang quản trị qua VLAN 1, giữ một cổng phù hợp đến khi xác minh được đường quản trị mới. Giữ console và đối chiếu trạng thái các cổng chưa dùng trước khi nối mạng.",
      ...(poe ? [`Đối chiếu ${poe.ports ? `thiết bị nhận nguồn trên port1–port${poe.ports}` : "các cổng cấp PoE theo nhãn và kết quả diagnose switch poe status"} và tổng ngân sách PoE${poe.budget ? ` ${poe.budget} W` : " theo nguồn cấp và kết quả trên thiết bị"}. ${poe.btPorts ? `PoE++ trên port1–port${poe.btPorts}. ` : ""}Kiểm tra nguồn cấp theo thiết kế.`] : []),
      ...(matched.model.startsWith("FS-108F") ? ["Nếu thiết bị vừa nâng cấp lên 7.6.8 và có dùng SSH, kiểm tra đăng nhập SSH trước khi ngắt console. Xem hướng dẫn Fortinet cho lỗi SSH trên dòng 108."] : []),
      "Nếu CLI báo lỗi, dừng nạp và giữ cáp dữ liệu rời. Dùng show switch vlan, show switch interface và diagnose switch trunk list để kiểm tra cấu hình. Đối chiếu native VLAN, VLAN tagged, STP và tốc độ ở cả hai đầu trước khi nối cáp.",
      "Kết nối từng link LACP. Xác nhận đúng partner và link đã vào nhóm trước khi kết nối các member còn lại.",
    ],
  };
}

export const fortiswitch: PlatformAdapter = { devices, fields, generate };
