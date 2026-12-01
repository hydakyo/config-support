import { baselineControlStatus } from "../platform.ts";
import type { BaselineItem, Block, DeviceCatalogEntry, Issue, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformField, PlatformOutput } from "../platform.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "../portRange.ts";
import { integerInRange, isUnicastIpv4, parseCidr, type ParsedAddress } from "../validator.ts";

const asaDocs = "https://www.cisco.com/c/en/us/td/docs/security/asa/asa924";
const configGuide = `${asaDocs}/configuration/general/asa-924-general-config`;
const release = { label: "Cisco · ASA 9.24(10)", url: `${asaDocs}/release/notes/asarn924.html` };
const compatibility = { label: "Cisco · Đối chiếu ASA 9.24(10) theo model", url: "https://www.cisco.com/c/en/us/td/docs/security/asa/upgrade/asa-upgrade/planning.html" };
const hardware = { label: "Cisco · Firepower 1100 · Sơ đồ cổng", url: "https://www.cisco.com/c/en/us/td/docs/security/firepower/1100/hw/guide/hw-install-11001/overview.html" };
const hardware1010 = { label: "Cisco · Firepower 1010 · Sơ đồ cổng", url: "https://www.cisco.com/c/en/us/td/docs/security/firepower/1010/hw/guide/hw-install-1010/overview.html" };
const defaults = { label: "Cisco · Cấu hình xuất xưởng", url: `${configGuide}/intro-start.html` };
const switchPorts = { label: "Cisco · Firepower 1010 · Chế độ switch và PoE", url: `${configGuide}/interface-switch.html` };
const management = { label: "Cisco · Console và SSH", url: `${configGuide}/admin-management.html` };
const logging = { label: "Cisco · Nhật ký cục bộ", url: `${configGuide}/monitor-syslog.html` };
const time = { label: "Cisco · Hostname và NTP", url: `${configGuide}/basic-hostname-pw.html` };
const routed = { label: "Cisco · Routed interfaces", url: `${configGuide}/interface-routed-tfw.html` };
const etherchannel = { label: "Cisco · EtherChannel", url: `${configGuide}/interface-echannel.html` };
const subinterface = { label: "Cisco · VLAN subinterfaces", url: `${configGuide}/interface-vlan.html` };

export const asa1010Model = "FPR-1010";
export const asa1010FactorySwitchPorts = Array.from({ length: 7 }, (_, index) => `Ethernet1/${index + 2}`);
const poePorts = new Set(["Ethernet1/7", "Ethernet1/8"]);
const models = [asa1010Model, "FPR-1120", "FPR-1140", "FPR-1150"] as const;
const asaDevices = models.map((model): DeviceCatalogEntry => ({
  vendor: "cisco", model, version: "9.24(10)", build: "", os: "Cisco ASA", product: `Firepower ${model.slice(4)} · ASA`,
  ports: [
    { name: "Management1/1", label: "MGMT", role: "Quản trị", media: "RJ45 · 1 GbE", physical: true, vlan: false, lacp: false,
      verification: "Đối chiếu IP quản trị hiện tại qua console ASA." },
    ...Array.from({ length: model === asa1010Model ? 8 : 12 }, (_, index) => {
      const port = index + 1;
      const name = `Ethernet1/${port}`;
      const factoryRole = port === 1 ? "outside" : port === 2 ? "inside" : "";
      const fiber = port > 8;
      const tenGigabit = model === "FPR-1150" && (port === 9 || port === 11);
      return {
        name, label: String(port), frontPanelNumber: String(port),
        role: factoryRole ? `${factoryRole} xuất xưởng` : fiber ? "Data quang" : "Data đồng",
        media: fiber ? tenGigabit ? "SFP/SFP+ · 1/10 GbE" : "SFP · 1 GbE" : "RJ45 · 1 GbE",
        verification: "Đối chiếu tên cổng, transceiver và cấu hình đang chạy bằng show interface.",
        physical: true, vlan: !factoryRole, lacp: !factoryRole,
        ...(factoryRole ? { note: "Cổng đang dành cho vai trò xuất xưởng. Đối chiếu DHCP, NAT và truy cập ASDM theo thiết kế trước khi chuyển mục đích." } : {}),
        ...(model === asa1010Model && port >= 2 ? { note: port === 2 ? "Default VLAN 1 cho inside. Giữ cổng này cho bootstrap khi chạy độc lập."
          : `Default VLAN 1. Chuyển sang routed trước khi cấu hình Layer 3, LACP hoặc VLAN subinterface.${poePorts.has(name) ? " Hỗ trợ PoE+." : ""}` } : {}),
      };
    }),
  ],
  reservedNames: ["management", "inside", "outside", "internal", "metrics_history", "mh"],
  sources: [release, compatibility, ...(model === asa1010Model ? [hardware1010, switchPorts] : [hardware]), defaults, time, management, logging, routed, etherchannel, subinterface],
}));

