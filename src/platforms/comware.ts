import type { BaselineItem, DeviceCatalogEntry, Issue, Port, ProjectInput } from "../model.ts";
import type { PlatformAdapter, PlatformOutput } from "../platform.ts";
import { portNameMap, resolvePortSelection, splitPortRow } from "../portRange.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname } from "../validator.ts";

const docs = "https://arubanetworking.hpe.com/techdocs/Switches/FlexNetwork/5140-EI";
const release = {
  label: "HPE · 5140 EI R6351P02-US Release Notes",
  url: "https://www.arubanetworks.com/techdocs/comware/RN/HPE5140EICMW710R6351P02US_RN.pdf",
};
const hardware = {
  label: "HPE · 5140 EI QuickSpecs",
  url: "https://www.hpe.com/psnow/doc/a50002579enw",
};
const fundamentals = { label: "HPE · 5140 EI Fundamentals Command Reference", url: `${docs}/5200-7797.pdf` };
const irf = { label: "HPE · 5140 EI Virtual Technologies Configuration Guide", url: `${docs}/5200-7784.pdf` };
const switching = { label: "HPE · 5140 EI Layer 2 Switching Configuration Guide", url: `${docs}/5200-7785.pdf` };
const ipServices = { label: "HPE · 5140 EI Layer 3 IP Services Configuration Guide", url: `${docs}/5200-7786.pdf` };
const monitoring = { label: "HPE · 5140 EI Network Management and Monitoring", url: `${docs}/5200-7793.pdf` };
const docs5520 = "https://arubanetworking.hpe.com/techdocs/Switches/FlexNetwork/5520-HI";
const release5520 = {
  label: "HPE · 5520 HI R6530P03 Release Notes",
  url: "https://arubanetworking.hpe.com/techdocs/comware/RN/HPE5520HI_CMW710R6530P03RM.pdf",
};
const hardware5520 = { label: "HPE · 5520 HI Installation Guide", url: `${docs5520}/5200-8297.pdf` };
const fundamentals5520 = { label: "HPE · 5520 HI Fundamentals Command Reference", url: `${docs5520}/5200-8316.pdf` };
const switching5520 = { label: "HPE · 5520 HI Layer 2 LAN Switching Configuration Guide", url: `${docs5520}/5200-8302.pdf` };
const switchingCommands5520 = { label: "HPE · 5520 HI Layer 2 LAN Switching Command Reference", url: `${docs5520}/5200-8318.pdf` };
const ipServices5520 = { label: "HPE · 5520 HI Layer 3 IP Services Configuration Guide", url: `${docs5520}/5200-8303.pdf` };
const monitoring5520 = { label: "HPE · 5520 HI Network Management and Monitoring Command Reference", url: `${docs5520}/5200-8326.pdf` };
const release5510 = {
  label: "HPE · 5510 HI R3507P18-US Release Notes",
  url: "https://arubanetworking.hpe.com/techdocs/comware/RN/HPE5510HICMW710R3507P18US_RN.pdf",
};
const hardware5510 = {
  label: "HPE · 5510 HI Installation Guide",
  url: "https://support.hpe.com/hpesc/public/api/document/c04904840?v=1713955904000",
};
const fundamentals5510 = {
  label: "HPE · 5510 HI Fundamentals Configuration Guide",
  url: "https://support.hpe.com/hpesc/public/api/document/a00007123en_us?v=1765792920000",
};
const switching5510 = {
  label: "HPE · 5510 HI Layer 2 LAN Switching Configuration Guide",
  url: "https://support.hpe.com/hpesc/public/api/document/c04904726?v=1769496804000",
};
const ipServices5510 = {
  label: "HPE · 5510 HI Layer 3 IP Services Command Reference",
  url: "https://support.hpe.com/hpesc/public/api/document/a00007147en_us?v=1632337820000",
};
const monitoring5510 = {
  label: "HPE · 5510 HI Network Management and Monitoring Configuration Guide",
  url: "https://support.hpe.com/hpesc/public/api/document/a00007133en_us?v=1632317169000",
};

