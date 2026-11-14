import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformField, PlatformOutput } from "../platform.ts";
import { resolvePortSelection } from "../portRange.ts";
import { integerInRange, validHostname } from "../validator.ts";

const docs = {
  release: "https://docs.fortinet.com/document/fortiswitch/7.6.6/fortiswitchos-release-notes/784383/introduction",
  specs: "https://www.fortinet.com/products/ethernet-switches",
  defaults: "https://docs.fortinet.com/document/fortiswitch/7.6.6/fortiswitchos-release-notes/10296/special-notices",
  matrix: "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/742a8550-038e-11f1-8b43-d2943efe5b2f/FortiSwitch-7.6.6-Feature-Matrix.pdf",
  topology: "https://docs.fortinet.com/document/fortiswitch/7.6.5/fortiswitchos-administration-guide/163696/configuring-auto-topology",
  discovery: "https://community.fortinet.com/fortiswitch-36/technical-tip-preventing-automatic-fortilink-adoption-on-standalone-fortiswitch-in-l2-extended-networks-229855",
  cloud: "https://docs.fortinet.com/document/fortilan-cloud/24.2.0/fortilan-cloud-user-guide/60914/getting-started",
  system: "https://docs.fortinet.com/document/fortiswitch/7.6.4/fortiswitchos-cli-reference/500379/config-system",
  switch: "https://docs.fortinet.com/document/fortiswitch/7.6.4/fortiswitchos-cli-reference/511852/config-switch",
  vlans: "https://docs.fortinet.com/document/fortiswitch/7.6.5/fortiswitchos-administration-guide/146335/configuring-vlans",
  lag: "https://docs.fortinet.com/document/fortiswitch/7.6.3/fortiswitchos-administration-guide/352388/link-aggregation-groups",
};
const version = "7.6.6";
const build = "1137";
const reservedNames = ["internal", "mgmt", "fortilink", "default", "all"] as const;
const qsg124f = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/67241563-25de-11eb-96b9-00505692583a/FortiSwitch-124F-Series-QSG.pdf";
const qsg148f = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/3f38a8b3-0a5f-11eb-96b9-00505692583a/FortiSwitch-148F-Series-QSG.pdf";
const qsg124g = "https://fortinetweb.s3.amazonaws.com/docs.fortinet.com/v2/attachments/1c64a2db-dd9e-11ef-8766-ca4255feedd9/FortiSwitch-124G-Series-QSG.pdf";
interface Hardware {
  model: string;
  copper: number;
  guide: string;
  multigig?: boolean;
  poe?: { ports: number; budget: number; btPorts?: number };
}
const hardware: Hardware[] = [
  { model: "FS-124F", copper: 24, guide: qsg124f },
  { model: "FS-148F", copper: 48, guide: qsg148f },
  { model: "FS-124F-POE", copper: 24, guide: qsg124f, poe: { ports: 12, budget: 185 } },
  { model: "FS-124F-FPOE", copper: 24, guide: qsg124f, poe: { ports: 24, budget: 370 } },
  { model: "FS-148F-POE", copper: 48, guide: qsg148f, poe: { ports: 24, budget: 370 } },
  { model: "FS-148F-FPOE", copper: 48, guide: qsg148f, poe: { ports: 48, budget: 740 } },
  { model: "FS-124G", copper: 24, guide: qsg124g, multigig: true },
  { model: "FS-124G-FPOE", copper: 24, guide: qsg124g, multigig: true, poe: { ports: 24, budget: 780, btPorts: 8 } },
];

const devices: DeviceCatalogEntry[] = hardware.map(({ model, copper, guide, multigig, poe }) => ({
  vendor: "fortinet", model, product: `FortiSwitch ${model.slice(3)}`, os: "FortiSwitchOS", version, build, reservedNames,
  ports: Array.from({ length: copper + (multigig ? 6 : 4) }, (_, index): Port => {
    const downlink = index < copper;
    const power = poe && index < poe.ports ? (index < (poe.btPorts ?? 0) ? "PoE++ (802.3bt)" : "PoE+ (802.3af/at)") : "";
    return {
      name: `port${index + 1}`, label: `Port ${index + 1}${power ? ` · ${power}` : ""}`,
      media: downlink ? (multigig ? "10/100/1000/2500 Mbps RJ45" : "10/100/1000 Mbps RJ45")
        : (multigig ? "100 Mbps / 1/10 Gbps SFP+" : "1/10 Gbps SFP+"),
      role: downlink ? "Downlink" : "Uplink", physical: true, vlan: true, lacp: true,
      verification: "Fortinet QuickStart Guide · số cổng mặt trước",
    };
  }),
  sources: [
    { label: "Fortinet · FortiSwitchOS 7.6.6 build 1137 và model hỗ trợ", url: docs.release },
    { label: `Fortinet · Sơ đồ cổng ${model}`, url: guide },
    ...(poe ? [{ label: "Fortinet · Loại PoE và công suất tối đa", url: docs.specs }] : []),
    { label: "Fortinet · Feature Matrix 7.6.6 và giới hạn LACP", url: docs.matrix },
    { label: "Fortinet · Khởi động thiết bị mới và auto-network", url: docs.defaults },
    { label: "Fortinet · Auto-topology", url: docs.topology },
    { label: "Fortinet · Tắt FortiLink CAPWAP discovery", url: docs.discovery },
    { label: "Fortinet · VLAN và tagging", url: docs.vlans },
    { label: "Fortinet · Link aggregation", url: docs.lag },
  ],
}));

