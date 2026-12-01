import { baselineControlStatus } from "../platform.ts";
import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, PreviewBlock, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformField } from "../platform.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "../portRange.ts";
import { integerInRange, isUnicastIpv4, parseCidr, type ParsedAddress } from "../validator.ts";

export const gaiaOs = "Gaia";
export const gaiaVersion = "R82";
export const gaiaModels = ["6200", "6400", "6600"] as const;

const gaiaGuide = "https://sc1.checkpoint.com/documents/R82/WebAdminGuides/EN/CP_R82_Gaia_AdminGuide/Content/Topics-GAG";
const compatibility = { label: "Check Point · Model hỗ trợ Gaia R82", url: "https://sc1.checkpoint.com/documents/R82/WebAdminGuides/EN/CP_R82_RN/Content/Topics-RN/Supported-Environments.htm" };
const hardware = { label: "Check Point · Sơ đồ cổng 6200, 6400 và 6600", url: "https://sc1.checkpoint.com/documents/6000_7000/GSG/EN/Content/Topics/GSG_6000_7000/6000-Appliances-Hardware.htm" };
const hostnameGuide = { label: "Check Point · Hostname", url: `${gaiaGuide}/Hosts-and-DNS-System-Name.htm` };
const timeoutGuide = { label: "Check Point · Thời gian chờ Gaia Clish", url: `${gaiaGuide}/Session.htm` };
const ntpGuide = { label: "Check Point · NTP trên Gaia R82", url: `${gaiaGuide}/Time-Gaia-Clish.htm` };
const physicalGuide = { label: "Check Point · Cổng vật lý", url: `${gaiaGuide}/Physical-Interfaces.htm` };
const bondGuide = { label: "Check Point · Bond 802.3ad", url: `${gaiaGuide}/Bond-Interfaces-Gaia-Clish.htm` };
const vlanGuide = { label: "Check Point · VLAN interface", url: `${gaiaGuide}/VLAN-Interfaces.htm` };

const onboardPorts = Array.from({ length: 8 }, (_, index): Port => ({
  name: `eth${index + 1}`, label: String(index + 1), frontPanelNumber: String(index + 1), role: "Data onboard",
  media: "RJ45 · 1 GbE", physical: true, vlan: true, lacp: true,
  verification: "Đối chiếu cổng còn trống và vai trò quản trị qua console Gaia.",
}));

const referencePorts: Port[] = [
  { name: "mgmt", label: "Management", role: "Quản trị", media: "Ethernet", physical: false, vlan: false, lacp: false,
    cliNameVerified: false, verification: "Dùng show management interface để xác nhận tên CLI và đường quản trị đang dùng." },
  { name: "sync", label: "Synchronization", role: "Đồng bộ HA", media: "Ethernet", physical: false, vlan: false, lacp: false,
    cliNameVerified: false, verification: "Đối chiếu nhãn mặt trước và bảng interface của thiết bị." },
];

const devices = gaiaModels.map((model): DeviceCatalogEntry => ({
  vendor: "checkpoint", os: gaiaOs, model, version: gaiaVersion, build: "", product: `Quantum ${model}`,
  ports: [...onboardPorts, ...referencePorts], reservedNames: ["Mgmt", "Sync"],
  sources: [compatibility, hardware, hostnameGuide, timeoutGuide, ntpGuide, physicalGuide, bondGuide, vlanGuide],
}));