function deviceEntry(model: string, copperCount: number): DeviceCatalogEntry {
  const ports = Array.from({ length: copperCount + 4 }, (_, index): Port => {
    const number = index + 1;
    const copper = number <= copperCount;
    return {
      name: `${copper ? "GigabitEthernet" : "Ten-GigabitEthernet"}1/0/${number}`,
      label: String(number), role: copper ? "Data" : "Uplink",
      media: copper ? "1 GbE RJ45" : "1/10 GbE SFP/SFP+",
      physical: true, vlan: true, lacp: true,
      verification: "Cổng tích hợp trên switch độc lập có member ID 1",
      note: copper ? undefined : "Đối chiếu transceiver, tốc độ và ràng buộc IRF trước khi dùng.",
    };
  });
  return {
    vendor: "hpe", os: "Comware 7", model, product: `HPE FlexNetwork 5140 EI ${copperCount}G 4SFP+ (${model})`,
    version: "7.1.070", build: "R6351P02-US", ports, reservedNames: [],
    sources: [release, hardware, fundamentals, irf, switching, ipServices, monitoring],
  };
}

function copperDevice(series: "5520 HI" | "5510 HI", model: string, copperCount: 24 | 48, poe = false): DeviceCatalogEntry {
  const is5510 = series === "5510 HI";
  return {
    vendor: "hpe", os: "Comware 7", model, product: `HPE FlexNetwork ${series} ${copperCount}G${poe ? " PoE+" : ""} 4SFP+ (${model})`,
    version: "7.1.070", build: is5510 ? "R3507P18-US" : "R6530P03", reservedNames: [],
    ports: Array.from({ length: copperCount }, (_, index): Port => ({
      name: `GigabitEthernet1/0/${index + 1}`, label: String(index + 1), role: poe ? "Data PoE+" : "Data",
      media: "1 GbE RJ45", physical: true, vlan: true, lacp: true,
      verification: "Cổng GigabitEthernet tích hợp trên switch độc lập member ID 1.",
      note: model === "R8M25A" ? "Nếu là cổng combo, xác nhận nhánh RJ45 đang hoạt động trước khi dùng."
        : is5510 && index >= 40 ? "Cổng 41–48 khả dụng ở mode card 0 hoặc 1. Xác nhận qua display port-configuration-mode status."
          : undefined,
    })),
    sources: is5510
      ? [release5510, hardware5510, fundamentals5510, switching5510, ipServices5510, monitoring5510]
      : [release5520, hardware5520, fundamentals5520, switching5520, switchingCommands5520, ipServices5520, monitoring5520],
  };
}

const models5520 = [
  copperDevice("5520 HI", "R8M25A", 24), copperDevice("5520 HI", "R8M26A", 48),
  copperDevice("5520 HI", "R8M28A", 24, true), copperDevice("5520 HI", "R8M29A", 48, true),
];
const models5510 = [
  copperDevice("5510 HI", "JH145A", 24), copperDevice("5510 HI", "JH146A", 48),
  copperDevice("5510 HI", "JH147A", 24, true), copperDevice("5510 HI", "JH148A", 48, true),
];
const devices = [deviceEntry("JL828A", 24), deviceEntry("JL829A", 48), ...models5520, ...models5510];
const is5510Device = (device: DeviceCatalogEntry) => models5510.some(({ model }) => model === device.model);
const has5510CardModes = (device: DeviceCatalogEntry) => device.model === "JH146A" || device.model === "JH148A";
const preflight = [
  "display version", "display device", "display irf", "display interface brief",
  "display vlan brief", "display link-aggregation verbose", "display stp brief",
  "display ip interface brief",
];

type Report = (key: string, message: string, line?: number) => void;
type Address = NonNullable<ReturnType<typeof parseCidr>>;
const cli = (lines: string[]) => ["system-view", ...lines, "return", ""].join("\n");
const byNumber = (a: string, b: string) => Number(a) - Number(b);

function rows(raw: string, key: string, report: Report): string[][] {
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(raw) || /\r(?!\n)/.test(raw)) {
    report(key, "Chỉ nhập ký tự ASCII in được và dùng một dòng cho mỗi mục.");
    return [];
  }
  return raw.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return [];
    return key === "ports" ? splitPortRow(trimmed) : trimmed.split(/[ \t]+/);
  });
}

