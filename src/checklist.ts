import type { BaselineItem, DeviceCatalogEntry, Issue, ObservedSessionHelper } from "./model.ts";
import { fortiSyslogFilename } from "./baseline.ts";
import { factoryFilename } from "./factory.ts";
import { cleanupFilename, preflightFilename } from "./preflight.ts";
import { sources } from "./sources.ts";
import type { ValidInterface } from "./validator.ts";

interface ChecklistInput {
  device: DeviceCatalogEntry;
  hostname: string;
  profile: string;
  baselineItems: BaselineItem[];
  issues: Issue[];
  hasBaseline: boolean;
  encryptedDns?: boolean;
  adminCertChecklist?: readonly string[];
  interfaces: ValidInterface[];
  skippedPorts: string[];
  networkRequested: boolean;
  hasCleanup: boolean;
  hasFactoryCleanup: boolean;
  cleanupHelpers?: { ids: string[]; observed: ObservedSessionHelper[] };
  deleteFortiLink: boolean;
  checkedTarget?: { host?: string; serial: string };
}

export const dnsTlsBaselineDetail = "Trước khi nạp khối DNS mã hóa, kiểm tra giờ hệ thống, chuỗi CA và kết nối TCP tới cả hai resolver.";

export function dnsTlsReviewSteps(ha: boolean): string[] {
  return [
    "- [ ] Lưu cấu hình DNS hiện tại bằng `show full-configuration system dns`. Đối chiếu tuyến, TCP/853 với DoT hoặc TCP/443 với DoH, và tên Subject/SAN trên chứng thư của từng resolver. Kiểm tra thêm resolver IPv6 hoặc alternate nếu đã cấu hình.",
    "- [ ] Kiểm tra giờ hệ thống và chuỗi CA của resolver trước khi nạp DNS mã hóa. Nếu dùng khối NTP theo IPv4 để thiết lập giờ, nạp khối đó riêng và chờ đồng bộ trước khi nạp DNS.",
    ...(ha ? ["- [ ] Đối chiếu thời gian và chuỗi tin cậy trên cả hai node. Kiểm tra lại phân giải khi chuyển Primary trong lab."] : []),
    "- [ ] Sau khi nạp, thử phân giải một tên đã duyệt. Dùng `diagnose test application dnsproxy 3` để đối chiếu IP, port, `encrypt=dot` hoặc `encrypt=doh` và số phản hồi. Kiểm tra từng resolver theo quy trình lab. Nếu chưa phân giải được, khôi phục địa chỉ, giao thức và tên chứng thư theo cấu hình DNS đã lưu trước khi tiếp tục với các dịch vụ dùng FQDN.",
    "- [Fortinet · Kiểm tra DNS qua TLS hoặc HTTPS](https://community.fortinet.com/fortigate-3/technical-tip-changing-the-dns-protocol-used-by-fortigate-to-initiate-dns-requests-117612)",
  ];
}

export function syslogReviewSteps(device: DeviceCatalogEntry, ha: boolean): string[] {
  return [
    "- [ ] Sao lưu đích log và đối chiếu bộ lọc bằng `show full-configuration log syslogd setting` và `show full-configuration log syslogd filter`. Chỉ kết nối collector đã duyệt với các loại log được phép gửi.",
    "- [ ] Cài CA ký chứng thư server theo quy trình quản trị. Kiểm tra thời gian hệ thống, đích, TCP port, TLS và khả năng đọc octet-counted framing của collector. Nếu collector yêu cầu chứng thư client, chuẩn bị chứng thư theo quy trình riêng.",
    ...(device.hypervisor || device.cloudProvider ? ["- [ ] Kiểm tra license FortiGate-VM cho phép mức mã hóa High trước khi áp dụng."] : []),
    ...(ha ? ["- [ ] Đối chiếu CA trên từng node và tuyến tới collector theo cấu hình ha-direct hiện tại. Kiểm tra nguồn log và độ liên tục khi chuyển Primary."] : []),
    `- [ ] Nạp từng dòng trong \`${fortiSyslogFilename}\` qua console sau khi mạng, DNS nếu dùng FQDN, và thời gian đã sẵn sàng. Trước \`end\`, đối chiếu đích, port, \`mode reliable\`, \`enc-algorithm high\` và \`ssl-min-proto-version TLSv1-2\`. Nếu CLI báo lỗi, dùng \`abort\` rồi đối chiếu lại.`,
    "- [ ] Tạo một sự kiện quản trị trong lab rồi xác nhận phiên TLS và log tại collector. Đối chiếu FQDN và địa chỉ phân giải với thiết kế. Khôi phục đích log đã sao lưu nếu kiểm tra không đạt.",
  ];
}