const fields: PlatformField[] = [
  { key: "factoryReviewed", label: "Xác nhận FortiSwitch mới chạy standalone", options: [
    { value: "", label: "Chưa đối chiếu" },
    { value: "yes", label: "Đã đối chiếu · dùng console, chưa cắm cáp dữ liệu và chưa có trunk" },
  ] },
  { key: "timeout", label: "Timeout quản trị (phút)", hint: "Mặc định 5. Phạm vi profile 1–30." },
  { key: "vlans", label: "VLAN", section: "interfaces", multiline: true, hint: "Mỗi dòng ID,Mô tả. Ví dụ 20,Users. Dải 2–4092." },
  { key: "ports", label: "Cổng access và trunk", section: "interfaces", multiline: true,
    hint: "Nhập cổng hoặc dải, ví dụ port1-24,access,20 hoặc port25-26,trunk,20+30,30. Khai báo native VLAN trong danh sách trunk." },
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

  const ports = new Map(device.ports.map(({ name, media }) => [name, media]));
  const switchports = new Map(device.ports.filter(({ physical, vlan, cliNameVerified }) => physical && vlan && cliNameVerified !== false)
    .map(({ name }) => [name, name]));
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
  if (!validHostname(hostname)) issues.push({ path: "device.hostname", message: "Nhập hostname ASCII hợp lệ.", severity: "error", section: "device" });
  if (!integerInRange(timeout, 1, 30)) issues.push({ path: "platform.timeout", message: "Nhập timeout từ 1 đến 30 phút.", severity: "error", section: "baseline" });
  if (values.factoryReviewed !== "yes") issues.push({ path: "platform.factoryReviewed", message: "Xác nhận switch mới chạy standalone, dùng console, chưa cắm cáp dữ liệu và bảng trunk trống.", severity: "error", section: "baseline" });
  const ready = issues.length === 0;
  if (ready) blocks.push({ title: "FortiSwitch · Baseline standalone", file: "01-baseline.cli", cli: [
    "config system global", `    set hostname "${hostname}"`, `    set admintimeout ${timeout}`, "    set strong-crypto enable", "end",
    "config switch auto-network", "    set status disable", "end",
    "config switch global", "    set auto-fortilink-discovery disable", "    set auto-isl disable", "end",
    "config switch-controller global", "    set ac-discovery-type disable", "end",
    "config system flan-cloud", "    set status disable", "end", "",
  ].join("\n") });

  const { commands: network, switching } = renderNetwork(values, matched, (field, message, line) =>
    issues.push({ path: `platform.${field}`, message, severity: "error", section: "interfaces", ...(line === undefined ? {} : { line }) }));
  if (network.length && !issues.length) blocks.push({ title: "FortiSwitch · VLAN và LACP", file: "02-interfaces.cli", cli: [...network, ""].join("\n") });

  const controls: BaselineItem[] = [
    { id: "fsw-standalone", code: "FSW-SW-01", label: "Standalone", group: "Layer 2", source: "Profile nội bộ", value: "Tắt auto-network, auto-ISL, FortiLink và FortiLAN Cloud discovery",
      status: ready ? "emit" : "missing", criterion: "Dùng thiết bị mới và CLI qua console.", evidence: "Đối chiếu auto-network, switch global, switch-controller global và flan-cloud trước khi nối cáp.", url: docs.discovery },
    { id: "fsw-admin", code: "FSW-ADM-01", label: "Quản trị", group: "Quản trị", source: "Profile nội bộ", value: `Strong crypto và timeout ${timeout} phút`,
      status: ready ? "emit" : "missing", criterion: "Giới hạn phiên nhàn rỗi và dùng mật mã mạnh.", evidence: "Kiểm tra show full-configuration system global.", url: docs.system },
  ];
  return { issues, blocks, controls, switching,
    preflight: ["get system status", "show system interface", "show switch physical-port", "show switch interface", "show switch trunk",
      "show full-configuration switch auto-network", "show full-configuration switch global", "show full-configuration switch-controller global",
      "show full-configuration system flan-cloud"],
    checks: [
      `Đối chiếu PID ${matched.model}, FortiSwitchOS ${version} build ${build}, chế độ standalone và bảng trunk trống. Giữ cáp dữ liệu rời trong khi nạp qua console.`,
      "Nạp Baseline trước và xác minh FortiLink, CAPWAP, auto-ISL, auto-network và FortiLAN Cloud đã tắt. Kiểm tra địa chỉ IP quản trị, DHCP client trên internal, tài khoản admin và dịch vụ quản trị theo thiết kế trước khi nối mạng.",
      "VLAN 1 là native mặc định của các cổng chưa cấu hình. Đối chiếu và shutdown các cổng chưa dùng theo thiết kế trước khi nối mạng.",
      ...(poe ? [`Đối chiếu thiết bị nhận nguồn trên port1–port${poe.ports} và tổng ngân sách PoE ${poe.budget} W. ${poe.btPorts ? `PoE++ trên port1–port${poe.btPorts}. ` : ""}Kiểm tra nguồn cấp theo thiết kế.`] : []),
      "Nếu CLI báo lỗi, dừng nạp và giữ cáp dữ liệu rời. Dùng show switch vlan, show switch interface và diagnose switch trunk list để kiểm tra cấu hình. Đối chiếu native VLAN, VLAN tagged, STP và tốc độ ở cả hai đầu trước khi nối cáp.",
      "Kết nối từng link LACP. Xác nhận đúng partner và link đã vào nhóm trước khi kết nối các member còn lại.",
    ],
  };
}

export const fortiswitch: PlatformAdapter = { devices, fields, generate };
