import { baselineControlStatus } from "../platform.ts";
import type { BaselineItem, Block, DeviceCatalogEntry, Issue, Port, PreviewBlock, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformOutput } from "../platform.ts";
import { portNameMap, resolvePortSelection } from "../portRange.ts";
import { integerInRange, parseCidr, validHostname, type ParsedAddress } from "../validator.ts";

const os = "VRP";
const version = "V600R024C10";
const modelParts = [
  { model: "S5735-L24T4XE-A-V2", copper: 24, part: "98012011", productId: "C00000015161" },
  { model: "S5735-L24P4XE-A-V2", copper: 24, part: "98012026-004", productId: "C00000015167", poe: true },
  { model: "S5735-L48T4XE-A-V2", copper: 48, part: "98012040", productId: "C00000015176" },
  { model: "S5735-L48P4XE-A-V2", copper: 48, part: "98012120", productId: "C00000015185", poe: true },
];
const huaweiInfo = "https://info.support.huawei.com/info-finder";
const vlanGuide = "https://e.huawei.com/marketingcloud/pep/asset/20000001/Material/fe5edb8cbf6c4ebcacbaa76768471dec/M3T1A669N1104572602565480582/CloudEngine%20S5700%20and%20S6700%20V600R024C10%20Configuration%20Guide%20-%20WLAN-AC%20_Native%20AC_.pdf";
const lacpGuide = "https://info.support.huawei.com/info-finder/encyclopedia/en/LACP.html";
const datasheet = "https://e-file.huawei.com/marketingcloud/pep/asset/20000001/Material/16c1039e965b42a59ab08d685564c273/M3T1A590N1275837420738318593/Huawei%20CloudEngine%20S5735-L-V2%20Series%20Switch%20Datasheet.pdf";
const lagMaxId = 127;
const lagMaxMembers = 8;
const vlanifCapacity = 1024;

function servicePorts(prefix: "GE" | "10GE", count: number): Port[] {
  const copper = prefix === "GE";
  return Array.from({ length: count }, (_, index) => ({
    name: `${prefix}1/0/${index + 1}`,
    label: copper ? String(index + 1) : `SFP+ ${index + 1}`,
    role: copper ? "Downlink" : "Uplink",
    media: copper ? "1 GbE RJ45" : "10 GbE SFP+",
    physical: true, vlan: true, lacp: true,
    verification: "Huawei · Cổng dịch vụ của switch độc lập, slot 1, card 0.",
  }));
}

const devices: DeviceCatalogEntry[] = modelParts.map(({ model, copper, part, productId, poe }) => ({
  vendor: "huawei", os, model, version, build: "", product: `Huawei CloudEngine ${model}`,
  ports: [...servicePorts("GE", copper).map((port) => poe ? { ...port, note: "Cổng hỗ trợ PoE+." } : port), ...servicePorts("10GE", 4)],
  reservedNames: ["DEFAULT"],
  sources: [
    { label: `Huawei · Phần cứng ${model} (${part})`,
      url: `${huaweiInfo}/vue/mbTool/en/enterprise/hardwarecenter?partNum=${part}&productModel=${model}` },
    { label: `Huawei · Tra cứu CLI theo ${model} và phiên bản`,
      url: `${huaweiInfo}/search-center/en/enterprise/switch/cloudengine-s5735-l-v2-pid-${productId}/commands` },
    { label: `Huawei · Hướng dẫn ${version}, VLAN và Eth-Trunk`, url: vlanGuide },
    { label: "Huawei · Datasheet S5735-L-V2, cổng và giới hạn", url: datasheet },
    { label: "Huawei · LACP", url: lacpGuide },
  ],
}));

const fields: PlatformAdapter["fields"] = [
  { key: "sessionTimeout", label: "Timeout console (phút)", hint: "Mặc định 5 phút. Nhập từ 1 đến 30 phút." },
  { key: "vlans", label: "VLAN và VLANIF", section: "interfaces", multiline: true,
    hint: "Mỗi dòng gồm ID, tên và IPv4/CIDR tùy chọn. Ví dụ 20,USERS hoặc 30,MGMT,192.0.2.1/24. VLAN 1 có sẵn để chọn làm thành viên." },
  { key: "ports", label: "Cổng access hoặc trunk", section: "interfaces", multiline: true,
    hint: "VLAN native phải có trong danh sách VLAN của trunk." },
  { key: "lacp", label: "Nhóm LACP", section: "interfaces", multiline: true,
    hint: "Eth-Trunk 0–127, gồm 2–8 member cùng loại cổng và tốc độ. Ví dụ 1,10GE1/0/1-2,trunk,20+30,30." },
  { key: "factoryReviewed", label: "Xác nhận cổng Huawei", section: "interfaces",
    hint: "Đối chiếu model, phiên bản, slot 1 và cấu hình mặc định của các cổng. Giữ cáp dữ liệu rời.",
    options: [{ value: "yes", label: "Đã xác nhận switch mới độc lập và sẵn sàng qua console" }] },
];