const fields: PlatformField[] = [
  { key: "consoleTimeout", label: "Timeout đặc quyền console (phút)", hint: "Mặc định 5 phút. Console quay về user EXEC khi hết hạn." },
  { key: "sshTimeout", label: "Timeout SSH (phút)", hint: "Mặc định 5 phút. Áp dụng cho truy cập SSH đã thiết lập." },
  { key: "ntpPrimary", label: "NTP 1 (IPv4)", hint: "Tùy chọn. Dùng máy chủ nội bộ đã duyệt." },
  { key: "ntpSecondary", label: "NTP 2 (IPv4)", hint: "Nguồn dự phòng nếu có." },
  { key: "ports", label: "Cổng Layer 3", section: "interfaces", multiline: true,
    hint: "Mỗi dòng gồm cổng, nameif, security-level, IPv4/CIDR. Ví dụ 3 dmz 50 192.0.2.1/24." },
  { key: "lags", label: "Nhóm LACP", section: "interfaces", multiline: true,
    hint: "Nhập ID và danh sách member. Ví dụ 2 4-5. Nếu dùng IP trên Port-channel, thêm nameif, security-level và IPv4/CIDR." },
  { key: "vlans", label: "VLAN subinterface 802.1Q", section: "interfaces", multiline: true,
    hint: "Nhập parent, VLAN ID, nameif, security-level, IPv4/CIDR. Ví dụ Port-channel2 20 storage 50 198.51.100.1/24." },
  { key: "factoryReviewed", label: "Xác nhận cổng và thiết bị mới", section: "interfaces",
    options: [{ value: "yes", label: "Đã đối chiếu thiết bị routed, single context và cổng trống" }],
    hint: "Dùng console độc lập, giữ cáp dữ liệu rời. Đối chiếu cổng, Port-channel, IP và các tham chiếu trước khi tải." },
];

function cli(lines: string[]) {
  return ["configure terminal", ...lines, "end", ""].join("\n");
}

type NetworkField = "ports" | "lags" | "vlans";
type L3 = { name: string; level: string; ip: ParsedAddress; standby?: string };
export type AsaHaNetwork = { control: string; state?: string; linkSubnets: readonly ParsedAddress[] };
const factorySubnet = parseCidr("192.168.1.1/24")!;
export const asa1010FactoryManagementSubnet = parseCidr("192.168.45.1/24")!;