export function checklist(input: ChecklistInput): string {
  const { device, hostname, profile, baselineItems, issues, hasBaseline, interfaces, skippedPorts, networkRequested } = input;
  const cloud = device.cloudProvider;
  const oci = cloud === "OCI";
  const ociStatic = oci && interfaces.some(({ address }) => Boolean(address));
  const isArm = device.model.startsWith("FG-ARM64-");
  const cloudChecks = {
    AWS: "Đối chiếu EC2 ENI, subnet, IP, Security Group và route table của VPC. Kiểm tra Source/Destination Check theo vai trò chuyển tiếp của ENI.",
    Azure: "Đối chiếu NIC, VNet, subnet, private IP, NSG và effective routes/UDR. Kiểm tra IP forwarding theo vai trò của NIC và instance type được Fortinet hỗ trợ.",
    GCP: "Đối chiếu vNIC, VPC, subnet, địa chỉ, firewall rules và routes. Kiểm tra IP forwarding và kiểu subnet chuẩn hoặc MULTI_IP_SUBNET của template.",
    OCI: "Đối chiếu VNIC, subnet, private IP, NSG/security lists, bảng định tuyến VCN và Source/Destination Check theo vai trò dataplane.",
  };
  const lines = [
    "# Checklist review cấu hình FortiGate",
    "",
    "> Bản xuất chỉ để review. Cú pháp đã đối chiếu tài liệu Fortinet. Chưa xác nhận chạy trên thiết bị.",
    "",
    `- Thiết bị: ${device.product} (${device.hypervisor === "Nutanix AHV" ? "FG-VM64-KVM" : device.model})${device.hardwareRevision ? ` · ${device.hardwareRevision}` : ""}, FortiOS ${device.version} build ${device.build}.`,
    `- Hostname: ${hostname}. Profile: ${profile}.`,
    cloud
      ? `- Điểm xuất phát: FortiGate-VM ${cloud} ${isArm ? "ARM64" : "x86-64"} BYOL mới, standalone, NAT/route, single VDOM \`root\`. Đã hoàn thành bootstrap theo hướng dẫn cloud.`
      : "- Điểm xuất phát: FortiGate mới với cấu hình xuất xưởng, standalone, NAT/route, single VDOM `root`. Sau thiết lập truy cập ban đầu, chưa nạp cấu hình triển khai.",
    "",
    "## Trước khi áp dụng",
    "",
    `- [ ] Dùng \`${preflightFilename}\` để đối chiếu model, build, VDOM, standalone và NAT/route bằng \`get system status\`.`,
    ...(input.checkedTarget ? [`- [ ] Đối chiếu \`Serial-Number\` trực tiếp trên console với \`${input.checkedTarget.serial}\`${input.checkedTarget.host ? ` (prompt khi đọc \`${input.checkedTarget.host}\`)` : ''} trước khi nạp tệp dọn hoặc cấu hình mạng.`] : []),
    ...(device.hardwareRevision ? [`- [ ] Dùng \`get hardware status\` để xác nhận ${device.hardwareRevision} và đối chiếu tên CLI với mặt máy.`] : []),
    ...(cloud ? [
      `- [ ] Xác nhận image ${isArm ? "ARM64" : "x86-64"}, license BYOL và đường truy cập dự phòng trên ${cloud}.`,
      ...(isArm ? ["- [ ] Đối chiếu kiến trúc và giới hạn vNIC của instance type với hướng dẫn Fortinet. Xác nhận cả hai vNIC đã được gắn theo thiết kế."] : []),
      "- [ ] Kiểm tra port1 và port2 trong `get system interface physical`. Đối chiếu MAC từ `diagnose netlink interface list` với NIC trên cloud và xác nhận port2 đã tồn tại.",
      `- [ ] ${cloudChecks[cloud]}`,
      ...(oci ? ["- [ ] Gắn VNIC thứ hai và khởi động lại VM theo hướng dẫn Fortinet. Đối chiếu IP/netmask trên port2 với private IP/subnet của VNIC thứ hai. Kiểm tra subnet không chồng lấn với port1 hoặc interface khác."] : []),
      ...(ociStatic ? ["- [ ] Dùng `show system interface port2` để xác nhận port2 mới chưa có IP hoặc đang dùng static. Nếu port2 đang dùng DHCP/PPPoE hoặc có phụ thuộc định tuyến, review riêng trước khi đổi mode."] : []),
      "- [ ] Ghi nhận DHCP/static, allowaccess và đường định tuyến hiện tại từ preflight. Duy trì đường quản trị và kiểm tra nơi lưu log dài hạn vì baseline dùng RAM.",
    ] : []),
    ...(device.hypervisor ? [
      `- [ ] Dùng console ${device.hypervisor} để đối chiếu tên cổng từ get system interface physical và MAC từ diagnose netlink interface list với mạng ảo. Giữ kết nối quản trị qua port1 và xác nhận license VM trước khi áp dụng.`,
      "- [ ] Dùng show system interface port1 để đối chiếu IP/DHCP và allowaccess. Chỉ giữ dịch vụ quản trị đã duyệt theo thiết kế.",
      "- [ ] Đối chiếu IPv4/CIDR mới với subnet quản trị port1 và các interface hiện có. Chỉ áp dụng khi các subnet không chồng lấn.",
      "- [ ] Profile VM ghi log RAM. Kiểm tra lưu trữ log dài hạn theo thiết kế và giới hạn interface của license trước khi thêm VLAN. Port1 và cấu hình hypervisor được xử lý qua quy trình riêng.",
      ...(isArm ? ["- [ ] Xác nhận image FortiGate ARM64, máy chủ KVM ARM64 và MAC của các vNIC đã gắn. Đối chiếu driver NIC và hỗ trợ VLAN theo triển khai KVM."] : []),
      ...(device.hypervisor === "Nutanix AHV" ? ["- [ ] Dùng image FortiGate x86-64 KVM trên AHV. Trong Prism, đối chiếu MAC, mạng ảo và thứ tự NIC của port1 và port2. Profile dùng NIC thứ hai cho IPv4 hoặc alias, dành port1 cho quản trị."] : []),
      ...(device.hypervisor === "Hyper-V" ? [
        `- [ ] Đối chiếu ma trận Fortinet cho Hyper-V. Phiên bản host tham chiếu của FortiOS ${device.version} là ${device.version.startsWith("7.2.") || device.version.startsWith("7.4.") ? "Hyper-V Server 2019" : "Windows Server 2022 với Hyper-V"}.`,
      ] : []),
    ] : []),
    "- [ ] Lưu kết quả kiểm kê tại nơi được duyệt. Che dữ liệu cấu hình nhạy cảm trước khi chia sẻ.",
    "- [ ] Sao lưu cấu hình, chuẩn bị console và phương án khôi phục. Review diff với cấu hình hiện tại.",
    ...(device.version === "8.0.0" ? [
      "- [ ] Xác nhận thiết bị đã đăng ký FortiCare hoặc vẫn trong thời gian thiết lập cho phép ghi CLI. Nếu đã hết thời gian thiết lập, FortiOS có thể chỉ nhận một phần lệnh.",
    ] : []),
    ...(/^FG-70[01]G$/.test(device.model) ? [
      "- [ ] Đối chiếu SMC và FortiOS với CSB-260817-1 trước khi duyệt triển khai. Fortinet xác định 7.6.8 có bản sửa FortiOS, và các thiết bị dùng SMC bị ảnh hưởng cần xử lý thêm theo hướng dẫn hãng.",
    ] : []),
  ];
  if (baselineItems.some((item) => item.id === "tls" && item.status === "emit")) {
    lines.push("- [ ] Kiểm tra trình duyệt hoặc công cụ quản trị hỗ trợ TLS 1.2/1.3. Duy trì đường console nếu truy cập GUI gặp sự cố.");
  }
  if (baselineItems.some((item) => item.id === "idleMinutes" && item.status === "emit")) {
    lines.push("- [ ] Kiểm tra thời gian idle phù hợp ca triển khai. Phiên quản trị GUI/CLI có thể hết hạn khi không thao tác.");
  }
  for (const item of baselineItems.filter(({ id, status, note }) => id !== "tls" && id !== "idleMinutes" && status === "emit" && note)) {
    lines.push(`- [ ] ${item.code} · ${item.note}`);
  }
  if (interfaces.length && !device.hypervisor && !cloud) {
    lines.push(
      `- [ ] Dùng \`${preflightFilename}\` để kiểm tra các cổng được dùng trong thiết kế. Nếu cổng đang thuộc switch hoặc FortiLink mặc định, xác nhận đường console và xử lý đúng member cần giải phóng trước khi nạp Interfaces.`,
    );
    if (interfaces.some((entry) => entry.kind === "aggregate")) {
      lines.push(
        "- [ ] Với mỗi LACP member, kiểm tra tốc độ/duplex, IP/DHCP/PPPoE, VLAN con, DHCP server/relay, switch, aggregate/redundant, FortiLink, policy và HA. Đối chiếu cấu hình peer, bảo đảm ít nhất một đầu active.",
        ...(device.fortios?.lacpOffloadGroups ? ["- [ ] Dùng `get hardware npu np6lite port-list` để đối chiếu nhóm cổng. Nếu LACP chạy qua hai NP6Lite, kiểm tra failover và băng thông theo nhóm đang chuyển tiếp."] : []),
        `- [ ] Review lỗi đã biết liên quan aggregate khi member mất link trong [Known issues FortiOS ${device.version}](https://docs.fortinet.com/document/fortigate/${device.version}/fortios-release-notes/236526).`,
      );
    }
    if (interfaces.some((entry) => entry.kind === "vlan")) {
      lines.push("- [ ] Đối chiếu VLAN ID, parent và tag được phép trên trunk phía switch.");
    }
  }
  if (interfaces.some((entry) => entry.kind === "vlan") && device.hypervisor) {
    lines.push("- [ ] Đối chiếu tên VLAN mới với danh sách interface hiện có và kiểm tra cấu hình trunk trên mạng ảo. Xác nhận tag tới được VM và port2/port3 đúng vai trò.");
    if (device.hypervisor === "Hyper-V") {
      lines.push("- [ ] Dùng vNIC synthetic ở chế độ trunk. VLAN tag phải nằm trong danh sách cho phép và khác native VLAN của vNIC.");
    }
  }

  if (interfaces.length && !device.hypervisor && !cloud) {
    lines.push("", "## Khi cổng cần dùng đang bị ràng buộc bởi cấu hình xuất xưởng", "",
      "- [ ] Chỉ xử lý tham chiếu cản trở thiết kế. Nếu thấy policy, address hoặc DHCP trong kết quả tra cứu, đối chiếu tên/ID và vai trò trước khi thay đổi.",
      "- [ ] Xử lý phụ thuộc đã xác nhận trước khi tháo membership. Kiểm tra lại truy cập console, membership và tham chiếu trước khi tiếp tục.",
    );
  }

  lines.push("", "## Thứ tự áp dụng sau review", "");
  if (input.hasFactoryCleanup) {
    lines.push(`- [ ] Qua console, xác nhận CLI cho phép ghi cấu hình và kiểm tra đúng đối tượng, phụ thuộc. Áp dụng từng khối trong \`${factoryFilename}\`. Dừng nếu có lỗi hoặc cổng chưa được giải phóng.`,
      "- [ ] Nếu xóa switch, xử lý các tham chiếu tới switch. Kiểm tra cả tùy chọn tạo address object theo subnet. Xác nhận member dự kiến đã sẵn sàng.");
  }
  if (input.cleanupHelpers?.ids.length) {
    lines.push("- [ ] Trước khi nạp khối session helper, chạy lại `show full-configuration system session-helper` trên đúng thiết bị và đối chiếu từng ID, tên, protocol và port.");
    for (const id of input.cleanupHelpers.ids) {
      const helper = input.cleanupHelpers.observed.find((row) => row.id === id);
      lines.push(helper ? `  - ID \`${id}\` · \`${helper.name}\` · protocol \`${helper.protocol}\` · port \`${helper.port}\`.`
        : `  - ID \`${id}\` · đối chiếu tên, protocol và port qua console.`);
    }
    if (input.cleanupHelpers.observed.some(({ id, name }) => input.cleanupHelpers?.ids.includes(id) && name === "sip")) {
      lines.push("- [ ] Xóa SIP session helper chỉ gỡ mục đã chọn. Kiểm tra SIP ALG theo chế độ VoIP và profile áp dụng trong firewall policy.");
    }
  }
  if (input.hasCleanup) {
    lines.push(`- [ ] Qua console, đối chiếu danh sách member đầy đủ với \`show system interface fortilink\`. Xác nhận FortiLink chưa phục vụ FortiSwitch hay đường quản trị rồi áp dụng \`${cleanupFilename}\` trước Interfaces.`,
      ...(input.deleteFortiLink ? [
        "- [ ] Nếu dọn hết FortiLink, xóa đúng ID DHCP server phụ thuộc qua tệp cleanup trước. Nếu NTP server chỉ dùng FortiLink và đã chọn tắt, tệp FortiLink bỏ cấu hình NTP server trước khi xóa interface. Nếu NTP còn phục vụ interface khác, xử lý riêng tham chiếu tới FortiLink trước.",
      ] : []),
      "- [ ] Kiểm tra lại FortiLink và tham chiếu của từng cổng. Dừng nếu cổng chưa được giải phóng hoặc lệnh báo lỗi.");
  }
  if (hasBaseline) lines.push("- [ ] Áp dụng các khối quản trị, mật khẩu và nhật ký cục bộ trong `01-baseline.cli`. Kiểm tra kết quả sau mỗi khối.");
  if (interfaces.length) lines.push(cloud
    ? ociStatic
      ? "- [ ] Áp dụng IPv4 tĩnh và alias nếu có trong `02-interfaces.cli`. Kiểm tra kết nối VNIC thứ hai qua port2 trước khi đưa vào chuyển tiếp."
      : "- [ ] Áp dụng alias trong `02-interfaces.cli` sau khi xác nhận đúng port2 trên cloud và trong FortiOS."
    : "- [ ] Áp dụng `02-interfaces.cli` khi các cổng đã sẵn sàng. Trong tệp, cổng vật lý và aggregate đi trước VLAN.");
  if (input.encryptedDns) {
    lines.push(...dnsTlsReviewSteps(false));
    if (baselineItems.some(({ id, status }) => id === "ntp" && status === "emit")) {
      lines.push("- [ ] Sau khi DNS phân giải được, cấu hình NTP nếu còn chờ và đối chiếu đồng bộ thời gian.");
    }
  } else if (baselineItems.some(({ id, status }) => (id === "ntp" || id === "dns") && status === "emit")) {
    lines.push("- [ ] Sau khi xác nhận đường mạng dịch vụ, áp dụng khối DNS nếu có, kiểm tra phân giải, rồi áp dụng khối NTP nếu có.");
  }
  if (baselineItems.some(({ id, status }) => id === "logging" && status === "emit")) {
    lines.push(
      "- [ ] Đối chiếu phiên bản FortiAnalyzer trong [ma trận tương thích](https://docs.fortinet.com/compatibility-tool/fortianalyzer/fortigate). Lưu cấu hình đích log và bộ lọc hiện tại trên FortiGate để khôi phục nếu cần. Xác nhận địa chỉ, serial theo chứng thư OFTP, đường tới TCP/514, thời gian hệ thống và các loại log được phép gửi.",
      "- [ ] Áp dụng khối FortiAnalyzer sau khi dịch vụ mạng hoạt động. Authorize FortiGate trong đúng ADOM qua FortiAnalyzer. Chạy `execute log fortianalyzer test-connectivity` và đối chiếu sự kiện quản trị tại collector.",
    );
  }
  if (baselineItems.some(({ id, status }) => id === "syslog" && status === "emit")) lines.push(...syslogReviewSteps(device, false));
  if (!hasBaseline && !interfaces.length && !input.hasFactoryCleanup && !input.adminCertChecklist?.length) lines.push("- Chưa có tệp CLI sẵn sàng.");
  lines.push(...input.adminCertChecklist ?? []);

  lines.push("", "## Mục bỏ qua hoặc cần xử lý riêng", "");
  const handling = { emit: "Có CLI", missing: "Cần thông tin", manual: "Kiểm tra thủ công" };
  for (const item of baselineItems.filter((item) => item.status !== "emit")) {
    lines.push(`- ${item.code} · ${item.label} (${handling[item.status]}). ${item.criterion}`);
  }
  if (!hasBaseline) lines.push("- Baseline chưa xuất. Sửa lỗi ở bước Baseline và tạo lại tệp.");
  if (skippedPorts.length) {
    const names = skippedPorts.map((port) => `\`${port}\``).join(", ");
    lines.push(cloud && !oci ? `- Cổng ảo đã chọn chưa có alias: ${names}.` : `- Cổng vật lý đã chọn nhưng không có alias hoặc IP để cấu hình: ${names}.`);
  }
  if (!interfaces.length) {
    const networkError = issues.some(({ section, severity }) => section === "interfaces" && severity === "error");
    if (networkError) lines.push("- Interfaces chưa xuất. Sửa các lỗi trong bước Interfaces và tạo lại tệp.");
    else if (networkRequested) lines.push("- Interfaces chưa xuất vì chưa có thay đổi mạng cần cấu hình.");
    else lines.push("- Interfaces được bỏ qua theo lựa chọn.");
  }
  lines.push("- HA, multi-VDOM, nâng cấp, policy/NAT, routing, SD-WAN và VPN nằm ngoài phạm vi MVP.");
  if (cloud) lines.push(oci
    ? "- Cấu hình DHCP, allowaccess, VLAN/LACP và nền tảng OCI cần quy trình riêng."
    : "- Thay đổi IP, DHCP, allowaccess, VLAN/LACP và cấu hình nền tảng cloud cần quy trình riêng.");

  if (issues.length) {
    lines.push("", "## Kết quả kiểm tra đầu vào", "");
    for (const issue of issues) {
      lines.push(`- ${issue.severity === "error" ? "Lỗi" : "Cảnh báo"} · ${issue.message}`);
    }
  }

  lines.push("", "## Sau khi áp dụng", "");
  if (hasBaseline) lines.push("- [ ] Kiểm tra CLI có lỗi khi nhập. Đối chiếu hostname, timeout và TLS trong `show full-configuration system global`. Xác nhận GUI và SSH theo cấu hình quản trị hiện có.");
  if (interfaces.length) lines.push(cloud
    ? ociStatic
      ? "- [ ] Đối chiếu IPv4/netmask, mode static và alias trong `show system interface port2` với VNIC đã gắn. Kiểm tra connected route, default route và truy cập quản trị trên port1."
      : "- [ ] Kiểm tra alias trong `show system interface port2`. Đối chiếu IP, mode, allowaccess và bảng định tuyến với bản ghi trước khi áp dụng."
    : "- [ ] Đối chiếu IP, alias, parent, tag và link state trong `show system interface` và trang Interfaces.");
  if (interfaces.some((entry) => entry.kind === "aggregate")) lines.push("- [ ] Kiểm tra trạng thái từng member trong `diagnose netlink aggregate name <tên-aggregate>`. Kiểm thử mất link có kiểm soát trong lab.");
  lines.push("- [ ] Kiểm tra đồng hồ, log và luồng quản trị. Dừng và dùng phương án khôi phục đã chuẩn bị nếu kết quả khác thiết kế.");
  lines.push("", "## Đối chiếu baseline khuyến nghị", "",
    "Ghi giá trị áp dụng và kết quả kiểm tra. Khi chọn giá trị khác khuyến nghị, ghi lý do theo thiết kế triển khai.", "");
  for (const item of baselineItems) {
    lines.push(`- [ ] **${item.code} · ${item.label}** (${handling[item.status]}). ${item.criterion} ${item.evidence}`);
  }
  lines.push("", "## Nguồn Fortinet", "", ...[
    sources.global, sources.password, sources.passwordGuide, sources.audit, sources.disk, sources.diskFilter,
    sources.eventFilter, sources.log, sources.fortianalyzer, sources.ntp, sources.time, sources.timezone, sources.dns, sources.dnsTls, ...device.sources,
    ...(device.fortios?.logStorage === "memory" ? [sources.memory, sources.memoryFilter] : []),
    ...(!cloud ? [sources.dependencies, sources.subcommands, sources.sip, sources.hardwareSwitch, sources.dhcp] : []),
  ]
    .filter((source) => ![sources.disk, sources.diskFilter].some((disk) => disk.url === source.url) || device.fortios?.logStorage === "disk")
    .map((source) => source === sources.factoryChanges
      ? `- [${source.label}](${source.url})`
      : `- [${source.label.replace("7.6.7", device.version)}](${source.url.replace("/7.6.7/", `/${device.version}/`)})`), "");
  return lines.join("\n");
}