type Report = (key: string, message: string, line?: number) => void;

function rows(value: string, key: string, report: Report) {
  const text = value.replace(/\r\n/g, "\n");
  if (/[^\x20-\x7e\n]/.test(text)) {
    report(key, "Dùng ký tự ASCII in được, mỗi mục trên một dòng.");
    return [];
  }
  return text.split("\n").flatMap((line, index) =>
    line.trim() ? [{ line: index + 1, parts: line.split(",").map((value) => value.trim()) }] : []);
}

function allowedVlanCommands(vlans: string[]) {
  const ranges: { first: number; last: number }[] = [];
  for (const id of vlans.map(Number).sort((a, b) => a - b)) {
    const previous = ranges.at(-1);
    if (previous?.last === id - 1) previous.last = id;
    else ranges.push({ first: id, last: id });
  }
  const specs = ranges.map(({ first, last }) => first === last ? String(first) : `${first} to ${last}`);
  const commands: string[] = [];
  for (let index = 0; index < specs.length; index += 10) {
    commands.push(` port trunk allow-pass vlan ${specs.slice(index, index + 10).join(" ")}`);
  }
  return commands;
}

function membership(mode: string, vlanList: string, native: string, vlans: ReadonlyMap<string, unknown>): string[] | string {
  if (mode === "access") {
    if (native || !vlans.has(vlanList)) return "Mode access cần một VLAN đã khai báo và để trống VLAN native.";
    return [" port link-type access", ` port default vlan ${vlanList}`];
  }
  if (mode !== "trunk") return "Nhập đúng mode access hoặc trunk.";
  const allowed = vlanList.split("+");
  if (new Set(allowed).size !== allowed.length || allowed.some((id) => !vlans.has(id))) {
    return "Dùng các VLAN đã khai báo, cách nhau bằng dấu + và mỗi VLAN chỉ xuất hiện một lần.";
  }
  if (!allowed.includes(native)) return "Nhập VLAN native thuộc danh sách VLAN trunk.";
  return [" port link-type trunk", ...allowedVlanCommands(allowed),
    ` port trunk pvid vlan ${native}`, ...(allowed.includes("1") ? [] : [" undo port trunk allow-pass vlan 1"])];
}