function networkDesign(input: ProjectInput, device: DeviceCatalogEntry, issues: Issue[],
  ha?: AsaHaNetwork): (Block & { file: "02-interfaces.cli"; detail: string }) | undefined {
  const options = input.platform ?? {};
  const is1010 = device.model === asa1010Model;
  const portNames = portNameMap(device.ports);
  const haPorts = ha ? [ha.control.toLowerCase(), ha.state?.toLowerCase()] : [];
  const isHaPort = (port: string) => haPorts.includes(port.toLowerCase());
  const media = new Map(device.ports.map(({ name, media }) => [name, media]));
  const physical = new Map<string, L3>();
  const lags = new Map<string, { members: string[]; l3?: L3 }>();
  const memberPorts = new Set<string>();
  const parentPorts = new Set<string>();
  const vlans = new Map<string, L3 & { tag: string }>();
  const usedVlanTags = new Set<string>();
  const nameifs = new Set(device.reservedNames.map((name) => name.toLowerCase()));
  if (ha) {
    nameifs.add("fo_control");
    nameifs.add("fo_state");
  }
  const factorySubnets = is1010 ? [factorySubnet, asa1010FactoryManagementSubnet] : [factorySubnet];
  const addresses = [...factorySubnets];
  const vlanLimit = is1010 ? 60 : device.model === "FPR-1120" ? 512 : 1024;

  function report(field: NetworkField, line: number, message: string) {
    issues.push({ path: `platform.${field}`, section: "interfaces", severity: "error", line, message: `Dòng ${line} · ${message}` });
  }

  function rows(field: NetworkField, consume: (tokens: string[], line: number) => void) {
    for (const [index, line] of (options[field] ?? "").split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      if (/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}/u.test(line)) {
        report(field, index + 1, "Dòng có ký tự điều khiển. Nhập lại thông số cổng.");
        continue;
      }
      consume(splitPortRow(line), index + 1);
    }
  }

  function l3(tokens: string[], field: NetworkField, line: number): L3 | undefined {
    const [name = "", level = "", cidr = "", standby] = tokens;
    const key = name.toLowerCase();
    const ip = parseCidr(cidr);
    if (tokens.length < 3 || tokens.length > (ha ? 4 : 3) || !/^[a-z][a-z0-9_-]{0,47}$/i.test(name) || !integerInRange(level, 0, 100) || !ip || ip.first === ip.last) {
      report(field, line, "Nhập nameif, security-level từ 0 đến 100 và IPv4/CIDR của cổng.");
      return;
    }
    if (nameifs.has(key)) {
      report(field, line, ha ? "Nameif đã dùng hoặc được dành riêng cho cấu hình xuất xưởng và ASA HA."
        : "Nameif đã dùng hoặc dành riêng cho cấu hình xuất xưởng.");
      return;
    }
    if (ha) {
      if (ip.mask === "255.255.255.254") {
        if (standby !== undefined) {
          report(field, line, "Với mạng điểm-điểm /31, để trống IPv4 standby.");
          return;
        }
      } else {
        const peer = parseCidr(`${standby ?? ""}/${cidr.split("/")[1]}`);
        if (!peer || peer.address === ip.address || peer.first !== ip.first) {
          report(field, line, "Thêm một IPv4 standby hợp lệ khác địa chỉ active và thuộc cùng subnet.");
          return;
        }
      }
      if (ha.linkSubnets.some(({ first, last }) => ip.first <= last && ip.last >= first)) {
        report(field, line, "Subnet chồng lấn với mạng failover hoặc state link.");
        return;
      }
    }
    if (addresses.some(({ first, last }) => ip.first <= last && ip.last >= first)) {
      report(field, line, `Subnet chồng lấn với cổng khác hoặc mạng xuất xưởng ${is1010 ? "192.168.1.0/24 và 192.168.45.0/24" : "inside 192.168.1.0/24"}.`);
      return;
    }
    // The factory configuration already names outside, inside and management.
    if (is1010 && addresses.length - factorySubnets.length >= 57) {
      report(field, line, "Firepower 1010 hỗ trợ tối đa 60 interface có nameif, gồm 3 interface xuất xưởng.");
      return;
    }
    nameifs.add(key);
    addresses.push(ip);
    return { name, level, ip, standby };
  }

  rows("ports", ([selection, ...tokens], line) => {
    const selected = portNames.get(selection.toLowerCase());
    if (!selected || physical.has(selected)) {
      report("ports", line, "Chọn một cổng dữ liệu còn trống trong danh mục. Cổng inside, outside và quản trị đã dành riêng.");
      return;
    }
    if (isHaPort(selected)) {
      report("ports", line, "Cổng này đã dành riêng cho failover hoặc state link.");
      return;
    }
    const settings = l3(tokens, "ports", line);
    if (settings) physical.set(selected, settings);
  });

  rows("lags", ([id, selection = "", ...tokens], line) => {
    const name = `Port-channel${id}`;
    const maxGroup = is1010 ? 8 : 48;
    if (!integerInRange(id, 1, maxGroup) || lags.has(name.toLowerCase())) {
      report("lags", line, `Chọn ID Port-channel chưa sử dụng từ 1 đến ${maxGroup}.`);
      return;
    }
    const selected = resolvePortSelection(selection, portNames);
    if (typeof selected === "string") {
      report("lags", line, selected);
      return;
    }
    const { names } = selected;
    if (names.some(isHaPort)) {
      report("lags", line, "Nhóm LACP chứa cổng đã dành riêng cho failover hoặc state link.");
      return;
    }
    if (names.length < 2 || names.some((port) => physical.has(port) || memberPorts.has(port) || media.get(port) !== media.get(names[0]))) {
      report("lags", line, "Chọn ít nhất hai cổng cùng loại và dải tốc độ, chưa được gán Layer 3 hoặc dùng trong nhóm LACP khác.");
      return;
    }
    const settings = tokens.length ? l3(tokens, "lags", line) : undefined;
    if (tokens.length && !settings) return;
    names.forEach((port) => memberPorts.add(port));
    lags.set(name.toLowerCase(), { members: names, l3: settings });
  });

  rows("vlans", ([parent, tag = "", ...tokens], line) => {
    const key = parent.toLowerCase();
    const lag = lags.get(key);
    const selected = portNames.get(key) ?? (lag ? `Port-channel${key.slice("port-channel".length)}` : undefined);
    if (!selected || memberPorts.has(selected)) {
      report("vlans", line, "Chọn cổng dữ liệu còn trống hoặc Port-channel đã khai báo. LACP member dùng VLAN trên Port-channel.");
      return;
    }
    if (isHaPort(selected)) {
      report("vlans", line, "Parent VLAN này đã dành riêng cho failover hoặc state link.");
      return;
    }
    if (physical.has(selected) || lag?.l3) {
      report("vlans", line, "Dành parent cho các subinterface tagged. Chuyển IPv4 và nameif của parent sang subinterface.");
      return;
    }
    const name = `${selected}.${tag}`;
    const firstTag = is1010 ? 2 : 1;
    if (!integerInRange(tag, firstTag, 4094) || usedVlanTags.has(tag) || vlans.size >= vlanLimit) {
      report("vlans", line, `Dùng VLAN ${firstTag}–4094 chưa gán cho subinterface nào khác. ${is1010 ? "VLAN 1 dành cho VLAN interface của switch mặc định." : `Model cho phép tối đa ${vlanLimit} VLAN subinterface.`}`);
      return;
    }
    const settings = l3(tokens, "vlans", line);
    if (!settings) return;
    vlans.set(name, { ...settings, tag });
    usedVlanTags.add(tag);
    if (!lag) parentPorts.add(selected);
  });

  if (issues.some(({ section }) => section === "interfaces")) return;
  if (!physical.size && !lags.size && !vlans.size) return;
  const config: string[] = [];
  function stanza(port: string, commands: string[]) {
    const routed = is1010 && asa1010FactorySwitchPorts.includes(port) ? [" no switchport"] : [];
    config.push(`interface ${port}`, " shutdown", ...routed, ...commands.map((command) => " " + command), " exit");
  }
  const routedCommands = ({ name, level, ip, standby }: L3) => [
    `nameif ${name}`, `security-level ${level}`, `ip address ${ip.address} ${ip.mask}${standby ? ` standby ${standby}` : ""}`,
  ];
  for (const [port, settings] of physical) stanza(port, routedCommands(settings));
  for (const port of parentPorts) stanza(port, []);
  for (const [key, { members, l3: settings }] of lags) {
    const id = key.slice("port-channel".length);
    stanza(`Port-channel${id}`, []);
    for (const member of members) stanza(member, [
      ...(is1010 && poePorts.has(member) ? ["power inline never"] : []), `channel-group ${id} mode active`,
    ]);
    if (settings) stanza(`Port-channel${id}`, routedCommands(settings));
  }
  for (const [name, { tag, ...settings }] of vlans) stanza(name, [`vlan ${tag}`, ...routedCommands(settings)]);
  return { file: "02-interfaces.cli", title: "ASA · Chuẩn bị cổng, LACP và VLAN", cli: cli(config),
    detail: (is1010 ? "Qua console, đối chiếu các cổng đã chọn thuộc VLAN 1 mặc định hoặc là cổng routed trống. CLI chuyển các cổng này sang routed. " : "") +
      "Giữ các cổng đã chọn ở trạng thái shutdown. Đối chiếu cấu hình chính sách, switch đối diện và giấy phép trước khi bật cổng." };
}