const fields: PlatformField[] = [
  { key: "inactivityTimeout", label: "Thời gian chờ Gaia Clish (phút)", hint: "Tùy chọn, từ 1 đến 720 phút. Mặc định Gaia là 10 phút." },
  { key: "ntpPrimary", label: "NTP 1 (IPv4)", hint: "Địa chỉ của máy chủ nội bộ được ưu tiên. Gaia R82 dùng NTP phiên bản 4." },
  { key: "ntpSecondary", label: "NTP 2 (IPv4)", hint: "Máy chủ dự phòng, khác địa chỉ NTP 1." },
  { key: "ports", label: "Cổng Layer 3", section: "interfaces", multiline: true, hint: "Mỗi dòng gồm cổng và IPv4/CIDR. Ví dụ eth1 192.0.2.1/24." },
  { key: "lags", label: "Bond LACP", section: "interfaces", multiline: true,
    hint: "Nhập ID bond từ 0 đến 1024 và danh sách member. Ví dụ 10 eth2-3. Thêm IPv4/CIDR ở cuối nếu bond dùng IP trực tiếp." },
  { key: "vlans", label: "VLAN subinterface 802.1Q", section: "interfaces", multiline: true,
    hint: "Nhập cổng cha, VLAN ID từ 2 đến 4094 và IPv4/CIDR. Ví dụ bond10 20 198.51.100.1/24. Cổng cha phải chưa có IP." },
  { key: "factoryReviewed", label: "Xác nhận gateway mới và cổng trống", section: "interfaces",
    options: [{ value: "yes", label: "Đã đối chiếu port quản trị và cổng dữ liệu. Cáp dữ liệu đang rời." }],
    hint: "Đọc show management interface và show interfaces all. Loại cổng quản trị hiện tại và subnet chồng lấn với IP hoặc alias giữ lại từ bước khởi tạo. Kiểm tra VLAN, bond và tuyến phụ thuộc trên Gaia Clish trước khi tải tệp." },
];

type NetworkField = "ports" | "lags" | "vlans";
type GaiaNetwork = { preview: PreviewBlock; activation: string[] };

function networkDesign(platform: ProjectInput["platform"], device: DeviceCatalogEntry, issues: Issue[]): GaiaNetwork | undefined {
  const portNames = portNameMap(device.ports);
  const bondPorts = portNameMap(device.ports.filter(({ lacp }) => lacp));
  const routedPorts = new Set<string>();
  const memberPorts = new Set<string>();
  const bonds = new Set<string>();
  const physicalParents = new Set<string>();
  const tagged = new Set<string>();
  const subnets: ParsedAddress[] = [];
  const commands: string[] = [];

  function rows(field: NetworkField, parse: (parts: string[], fail: (message: string) => void) => void) {
    for (const [index, row] of (platform?.[field] ?? "").split(/\r?\n/).entries()) {
      const line = index + 1;
      const fail = (message: string) => issues.push({ path: `platform.${field}`, section: "interfaces", severity: "error", line,
        message: `Dòng ${line} · ${message}` });
      if (/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}/u.test(row)) {
        fail("Dòng có ký tự điều khiển. Nhập lại thông số interface.");
      } else if (row.trim()) parse(splitPortRow(row), fail);
    }
  }

  function address(cidr: string, fail: (message: string) => void) {
    const parsed = parseCidr(cidr);
    if (!parsed || !integerInRange(cidr.split("/")[1] ?? "", 2, 32)) {
      fail("Nhập IPv4/CIDR hợp lệ với prefix /2 đến /32.");
      return;
    }
    if (subnets.some(({ first, last }) => parsed.first <= last && parsed.last >= first)) {
      fail("Subnet chồng lấn với interface khác trong thiết kế.");
      return;
    }
    subnets.push(parsed);
    return parsed;
  }

  const setAddress = (name: string, ip: ParsedAddress) => `set interface ${name} ipv4-address ${ip.address} subnet-mask ${ip.mask}`;

  rows("ports", ([rawPort = "", cidr = "", ...extra], fail) => {
    const port = portNames.get(rawPort.toLowerCase());
    if (!port || extra.length) return fail("Nhập một cổng onboard và IPv4/CIDR theo thứ tự.");
    if (routedPorts.has(port)) return fail(`Cổng ${port} đã có trong thiết kế.`);
    const ip = address(cidr, fail);
    if (!ip) return;
    routedPorts.add(port);
    commands.push(`set interface ${port} state off`, setAddress(port, ip));
  });

  rows("lags", ([id = "", rawMembers = "", cidr, ...extra], fail) => {
    const name = `bond${id}`;
    if (!integerInRange(id, 0, 1024) || extra.length) return fail("Nhập ID bond từ 0 đến 1024, member và IPv4/CIDR tùy chọn.");
    if (bonds.has(name)) return fail(`ID ${id} đã dùng cho bond khác.`);
    const members = resolvePortSelection(rawMembers, bondPorts);
    if (typeof members === "string") return fail(members);
    if (members.names.length < 2 || members.names.length > 8) return fail("Mỗi bond cần 2 đến 8 member.");
    const conflict = members.names.find((port) => routedPorts.has(port) || memberPorts.has(port));
    if (conflict) return fail(`Cổng ${conflict} đã có IP trực tiếp hoặc thuộc bond khác.`);
    const ip = cidr === undefined ? undefined : address(cidr, fail);
    if (cidr !== undefined && !ip) return;
    bonds.add(name);
    commands.push(`add bonding group ${id}`);
    for (const port of members.names) {
      memberPorts.add(port);
      commands.push(`set interface ${port} state on`, `add bonding group ${id} interface ${port}`);
    }
    commands.push(`set bonding group ${id} mode 8023AD`);
    if (ip) {
      routedPorts.add(name);
      commands.push(setAddress(name, ip));
    }
  });

  rows("vlans", ([rawParent = "", tag = "", cidr = "", ...extra], fail) => {
    const key = rawParent.toLowerCase();
    const parent = portNames.get(key) ?? (bonds.has(key) ? key : undefined);
    if (!parent || !integerInRange(tag, 2, 4094) || extra.length) {
      return fail("Nhập cổng onboard hoặc bond đã khai báo, VLAN ID từ 2 đến 4094 và IPv4/CIDR.");
    }
    if (routedPorts.has(parent) || memberPorts.has(parent)) {
      return fail(`Cổng cha ${parent} phải không có IP trực tiếp và không thuộc bond.`);
    }
    const name = `${parent}.${tag}`;
    if (tagged.has(name)) return fail(`VLAN ${tag} đã dùng trên ${parent}.`);
    const ip = address(cidr, fail);
    if (!ip) return;
    tagged.add(name);
    if (!bonds.has(parent)) physicalParents.add(parent);
    commands.push(`add interface ${parent} vlan ${tag}`, `set interface ${name} state off`, setAddress(name, ip));
  });

  if (!commands.length || issues.some(({ section }) => section === "interfaces")) return;
  const standalonePorts = [...routedPorts].filter((name) => !bonds.has(name));
  const activation = [...physicalParents, ...standalonePorts, ...tagged].map((name) => `set interface ${name} state on`);
  return { activation, preview: { file: "02-interfaces.cli", title: "Gaia · Cổng, bond và VLAN", cli: commands.join("\n") + "\n",
    detail: "Dùng console Gaia Clish và giữ cáp dữ liệu rời. Đọc show management interface và show interfaces all, kiểm tra cổng quản trị, IP và alias giữ lại có trùng thiết kế. Khối bond bật member trước khi gán vào bond. Cổng Ethernet có IP trực tiếp và VLAN mới giữ tắt." } };
}