export function configureComwareNetwork(
  values: Record<string, string>, device: DeviceCatalogEntry, report: Report,
  irf?: { madVlan: string; madSubnet?: Address },
) {
  const stageLag = is5510Device(device);
  const vlanRows = rows(values.vlans ?? "", "vlans", report);
  const portRows = rows(values.ports ?? "", "ports", report);
  const lagRows = rows(values.lacp ?? "", "lacp", report);
  const requested = [values.vlans, values.ports, values.lacp].some((value) => value?.trim());
  if (requested && !irf && values.factoryReviewed !== "yes") {
    report("factoryReviewed", "Xác nhận switch mới độc lập member ID 1, cổng/VLAN sẵn sàng, chưa có LAG động và chưa nối cáp dữ liệu.");
  }

  const vlanIds = new Map([["1", "Mặc định"]]);
  const vlanNames = new Set<string>();
  const addresses: Address[] = irf?.madSubnet ? [irf.madSubnet] : [];
  const vlans: string[] = [];
  const svis: string[] = [];
  for (const [index, [id, name, cidr, ...extra]] of vlanRows.entries()) {
    if (!id) continue;
    const line = index + 1;
    const address = cidr ? parseCidr(cidr) : undefined;
    if (id === irf?.madVlan) {
      report("vlans", `Dòng ${line}: VLAN ${id} được giữ riêng cho BFD MAD.`, line);
      continue;
    }
    if (!integerInRange(id, 2, 4094) || vlanIds.has(id) || !name ||
      !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name) || vlanNames.has(name.toLowerCase()) || extra.length) {
      report("vlans", `Dòng ${line}: VLAN ID 2–4094 và tên ASCII 1–32 ký tự phải hợp lệ, không trùng.`, line);
      continue;
    }
    if (cidr && (!address || addresses.some((other) => address.first <= other.last && other.first <= address.last))) {
      report("vlans", `Dòng ${line}: IPv4/CIDR SVI không hợp lệ hoặc subnet chồng lấn.`, line);
      continue;
    }
    if (address && irf && addresses.length - Number(Boolean(irf.madSubnet)) >= 31) {
      report("vlans", `Dòng ${line}: tối đa 31 SVI dữ liệu. Một VLAN-interface được dành cho BFD MAD.`, line);
      continue;
    }
    vlanIds.set(id, name);
    vlanNames.add(name.toLowerCase());
    vlans.push(`vlan ${id}`, ` name ${name}`, " quit");
    if (address) {
      addresses.push(address);
      svis.push(`interface vlan-interface ${id}`, ` ip address ${address.address} ${address.mask}`, " quit");
    }
  }

  function membership(tokens: string[]): string[] | undefined {
    const [mode, pvid, permitted] = tokens;
    if (!vlanIds.has(pvid)) return;
    if (mode === "access" && tokens.length === 2) return [" port link-type access", ` port access vlan ${pvid}`];
    if (mode !== "trunk" || tokens.length !== 3) return;
    const ids = permitted.split(",");
    if (!ids.includes(pvid) || new Set(ids).size !== ids.length || ids.some((id) => !vlanIds.has(id))) return;
    return [
      " port link-type trunk",
      ` port trunk permit vlan ${ids.sort(byNumber).join(" ")}`,
      ` port trunk pvid vlan ${pvid}`,
      ...(ids.includes("1") ? [] : [" undo port trunk permit vlan 1"]),
    ];
  }

  const ports = new Map(device.ports.filter((port) => port.physical).map((port) => [port.name.toLowerCase(), port]));
  const vlanPortNames = portNameMap(device.ports);
  const usedPorts = new Set<string>();
  const portCommands: string[] = [];
  for (const [index, [selection, ...tokens]] of portRows.entries()) {
    if (!selection) continue;
    const line = index + 1;
    const selected = resolvePortSelection(selection, vlanPortNames);
    if (typeof selected === "string") {
      report("ports", `Dòng ${line}: ${selected}`, line);
      continue;
    }
    const duplicate = selected.names.find((name) => usedPorts.has(name));
    if (duplicate) {
      report("ports", `Dòng ${line}: cổng ${duplicate} đã được gán ở dòng khác.`, line);
      continue;
    }
    const lines = tokens.length === 1 && tokens[0] === "shutdown" ? [" shutdown"] : membership(tokens);
    if (!lines) {
      report("ports", `Dòng ${line}: dùng mode access/trunk và VLAN đã khai báo, hoặc nhập shutdown. Trunk cần PVID trong danh sách VLAN cho phép.`, line);
      continue;
    }
    for (const name of selected.names) {
      usedPorts.add(name);
      portCommands.push(`interface ${name}`, ...lines, " quit");
    }
  }

  const groups = new Set<string>();
  const localGroups = new Map<string, number>();
  const lagCommands: string[] = [];
  for (const [index, [id, list, ...tokens]] of lagRows.entries()) {
    if (!id) continue;
    const line = index + 1;
    const names = (list ?? "").split(",");
    const members = names.map((name) => ports.get(name.toLowerCase()));
    const lines = membership(tokens);
    if (!integerInRange(id, 1, 1024) || groups.has(id) || members.length < 2 || members.length > 8 || !lines ||
      new Set(names.map((name) => name.toLowerCase())).size !== names.length ||
      members.some((port) => !port?.lacp || usedPorts.has(port.name)) ||
      new Set(members.map((port) => port?.media)).size !== 1) {
      report("lacp", `Dòng ${line}: cần ID nhóm duy nhất (1–1024), 2–8 cổng rảnh cùng loại và VLAN/PVID hợp lệ.`, line);
      continue;
    }
    if (irf) {
      const memberIds = new Set(members.map((port) => /([12])\/0\//.exec(port?.name ?? "")?.[1]));
      const [memberId] = memberIds;
      if (memberIds.size === 1 && memberId) {
        const localCount = localGroups.get(memberId) ?? 0;
        if (localCount >= 14) {
          report("lacp", `Dòng ${line}: tối đa 14 nhóm LACP cục bộ cho member ${memberId}.`, line);
          continue;
        }
        localGroups.set(memberId, localCount + 1);
      }
    }
    groups.add(id);
    lagCommands.push(`interface bridge-aggregation ${id}`, ...(stageLag ? [" shutdown"] : []), " link-aggregation mode dynamic", " quit");
    // Add untouched factory-default members first. Apply VLAN attributes on the aggregate so they propagate.
    for (const port of members) {
      if (!port) continue;
      usedPorts.add(port.name);
      lagCommands.push(`interface ${port.name}`, ` port link-aggregation group ${id}`, " quit");
    }
    lagCommands.push(`interface bridge-aggregation ${id}`, ...lines, " quit");
  }
  const lines = [
    ...vlans, ...portCommands,
    ...(groups.size && !stageLag ? ["lacp default-selected-port disable"] : []),
    ...lagCommands,
    ...svis,
  ];
  return {
    lines, groups,
    switching: {
      vlans: [...vlanIds].map(([id, name]) => ({ id, name })),
      usedPorts,
      lag: { groups, minId: 1, maxId: 1024, maxMembers: 8 },
    },
  };
}

function generate(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput {
  const issues: Issue[] = [];
  const is5520 = models5520.some(({ model }) => model === device.model);
  const is5510 = is5510Device(device);
  const cardModes = has5510CardModes(device);
  const restHttp = is5520 || is5510;
  const references = is5510
    ? { fundamentals: fundamentals5510, switching: switching5510, ipServices: ipServices5510, monitoring: monitoring5510 }
    : is5520
      ? { fundamentals: fundamentals5520, switching: switching5520, ipServices: ipServices5520, monitoring: monitoring5520 }
      : { fundamentals, switching, ipServices, monitoring };
  const output: PlatformOutput = {
    issues, blocks: [], preflight: [
      ...preflight, restHttp ? "display current-configuration" : "display ip http",
      ...(cardModes ? ["display port-configuration-mode status"] : []),
    ],
    checks: [
      is5520
        ? `Đối chiếu ${device.model}, Comware 7.1.070 Release 6530P03 và tên boot/system image qua display version. Dùng switch mới chạy độc lập có member ID 1 và CLI non-FIPS.`
        : "Đối chiếu model, Comware 7.1.070, release và hậu tố -US của tên boot/system image qua display version. Dùng switch mới chạy độc lập có member ID 1 và CLI non-FIPS.",
      "Dùng console và chuẩn bị bản sao lưu trước khi đổi quyền truy cập. Kiểm tra SSH, AAA và mạng quản trị theo thiết kế trước khi cắt dịch vụ cũ.",
      ...(is5520 ? [`Phạm vi 5520 HI là ${device.ports.length} interface GigabitEthernet ở nhánh RJ45. SFP+, khe mở rộng và IRF cần cấu hình riêng.`] : []),
      ...(is5510 ? [
        `Đối chiếu ${device.model}, 7.1.070 Release 3507P18-US và tên boot/system image. Phạm vi gồm ${device.ports.length} cổng RJ45. SFP+, cổng quản trị, khe mở rộng, IRF và cấp nguồn PoE cần quy trình riêng.`,
        "Đối chiếu cấu hình dịch vụ quản trị và kiểm tra cổng TCP thực tế qua mạng quản trị để xác nhận HTTP không mã hóa đã tắt.",
      ] : []),
      ...(cardModes ? ["Nếu dùng GigabitEthernet1/0/41–48, xác nhận mode card 0 hoặc 1 bằng display port-configuration-mode status và đối chiếu cổng trong display interface brief. Mode 2 dành các cổng này cho card mở rộng."] : []),
      ...(device.model === "R8M25A" ? ["Đối chiếu media thực tế trên cổng combo."] : []),
      "Đối chiếu đường đến DNS/SNTP trong bảng định tuyến công cộng. SNTP chỉ là client. Nếu cần NTP có xác thực hoặc độ chính xác cao hơn, thiết kế riêng.",
      "Giữ cáp dữ liệu rời khi nạp cấu hình qua console. Chỉ dùng cổng mặc định chưa có ràng buộc hoặc đã được chuẩn bị theo hồ sơ. Đối chiếu VLAN, PVID, STP, peer LACP và tốc độ/duplex trước khi nối cáp.",
      is5510
        ? "Giữ các Bridge-Aggregation mới ở trạng thái shutdown đến khi đầu kia đã cấu hình LACP. HPE 5510 HI có thể chuyển tiếp qua một member nếu thiếu LACPDU từ peer."
        : "Khi tạo LAG, lacp default-selected-port disable áp dụng cho mọi LAG động trên switch. Xác nhận thiết bị mới chưa có LAG động trước khi chạy.",
      "Các SVI IPv4 dùng bảng định tuyến công cộng và có thể định tuyến giữa VLAN. Đối chiếu yêu cầu phân đoạn trước khi nối cáp.",
      "Tệp áp dụng vào cấu hình đang chạy từ user view. Dừng nếu CLI báo lỗi. Xác nhận bằng display vlan brief, display port trunk, display link-aggregation verbose, display stp brief và display ip interface brief trước khi lưu theo quy trình.",
      "Thiết kế gateway, VRF, IRF/MLAG, trunk đặc biệt, SNMP, syslog từ xa và quản trị tập trung cần quy trình riêng.",
    ],
  };
  const target = devices.find((entry) =>
    entry.vendor === input.device.vendor && entry.model === input.device.model &&
    entry.version === input.device.version && entry.build === input.device.build,
  );
  const matchesDevice = target && target.vendor === device.vendor && target.model === device.model &&
    target.version === device.version && target.build === device.build;
  if (!target || !matchesDevice || !validHostname(input.device.hostname)) {
    issues.push({
      path: matchesDevice ? "device.hostname" : "device.version", section: "device", severity: "error",
      message: matchesDevice ? "Hostname không hợp lệ." : "Chưa xác minh model và phiên bản Comware đã chọn.",
    });
    return output;
  }
  const values = input.platform ?? {};
  const report = (section: "baseline" | "interfaces"): Report => (key, message, line) =>
    issues.push({ path: `platform.${key}`, severity: "error", section, message, ...(line === undefined ? {} : { line }) });
  const baselineError = report("baseline");
  const idle = values.idle || "5";
  if (!integerInRange(idle, 1, 30)) baselineError("idle", "Timeout của profile phải từ 1 đến 30 phút.");
  function serverList(key: "dns" | "sntp") {
    const raw = values[key] ?? "";
    const servers = raw.split(/[ ,]+/).filter(Boolean);
    const max = key === "dns" ? 6 : 2;
    if (servers.length > max || new Set(servers).size !== servers.length || servers.some((ip) => !isUnicastIpv4(ip))) {
      baselineError(key, `Nhập tối đa ${max} địa chỉ IPv4 unicast khác nhau.`);
      return [];
    }
    return servers;
  }
  const dns = serverList("dns");
  const sntp = serverList("sntp");
  const ready = !issues.length;
  if (ready) {
    const baseline = [
      `sysname ${input.device.hostname}`,
      "undo telnet server enable", restHttp ? "undo restful http enable" : "undo ip http enable",
      "line aux 0", ` idle-timeout ${idle} 0`, " quit",
      "line class vty", ` idle-timeout ${idle} 0`, " quit",
      "info-center enable", "stp global enable",
      ...dns.map((server) => `dns server ${server}`),
      ...(sntp.length ? ["clock protocol ntp", ...sntp.map((server) => `sntp unicast-server ${server}`), "sntp enable"] : []),
    ];
    output.blocks.push({ title: "Comware · Baseline quản trị", cli: cli(baseline), file: "01-baseline.cli" });
  }
  const emit: BaselineItem["status"] = ready ? "emit" : "missing";
  output.controls = [
    { id: "hostname", code: "CW-ADM-01", group: "Quản trị", label: "Hostname", value: input.device.hostname,
      status: emit, source: "Người dùng nhập", criterion: "Hostname khớp hồ sơ thiết bị.", evidence: "Kiểm tra prompt và display current-configuration.", url: references.fundamentals.url },
    { id: "idle", code: "CW-ADM-02", group: "Quản trị", label: "Timeout CLI AUX/VTY", value: `${idle} phút`,
      status: emit, source: "Profile hoặc người dùng nhập", criterion: "Phiên không hoạt động kết thúc sau thời hạn đã đặt.",
      evidence: "Kiểm tra dòng AUX/VTY và thử phiên mới. Cấu hình riêng trên VTY có thể ưu tiên hơn cấu hình của line class.", url: references.fundamentals.url },
    { id: "plaintext", code: "CW-ADM-03", group: "Quản trị", label: restHttp ? "REST API qua HTTP và Telnet server" : "HTTP và Telnet server", value: "Tắt",
      status: emit, source: "Profile nội bộ", criterion: "Quản trị qua console hoặc kênh mã hóa đã được phê duyệt.",
      evidence: restHttp
        ? "Đối chiếu display current-configuration và kiểm tra kết nối HTTP/Telnet qua mạng quản trị."
        : "Kiểm tra display ip http và thử xác thực qua SSH sau khi thiết lập theo quy trình.", url: references.fundamentals.url },
    { id: "logs", code: "CW-OPS-01", group: "Vận hành", label: "Information Center", value: "Bật",
      status: emit, source: "Profile nội bộ", criterion: "Thu nhật ký tại thiết bị theo chính sách đã duyệt.",
      evidence: "Kiểm tra display info-center và display logbuffer.", url: references.monitoring.url },
    { id: "stp", code: "CW-L2-01", group: "Layer 2", label: "Spanning tree", value: "Bật toàn cục",
      status: emit, source: "Profile nội bộ", criterion: "Kiểm tra mode, root và trạng thái STP trước khi nối mạng.",
      evidence: "Kiểm tra display stp brief.", url: references.switching.url },
    { id: "dns", code: "CW-OPS-02", group: "Vận hành", label: "DNS", value: dns.join(", ") || "Cần IPv4 resolver",
      status: ready && dns.length ? "emit" : "missing", source: "Người dùng nhập", criterion: "Dùng DNS server được phê duyệt.",
      evidence: "Kiểm tra display dns server và phân giải tên nội bộ.", url: references.ipServices.url },
    { id: "sntp", code: "CW-OPS-03", group: "Vận hành", label: "Đồng bộ thời gian", value: sntp.join(", ") || "Cần IPv4 máy chủ thời gian",
      status: ready && sntp.length ? "emit" : "missing", source: "Người dùng nhập", criterion: "Dùng SNTP client với máy chủ được phê duyệt.",
      evidence: "Kiểm tra display sntp sessions và display clock.", url: references.monitoring.url },
  ];

  const { lines, groups, switching: choices } = configureComwareNetwork(values, target, report("interfaces"));
  output.switching = choices;
  const waiting = issues.some(({ path }) => path === "platform.factoryReviewed");
  const networkDesigned = lines.length > 0 &&
    !issues.some(({ section, path }) => section === "interfaces" && path !== "platform.factoryReviewed");
  if (networkDesigned) {
    const network = { title: "Comware · VLAN, SVI và LACP", cli: cli(lines), file: "02-interfaces.cli" as const,
      ...(!ready && { detail: "Kiểm tra display stp và xác nhận STP toàn cục đã bật trước khi nối các đường Layer 2." }) };
    if (waiting) output.previewBlocks = [network];
    else output.blocks.push(network);
  }
  if (networkDesigned && !waiting) {
    if (is5510 && groups.size) {
      const interfaces = [...groups].map((id) => `Bridge-Aggregation${id}`).join(", ");
      output.checks.push(`Sau khi đối chiếu VLAN, PVID và LACP ở đầu kia, chạy undo shutdown trong từng interface ${interfaces}. Kiểm tra peer, trạng thái Selected và cờ Synchronization/Collecting/Distributing qua display link-aggregation verbose trước khi nghiệm thu.`);
    }
  }
  return output;
}

const fields: PlatformAdapter["fields"] = [
    { key: "idle", label: "Timeout console và VTY (phút)", hint: "Mặc định 5 phút. Phạm vi profile 1–30 phút." },
    { key: "dns", label: "DNS IPv4", hint: "Tối đa sáu địa chỉ trong bảng định tuyến công cộng, cách nhau bằng khoảng trắng." },
    { key: "sntp", label: "Máy chủ SNTP (IPv4)", hint: "Tối đa hai máy chủ. SNTP là client; xác nhận NTP service đang tắt." },
    { key: "vlans", label: "VLAN và SVI", section: "interfaces", multiline: true,
      hint: "Mỗi dòng: ID TÊN [IPv4/CIDR]. Ví dụ: 20 USERS 192.0.2.1/24. VLAN 1 đã có sẵn." },
    { key: "ports", label: "Cổng access hoặc trunk", section: "interfaces", multiline: true,
      hint: "Trunk nhập PVID rồi tới danh sách VLAN. Để tắt cổng, nhập tên cổng hoặc dải cổng rồi thêm shutdown." },
    { key: "lacp", label: "Nhóm LACP", section: "interfaces", multiline: true,
      hint: "Ví dụ: 1 GigabitEthernet1/0/1,GigabitEthernet1/0/2 trunk 20 20,30. Nhóm chạy dynamic và yêu cầu nhận LACPDU để chuyển tiếp." },
    { key: "factoryReviewed", label: "Xác nhận cổng Comware", section: "interfaces",
      hint: "Đối chiếu member ID 1, cổng mặc định và VLAN/PVID. Chưa có LAG động và chưa nối cáp dữ liệu.",
      options: [{ value: "yes", label: "Đã xác nhận switch mới độc lập và sẵn sàng để cấu hình qua console" }] },
];

export const comware: PlatformAdapter = {
  devices,
  fields,
  fieldsForDevice(device) {
    if (!is5510Device(device)) return fields;
    return fields.map((field) => {
      if (field.key === "lacp") {
        return { ...field, hint: "ID 1–1024, 2–8 cổng cùng loại. Ví dụ: 1 GigabitEthernet1/0/1,GigabitEthernet1/0/2 trunk 20 20,30. LAG tạo ở trạng thái shutdown để kiểm tra đầu kia trước khi kích hoạt." };
      }
      if (field.key === "factoryReviewed" && has5510CardModes(device)) {
        return { ...field, hint: `${field.hint} Nếu chọn cổng 41–48, xác nhận card đang chạy mode 0 hoặc 1.` };
      }
      return field;
    });
  },
  generate,
};