function interfaceDesign(values: Record<string, string>, ports: readonly Port[], report: Report) {
  const vlans = new Map<string, { name: string; address?: ParsedAddress }>([["1", { name: "DEFAULT" }]]);
  const names = new Set(["default"]);
  const lines: string[] = [];
  const staged: string[] = [];
  let vlanifCount = 0;
  for (const { line, parts: [id, name = "", cidr = "", ...extra] } of rows(values.vlans ?? "", "vlans", report)) {
    const address = cidr ? parseCidr(cidr) : undefined;
    if (id === "1") {
      report("vlans", `Dòng ${line} · Chọn VLAN 1 trực tiếp khi gán cổng. VLAN mặc định đã có sẵn.`, line);
    } else if (extra.length || !integerInRange(id, 2, 4094) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,30}$/.test(name) ||
      (cidr && (!address || Number(cidr.split("/")[1]) > 30))) {
      report("vlans", `Dòng ${line} · Nhập VLAN 2–4094, tên ASCII 1–31 ký tự và IPv4/CIDR /1–/30 khi cần VLANIF.`, line);
    } else if (vlans.has(id) || names.has(name.toLowerCase())) {
      report("vlans", `Dòng ${line} · ID hoặc tên VLAN đã được khai báo.`, line);
    } else if (address && vlanifCount >= vlanifCapacity) {
      report("vlans", `Dòng ${line} · Tổng số VLANIF hỗ trợ là ${vlanifCapacity}, kể cả VLANIF hiện có trên thiết bị.`, line);
    } else if (address && [...vlans.values()].some(({ address: other }) =>
      other && other.first <= address.last && address.first <= other.last)) {
      report("vlans", `Dòng ${line} · Subnet VLANIF chồng lấn với subnet đã khai báo.`, line);
    } else {
      vlans.set(id, { name, address });
      if (address) vlanifCount += 1;
      names.add(name.toLowerCase());
      lines.push(`vlan ${id}`, ` name ${name}`, " quit");
    }
  }

  const eligibleNames = portNameMap(ports);
  const media = new Map(ports.filter(({ lacp }) => lacp).map((port) => [port.name, port.media]));
  const usedPorts = new Set<string>();
  const groups = new Set<string>();
  for (const { line, parts: [input, mode = "", vlanList = "", native = "", ...extra] } of rows(values.ports ?? "", "ports", report)) {
    const selection = resolvePortSelection(input, eligibleNames, os);
    const commands = membership(mode, vlanList, native, vlans);
    const duplicate = typeof selection === "string" ? undefined : selection.names.find((port) => usedPorts.has(port));
    const error = typeof selection === "string" ? selection
      : extra.length ? "Nhập cổng, mode, VLAN và VLAN native nếu dùng trunk."
      : typeof commands === "string" ? commands : duplicate ? `Cổng ${duplicate} đã được gán.` : undefined;
    if (error) report("ports", `Dòng ${line} · ${error}`, line);
    if (error || typeof selection === "string" || typeof commands === "string") continue;
    for (const port of selection.names) {
      usedPorts.add(port);
      if (mode === "trunk") staged.push(port);
      lines.push(`interface ${port}`, ...(mode === "trunk" ? [" shutdown"] : []), ...commands, " quit");
    }
  }
  for (const { line, parts: [id, input = "", mode = "", vlanList = "", native = "", ...extra] } of rows(values.lacp ?? "", "lacp", report)) {
    const selection = resolvePortSelection(input, eligibleNames, os);
    const commands = membership(mode, vlanList, native, vlans);
    const members = typeof selection === "string" ? [] : selection.names;
    const duplicate = members.find((port) => usedPorts.has(port));
    const error = !integerInRange(id, 0, lagMaxId) || groups.has(id) || extra.length
      ? `Chọn ID Eth-Trunk 0–${lagMaxId} duy nhất và nhập member cùng VLAN.`
      : typeof selection === "string" ? selection
      : members.length < 2 || members.length > lagMaxMembers || members.some((port) => !media.has(port)) ||
        new Set(members.map((port) => media.get(port))).size !== 1 ? `Chọn 2–${lagMaxMembers} member cùng loại cổng.`
      : duplicate ? `Cổng ${duplicate} đã được gán.` : typeof commands === "string" ? commands : undefined;
    if (error) report("lacp", `Dòng ${line} · ${error}`, line);
    if (error || typeof commands === "string") continue;
    groups.add(id);
    lines.push(`interface Eth-Trunk ${id}`, " mode lacp-static", ...commands, " quit");
    for (const port of members) {
      usedPorts.add(port);
      staged.push(port);
      lines.push(`interface ${port}`, ` eth-trunk ${id}`, " shutdown", " quit");
    }
  }
  for (const [id, { address }] of vlans) {
    if (address) lines.push(`interface Vlanif ${id}`, ` ip address ${address.address} ${address.mask}`, " quit");
  }
  return {
    lines, staged, hasVlanif: vlanifCount > 0,
    switching: { vlans: [...vlans].map(([id, { name }]) => ({ id, name })), usedPorts,
      lag: { groups, minId: 0, maxId: lagMaxId, maxGroups: 128, maxMembers: lagMaxMembers, memberGrouping: "media" as const } },
  };
}

function cliBlock(title: string, lines: string[], file: NonNullable<Block["file"]>, detail?: string): Block & Pick<PreviewBlock, "detail"> {
  return { title, file, cli: ["system-view", ...lines, "return", ""].join("\n"), ...(detail ? { detail } : {}) };
}