function generate(input: ProjectInput, device: DeviceCatalogEntry) {
  const options = input.platform ?? {};
  const issues: Issue[] = [];
  const blocks: Block[] = [];
  const hostname = input.device.hostname;
  const commands = [`set hostname ${hostname}`];
  const timeout = options.inactivityTimeout ?? "";
  const ntpPrimary = options.ntpPrimary ?? "";
  const ntpSecondary = options.ntpSecondary ?? "";
  const timeoutValid = integerInRange(timeout, 1, 720);

  function report(field: string, message: string) {
    issues.push({ path: `platform.${field}`, section: "baseline", severity: "error", message });
  }
  if (timeoutValid) commands.push(`set inactivity-timeout ${timeout}`);
  else if (timeout) report("inactivityTimeout", "Nhập số phút từ 1 đến 720.");

  const ntpPrimaryValid = isUnicastIpv4(ntpPrimary);
  const ntpSecondaryValid = !ntpSecondary || (isUnicastIpv4(ntpSecondary) && ntpSecondary !== ntpPrimary);
  if ((ntpPrimary || ntpSecondary) && !ntpPrimaryValid) report("ntpPrimary", "Nhập IPv4 hợp lệ cho máy chủ NTP ưu tiên.");
  if (!ntpSecondaryValid) report("ntpSecondary", "Nhập IPv4 hợp lệ và khác máy chủ NTP ưu tiên.");
  const ntpReady = ntpPrimaryValid && ntpSecondaryValid;
  if (ntpReady) {
    for (const server of [ntpPrimary, ntpSecondary].filter(Boolean)) commands.push(`add ntp server address ${server} type server`);
    commands.push(`set ntp server preferred ${ntpPrimary}`, "set ntp active on");
  }

  const controls: BaselineItem[] = [
    { id: "hostname", code: "GAIA-SYS-01", label: "Hostname", group: "Hệ thống", source: "Thông tin thiết bị", value: hostname,
      status: "emit", criterion: "Khớp tên gateway đã quy hoạch.", evidence: "Đối chiếu show hostname.", url: hostnameGuide.url },
    { id: "timeout", code: "GAIA-ADM-01", label: "Thời gian chờ Gaia Clish", group: "Quản trị", source: "Thiết kế quản trị",
      value: timeoutValid ? `${timeout} phút` : "Theo thiết lập Gaia", status: timeoutValid ? "emit" : "missing",
      criterion: "Đặt thời gian chờ theo chính sách quản trị.", evidence: "Đối chiếu show inactivity-timeout.", url: timeoutGuide.url },
    { id: "ntp", code: "GAIA-NTP-01", label: "Đồng bộ giờ", group: "Hệ thống", source: "Thiết kế triển khai",
      value: ntpReady ? [ntpPrimary, ntpSecondary].filter(Boolean).join(" / ") : "Theo thiết kế", status: ntpReady ? "emit" : "missing",
      criterion: "Dùng máy chủ giờ nội bộ đã duyệt.", evidence: "Đối chiếu show ntp servers, show ntp preferred và show ntp current.", url: ntpGuide.url },
    { id: "management", code: "GAIA-ADM-02", label: "Khởi tạo và truy cập quản trị", group: "Quản trị", source: "Quy trình triển khai",
      value: "Theo thiết kế", status: "manual", criterion: "Đối chiếu đường quản trị, AAA, chứng thư và cấu hình gateway trong SmartConsole.",
      evidence: "Kiểm tra Gaia Portal và kết nối Security Management trước khi nối mạng dữ liệu." },
  ];
  const baselineReady = !issues.length;
  if (baselineReady) blocks.push({ file: "01-baseline.cli", title: "Gaia · Baseline quản trị", cli: commands.join("\n") + "\n" });

  const network = networkDesign(options, device, issues);
  const reviewed = options.factoryReviewed === "yes";
  if (network && reviewed) blocks.push({ ...network.preview, file: "02-interfaces.cli" });
  if (network && !reviewed) issues.push({ path: "platform.factoryReviewed", section: "interfaces", severity: "error", pending: true,
    message: "Đối chiếu gateway mới, giữ cáp dữ liệu rời và xác nhận cổng, bond, VLAN đang trống trước khi tải cấu hình mạng." });

  return { issues, blocks, controls: baselineControlStatus(controls, baselineReady), previewBlocks: network ? [network.preview] : [],
    preflight: ["show version all", "show asset system", "show hostname", "show management interface", "show interfaces all", "show bonding groups", "show route", "show inactivity-timeout", "show ntp servers"],
    checks: [
      "Đối chiếu model từ show asset system và Gaia R82 từ show version all. Dùng gateway mới qua console Gaia Clish. Chọn hostname trước khi đăng ký đối tượng với Security Management.",
      "Chuẩn bị đường quản trị độc lập, khóa cấu hình và bản sao lưu. Đọc show management interface và show interfaces all. Loại cổng quản trị đang dùng và mọi subnet chồng lấn với IP hoặc alias giữ lại, gồm các địa chỉ đã khai báo khi khởi tạo gateway. Giữ cáp dữ liệu rời và kiểm tra địa chỉ, DHCP, alias, VLAN, bond và tuyến hiện có.",
      "Đối chiếu cấu hình LACP đầu switch và mỗi parent VLAN chưa có IP trực tiếp. Giữ cổng và VLAN tắt đến bước kiểm tra kế hoạch đấu cáp tương ứng. Bond do driver quản lý sau khi bật member như quy trình Gaia.",
      "Đối chiếu topology và anti-spoofing trên SmartConsole, nạp policy đã duyệt, kiểm tra đường quản trị và đối chiếu bảng đấu cáp. Chỉ bật và nối các cổng dữ liệu sau các bước này.",
      ...(network?.activation.length && reviewed ? ["Bật các cổng theo thứ tự bên dưới khi đã hoàn tất bước trên. Bond tự quản lý trạng thái thông qua các member.",
        ...network.activation.map((command) => `\`${command}\``)] : []),
      "Kiểm tra trạng thái cổng, VLAN và LACP trước khi lưu trên console bằng save config.",
    ],
  };
}

export const gaia: PlatformAdapter = { devices, fields, generate };