export function renderAsaPlatform(input: ProjectInput, device: DeviceCatalogEntry, ha?: AsaHaNetwork): PlatformOutput {
  const is1010 = device.model === asa1010Model;
  const { consoleTimeout = "", sshTimeout = "", ntpPrimary = "", ntpSecondary = "" } = input.platform ?? {};
  const issues: Issue[] = [];
  const blocks: Block[] = [];
  const controls: BaselineItem[] = [];
  const baseline = [`hostname ${input.device.hostname}`];
  for (const [id, code, command, value] of [
    ["consoleTimeout", "ASA-ADM-01", "console timeout", consoleTimeout],
    ["sshTimeout", "ASA-ADM-02", "ssh timeout", sshTimeout],
  ] as const) {
    const minutes = value || "5";
    const valid = integerInRange(minutes, 1, 60);
    if (valid) baseline.push(`${command} ${minutes}`);
    else issues.push({ path: `platform.${id}`, section: "baseline", severity: "error", message: "Nhập timeout từ 1 đến 60 phút." });
    controls.push({ id, code, group: "Quản trị", label: id === "consoleTimeout" ? "Thời gian chờ đặc quyền console" : "Thời gian chờ SSH",
      value: valid ? `${minutes} phút` : "Chưa hợp lệ", source: value ? "Người dùng nhập" : "Baseline khuyến nghị",
      status: valid ? "emit" : "missing", criterion: "Giới hạn thời gian phiên quản trị không hoạt động.",
      evidence: "Đối chiếu cấu hình và thử một phiên quản trị.", url: management.url });
  }
  baseline.push("logging enable", "logging buffered notifications");
  const ntpRequested = Boolean(ntpPrimary || ntpSecondary);
  const ntpValid = isUnicastIpv4(ntpPrimary) && (!ntpSecondary || (isUnicastIpv4(ntpSecondary) && ntpSecondary !== ntpPrimary));
  if (ntpRequested && !ntpValid) {
    issues.push({ path: `platform.${isUnicastIpv4(ntpPrimary) ? "ntpSecondary" : "ntpPrimary"}`, section: "baseline",
      severity: "error", message: "Nhập IPv4 hợp lệ cho nguồn NTP chính. Nguồn dự phòng phải dùng địa chỉ khác." });
  }
  if (ntpValid) {
    baseline.push(`ntp server ${ntpPrimary} prefer`);
    if (ntpSecondary) baseline.push(`ntp server ${ntpSecondary}`);
  }
  controls.push(
    { id: "hostname", code: "ASA-SYS-01", group: "Hệ thống", label: "Hostname", value: input.device.hostname, status: "emit",
      source: "Thông tin thiết bị", criterion: "Khớp tên trong danh mục thiết bị.", evidence: "Đối chiếu show hostname.", url: time.url },
    { id: "log", code: "ASA-LOG-01", group: "Nhật ký", label: "Log buffered", value: "Notifications", status: "emit",
      source: "Baseline khuyến nghị", criterion: "Ghi sự kiện vào bộ đệm cục bộ.", evidence: "Đối chiếu show logging.", url: logging.url },
    { id: "ntp", code: "ASA-NET-01", group: "Hệ thống", label: "Nguồn giờ NTP", value: ntpValid ? [ntpPrimary, ntpSecondary].filter(Boolean).join(" / ") : "Theo thiết kế",
      status: ntpValid ? "emit" : "missing", source: "Thông tin triển khai", criterion: "Dùng nguồn giờ nội bộ được duyệt.",
      evidence: "Kiểm tra show ntp status và show ntp associations.", url: time.url },
    { id: "access", code: "ASA-ADM-03", group: "Quản trị", label: "AAA, ASDM, SSH và TLS", value: "Theo thiết kế", status: "manual",
      source: "Thông tin triển khai", criterion: "Đối chiếu nguồn quản trị, chứng thư và phương án truy cập qua console.",
      evidence: "Kiểm tra quyền truy cập trên đúng interface quản trị trước khi đấu mạng.", url: management.url },
  );
  const baselineReady = !issues.length;
  if (baselineReady) blocks.push({ file: "01-baseline.cli", title: "Cisco ASA · Baseline quản trị", cli: cli(baseline) });
  const network = networkDesign(input, device, issues, ha);
  const reviewed = input.platform?.factoryReviewed === "yes";
  if (network && reviewed) blocks.push(network);
  else if (network) issues.push({ path: "platform.factoryReviewed", section: "interfaces", severity: "error", pending: true,
    message: is1010 ? "Đối chiếu các cổng đã chọn thuộc VLAN 1 mặc định hoặc đang là cổng routed trống trước khi tải cấu hình mạng."
      : ha ? "Đối chiếu các cổng còn trống của cặp ASA routed, single context trước khi tải cấu hình mạng."
      : "Đối chiếu ASA standalone, routed, single context và các cổng trống trước khi tải cấu hình mạng." });
  return { issues, blocks, previewBlocks: network ? [network] : [],
    preflight: ["show version", "show firewall", "show mode", "show failover", "show interface ip brief",
      "show running-config interface", "show port-channel summary", ...(ntpValid ? ["show ntp status"] : [])],
    checks: [
      ha ? "Đối chiếu hai Cisco ASA cùng model và phiên bản, routed mode và single context. Nạp cấu hình mạng trên Active."
        : "Đối chiếu Cisco ASA, đúng model và phiên bản, routed mode, single context và thiết bị mới chạy độc lập.",
      `Dùng console riêng và giữ cáp dữ liệu rời. Rà Ethernet1/1 outside, ${is1010 ? "Vlan1 inside, các member Ethernet1/2–8" : "Ethernet1/2 inside"}, Management1/1, DHCP, DNS, NAT, default route và phạm vi truy cập ASDM theo cấu hình xuất xưởng.`,
      "Đối chiếu địa chỉ mới với subnet DHCP của outside và management. Xác minh cổng dữ liệu và ID Port-channel còn trống.",
      "Với LACP, đối chiếu tốc độ của từng member và LACPDU untagged từ đầu đối diện. Với VLAN, kiểm tra trunk 802.1Q và tag ở đầu đối diện.",
      ...(is1010 ? ["Đối chiếu Essentials. Kiểm tra cổng được chuyển sang routed và PoE đã tắt trên Ethernet1/7 hoặc 1/8 nếu dùng làm LACP member. VLAN 1 dành cho switch mặc định."] : []),
      "Khối cấu hình mạng đặt các cổng được chọn ở trạng thái shutdown. Đối chiếu chính sách liên vùng, NAT và tuyến trước khi bật cổng theo phương án triển khai.",
    ], controls: baselineControlStatus(controls, baselineReady) };
}

export const asa: PlatformAdapter = { devices: asaDevices, fields,
  fieldsForDevice: (device) => device.model !== asa1010Model ? fields : fields.map((field) => field.key === "factoryReviewed" ? {
    ...field, options: [{ value: "yes", label: "Đã đối chiếu thiết bị routed, single context và các cổng đã chọn" }],
    hint: "Giữ cáp dữ liệu rời, qua console riêng đối chiếu cổng đang thuộc VLAN 1 mặc định hoặc là cổng routed trống. Kiểm tra các tham chiếu trước khi tải.",
  } : field), generate: renderAsaPlatform };