function generate(input: ProjectInput, target: DeviceCatalogEntry, networkPorts?: readonly Port[]): PlatformOutput {
  const values = input.platform ?? {};
  const hostname = input.device.hostname;
  const timeout = values.sessionTimeout || "5";
  const blocks: Block[] = [];
  const issues: Issue[] = [];
  const device = devices.find((candidate) => candidate.model === target.model && candidate.version === target.version &&
    candidate.vendor === target.vendor && candidate.build === target.build);
  if (!device || input.device.model !== device.model || input.device.version !== device.version ||
      input.device.vendor !== device.vendor || input.device.build !== device.build) {
    issues.push({ path: "device.model", section: "device", severity: "error", message: "Chọn đúng model và phiên bản VRP đã hỗ trợ." });
    return { issues, blocks, preflight: [], checks: [] };
  }
  const report: Report = (key, message, line) =>
    issues.push({ path: `platform.${key}`, section: "interfaces", severity: "error", message, line });
  if (!validHostname(hostname)) {
    issues.push({ path: "device.hostname", section: "device", severity: "error", message: "Nhập hostname ASCII hợp lệ." });
    return { issues, blocks, preflight: [], checks: [] };
  }
  const timeoutValid = integerInRange(timeout, 1, 30);
  const baseline = [`sysname ${hostname}`];
  if (timeoutValid) baseline.push("user-interface console 0", ` idle-timeout ${timeout} 0`, " quit");
  else issues.push({ path: "platform.sessionTimeout", section: "baseline", severity: "error",
    message: "Nhập timeout console là số nguyên từ 1 đến 30 phút." });
  if (timeoutValid) blocks.push(cliBlock("Huawei · Baseline quản trị", baseline, "01-baseline.cli"));

  const { lines, staged, switching, hasVlanif } = interfaceDesign(values, networkPorts ?? device.ports, report);
  const validDesign = lines.length > 0 && !issues.some(({ section }) => section === "interfaces");
  const reviewed = values.factoryReviewed === "yes";
  const detail = "Dùng console riêng của switch mới độc lập, giữ cáp dữ liệu rời và đối chiếu cấu hình mặc định của cổng trước khi nạp. Dừng nếu CLI hỏi xóa cấu hình VLAN hiện có.";
  const network = validDesign ? cliBlock("Huawei · VLAN, cổng và Eth-Trunk", lines, "02-interfaces.cli",
    staged.length ? `${detail} Bật từng trunk hoặc member bằng undo shutdown sau khi kiểm tra hai đầu.` : detail) : undefined;
  if (network && !reviewed) {
    issues.push({ path: "platform.factoryReviewed", section: "interfaces", severity: "error", pending: true,
      message: "Xác nhận switch mới độc lập, slot 1, trạng thái cổng mặc định và cáp dữ liệu đang rời để tải tệp." });
  }
  const commandUrl = device.sources[1]?.url;
  const controls: BaselineItem[] = [
    { id: "huawei-hostname", code: "VRP-SYS-01", group: "Quản trị", label: "Hostname", value: hostname,
      source: "Người dùng nhập", status: "emit", criterion: "Định danh thiết bị theo sơ đồ.", evidence: "Đối chiếu hostname trên prompt và display current-configuration.", url: commandUrl },
    { id: "huawei-console", code: "VRP-ADM-01", group: "Quản trị", label: "Timeout console",
      value: timeoutValid ? `${timeout} phút` : "Cần thông tin", source: values.sessionTimeout ? "Người dùng nhập" : "Baseline khuyến nghị",
      status: timeoutValid ? "emit" : "missing", criterion: "Giới hạn phiên console nhàn rỗi.",
      evidence: "Đối chiếu cấu hình user-interface console 0.", url: commandUrl },
    { id: "huawei-remote-access", code: "VRP-ADM-02", group: "Quản trị", label: "Truy cập quản trị từ xa", value: "Theo thiết kế quản trị",
      source: "Thiết kế quản trị", status: "manual", criterion: "Đối chiếu SSH, HTTPS, AAA và phạm vi truy cập được duyệt.",
      evidence: "Kiểm tra từ mạng quản trị bằng phiên riêng khi console vẫn sẵn sàng.", url: commandUrl },
  ];
  return {
    issues, blocks, controls: baselineControlStatus(controls, timeoutValid), switching,
    ...(network ? { previewBlocks: [{ ...network, file: "02-interfaces.cli" }],
      ...(reviewed ? { files: [{ name: "02-interfaces.cli", text: network.cli, detail: network.detail }] } : {}) } : {}),
    preflight: ["display version", "display device", "display stack", "display interface brief", "display current-configuration",
      "display vlan", "display port vlan", "display eth-trunk", "display ip interface brief"],
    checks: [
      ...(networkPorts === undefined ? [
        `Đối chiếu ${device.model} và ${device.version} trước khi nạp. Xác nhận switch hoạt động độc lập với member ID 1 và cổng dịch vụ đã chọn ở chế độ Layer 2 mặc định.`,
      ] : []),
      "Nếu port link-type hỏi xóa cấu hình VLAN hiện có, dừng và đọc lại cấu hình cổng để xác nhận thiết bị ở trạng thái xuất xưởng.",
      "Đối chiếu media, tốc độ và VLAN ở cả hai đầu. Đối tác của Eth-Trunk phải đàm phán LACP.",
      ...(staged.length ? [
        `Các cổng chờ bật là ${staged.join(", ")}. Sau khi kiểm tra khi cáp dữ liệu rời, dùng undo shutdown trên từng cổng khi sẵn sàng nối cáp.`,
        "Dùng display eth-trunk và display port vlan để xác nhận trạng thái member, đối tác LACP và VLAN. Dừng khi có sai khác.",
      ] : []),
      ...(hasVlanif ? [`Đối chiếu IP và subnet quản trị. Tính cả VLANIF hiện có trong giới hạn ${vlanifCapacity} VLANIF và xác nhận luồng định tuyến giữa các VLAN theo thiết kế.`] : []),
      "Kiểm tra lại truy cập quản trị và lưu cấu hình theo quy trình bàn giao.",
    ],
  };
}

export function renderHuaweiWithPorts(input: ProjectInput, target: DeviceCatalogEntry, ports: readonly Port[]): PlatformOutput {
  return generate(input, target, ports);
}

export const huawei: PlatformAdapter = { devices, fields, generate };
