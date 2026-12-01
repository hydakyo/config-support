import type { BaselineItem, Issue, ProjectInput } from "./model.ts";
import { fortiTimezone, profiles, timezoneOptions } from "./profiles.ts";
import { sources } from "./sources.ts";
import { integerInRange, isFqdn, isUnicastIpv4 } from "./validator.ts";

const identity = "Nhận diện và vòng đời";
const access = "Truy cập quản trị";
const services = "Thời gian và phân giải tên";
const logs = "Nhật ký và khôi phục";

export const fortiDnsTransports = [
  { value: "cleartext", label: "UDP/TCP 53 trên mạng nội bộ đã duyệt" },
  { value: "dot", label: "DNS over TLS (DoT) · TCP 853" },
  { value: "doh", label: "DNS over HTTPS (DoH) · TCP 443" },
] as const;

type Control = Omit<BaselineItem, "status" | "source">;
const siteControls: Control[] = [
  { id: "firmware", code: "SYS-02", group: identity, label: "Firmware và tình trạng hỗ trợ", value: "Build được duyệt cho đợt triển khai",
    criterion: "Model/build khớp hồ sơ thiết bị. Đã rà soát Fortinet PSIRT, known issues và quyết định sử dụng build trước khi bàn giao.",
    evidence: "Lưu get system status và biên bản rà soát phiên bản.", url: sources.release.url },
  { id: "admin", code: "ADM-05", group: access, label: "Tài khoản và phân quyền", value: "Tài khoản định danh và quyền tối thiểu",
    criterion: "Mỗi quản trị viên dùng tài khoản riêng. Tài khoản đặc quyền và tài khoản khẩn cấp có chủ sở hữu, lưu trong kho bí mật và được kiểm soát.",
    evidence: "Đối chiếu danh sách admin và quyền đã che dữ liệu nhạy cảm. Kiểm tra quy trình sử dụng tài khoản khẩn cấp.", url: sources.passwordGuide.url },
  { id: "mfa", code: "ADM-06", group: access, label: "MFA và truy cập khẩn cấp", value: "MFA cho quản trị tương tác",
    criterion: "Khuyến nghị MFA cho tài khoản quản trị tương tác nếu nền tảng xác thực hỗ trợ. Kiểm thử phương án khôi phục trước khi bật.",
    evidence: "Kiểm thử đăng nhập MFA và đường khôi phục bằng tài khoản thử theo kế hoạch." },
  { id: "trustedHosts", code: "ADM-07", group: access, label: "Admin trusted hosts", value: "Chỉ cho phép mạng quản trị được duyệt",
    criterion: "Giới hạn nguồn truy cập cho các tài khoản áp dụng theo thiết kế, kể cả IPv6 khi sử dụng. Kiểm tra nguồn không được phép.",
    evidence: "Kiểm tra đăng nhập từ nguồn được phép và nguồn bị chặn. Xác nhận console trước khi giới hạn nguồn." },
  { id: "access", code: "ADM-08", group: access, label: "Dịch vụ trên cổng quản trị", value: "HTTPS/SSH theo nhu cầu trên mạng quản trị",
    criterion: "Chỉ mở dịch vụ quản trị cần dùng trên interface đã được duyệt. Không quản trị bằng HTTP hoặc Telnet. Rà soát quyền truy cập từ mạng ngoài.",
    evidence: "Đối chiếu allowaccess trên các cổng và thử truy cập từ mạng quản trị và mạng ngoài." },
  { id: "certificate", code: "ADM-09", group: access, label: "Chứng thư HTTPS", value: "Chứng thư hợp lệ cho tên quản trị",
    criterion: "SAN khớp FQDN quản trị. Chuỗi CA được tin cậy và có đầu mối gia hạn.",
    evidence: "Kiểm tra hostname, chuỗi chứng thư và hạn sử dụng từ máy quản trị." },
  { id: "integrations", code: "ADM-10", group: access, label: "Dịch vụ tích hợp và quyền truy cập máy", value: "Chỉ giữ tích hợp được duyệt",
    criterion: "Rà soát FortiCloud SSO, quản trị tập trung, API admin, SNMP và SCP theo thiết kế. Nếu dùng SNMP, dùng SNMPv3 authPriv và giới hạn nguồn.",
    evidence: "Đối chiếu danh mục tích hợp, quyền và địa chỉ nguồn với cấu hình đã che bí mật." },
  { id: "backup", code: "OPS-01", group: logs, label: "Sao lưu và khôi phục", value: "Bản sao lưu trước và sau thay đổi",
    criterion: "Bản sao lưu được mã hóa và giới hạn truy cập. Có console, người chịu trách nhiệm và phương án phục hồi đã được kiểm tra.",
    evidence: "Ghi mã tham chiếu bản sao lưu và kết quả kiểm tra phương án phục hồi. Không đính kèm cấu hình chứa bí mật." },
  { id: "updates", code: "OPS-02", group: logs, label: "FortiGuard và bảo trì", value: "Cập nhật theo lịch và quyền sử dụng",
    criterion: "Xác nhận đăng ký, quyền sử dụng và các cơ sở dữ liệu bảo mật cần cập nhật. Ghi lịch bảo trì và đầu mối xử lý cảnh báo.",
    evidence: "Đối chiếu trạng thái license, thời điểm cập nhật và nhật ký cập nhật." },
];

type Pair = [string, string];
type Servers = [string] | Pair;

export const fortiSyslogDefaultPort = "6514";
export const fortiSyslogFilename = "03-syslog-tls.cli";
export const fortiSyslogPreflight = ["show full-configuration log syslogd setting", "show full-configuration log syslogd filter"];
export const fortiSyslogFormats = [
  { value: "default", label: "FortiGate mặc định" },
  { value: "cef", label: "CEF" },
  { value: "rfc5424", label: "RFC 5424" },
] as const;

export function prepareBaseline(input: ProjectInput, deviceReady: boolean, hostnameReady: boolean, logStorage: "disk" | "memory" = "disk") {
  const { baseline: overrides, device: { hostname, version } } = input;
  const profile = profiles.find(({ id }) => id === input.profile);
  const issues: Issue[] = [];
  const invalid = (field: string, message: string) => issues.push({ path: field, message, severity: "error", section: "baseline" });
  const from = (override?: string) => override ? "Người dùng nhập" : "Baseline khuyến nghị";
  const idle = overrides.idleMinutes || profile?.idleMinutes || "";
  const tls = overrides.tls || profile?.tls || "";
  const timezone = timezoneOptions.find(({ value }) => value === (overrides.timezone || profile?.timezone));
  if (!profile) invalid("profile", "Chọn một profile có trong danh mục.");
  if (!integerInRange(idle, 1, 480)) invalid("baseline.idleMinutes", "Admin idle timeout phải từ 1 đến 480 phút.");
  if (!["modern", "default"].includes(tls)) invalid("baseline.tls", "Chọn một tùy chọn TLS quản trị có hỗ trợ.");
  const timezoneCli = timezone && fortiTimezone(version, timezone.value);
  if (!timezone || (timezone.value !== "manual" && !timezoneCli)) invalid("baseline.timezone", "Múi giờ chưa được xác minh cho build này.");
  const coreReady = Boolean(profile && deviceReady && hostnameReady && !issues.length);
  if (coreReady && Number(idle) > Number(profile!.idleMinutes)) {
    issues.push({ path: "baseline.idleMinutes", message: `Timeout cao hơn mức khuyến nghị ${profile!.idleMinutes} phút. Đối chiếu nhu cầu vận hành.`, severity: "warning", section: "baseline" });
  }

  function validateServers(primary: "ntpPrimary" | "dnsPrimary", secondary: "ntpSecondary" | "dnsSecondary",
    check: (value: string) => boolean, hint: string, needsSecondary: boolean): Servers | undefined {
    const first = overrides[primary] || "";
    const second = overrides[secondary] || "";
    if (!first && !second) return;
    const primaryValid = check(first);
    const secondaryValid = (!second && !needsSecondary) || check(second);
    if (!primaryValid) invalid(`baseline.${primary}`, hint);
    if (!secondaryValid) invalid(`baseline.${secondary}`, hint);
    if (!primaryValid || !secondaryValid) return;
    if (second && first.toLowerCase() === second.toLowerCase()) {
      invalid(`baseline.${secondary}`, "Hai máy chủ phải khác nhau.");
      return;
    }
    return second ? [first, second] : [first];
  }

  const ntp = validateServers("ntpPrimary", "ntpSecondary", (value) => isUnicastIpv4(value) || isFqdn(value, 63),
    "Nhập IPv4 unicast hoặc FQDN tối đa 63 ký tự. NTP 2 là nguồn dự phòng tùy chọn.", false);
  const dns = validateServers("dnsPrimary", "dnsSecondary", isUnicastIpv4, "Nhập hai địa chỉ IPv4 unicast cho DNS.", true);
  const dnsRequested = Boolean(overrides.dnsPrimary || overrides.dnsSecondary || overrides.dnsTransport);
  const dnsTransport = fortiDnsTransports.find(({ value }) => value === overrides.dnsTransport);
  if (dnsRequested && !dnsTransport) {
    invalid("baseline.dnsTransport", "Chọn giao thức được hai resolver hỗ trợ.");
  }
  if (overrides.dnsTransport && !overrides.dnsPrimary && !overrides.dnsSecondary) {
    invalid("baseline.dnsPrimary", "Nhập hai địa chỉ resolver hoặc bỏ chọn giao thức DNS.");
  }
  const encryptedDns = dnsTransport && dnsTransport.value !== "cleartext";
  const dnsHostnames = encryptedDns ? (overrides.dnsServerHostnames ?? "").split(/ +/).filter(Boolean) : [];
  const namesValid = !encryptedDns || (dnsHostnames.length >= 1 && dnsHostnames.length <= 4 &&
    dnsHostnames.every((name) => isFqdn(name, 127)) &&
    new Set(dnsHostnames.map((name) => name.toLowerCase())).size === dnsHostnames.length);
  if (!namesValid) invalid("baseline.dnsServerHostnames", "Nhập 1–4 FQDN khác nhau từ chứng thư resolver, cách nhau bằng dấu cách, mỗi tên tối đa 127 ký tự.");
  const dnsReady = dns?.length === 2 && dnsTransport && namesValid
    ? { primary: dns[0], secondary: dns[1], transport: dnsTransport.value, hostnames: dnsHostnames }
    : undefined;
  const ntpUsesDns = ntp?.some((server) => !isUnicastIpv4(server));
  const ntpBlocked = ntpUsesDns && dnsRequested && !dnsReady;
  if (ntpBlocked) invalid("baseline.ntpPrimary", "NTP dùng FQDN. Sửa cấu hình DNS đang nhập hoặc xóa phần DNS sau khi đã xác nhận resolver hiện tại.");
  const ntpReady = ntpBlocked ? undefined : ntp;
  const fazServer = overrides.fortianalyzerServer ?? "";
  const fazSerial = overrides.fortianalyzerSerial ?? "";
  let fortianalyzer: { server: string; serial: string } | undefined;
  if (fazServer || fazSerial) {
    const serverIpv4 = isUnicastIpv4(fazServer);
    const serverValid = serverIpv4 || isFqdn(fazServer, 127);
    const serialValid = fazSerial.length <= 79 && /^(?:FAZ|FLG?)[A-Z0-9-]{5,}[A-Z0-9](?![\s\S])/.test(fazSerial);
    if (!serverValid) invalid("baseline.fortianalyzerServer", "Nhập IPv4 unicast hoặc FQDN của FortiAnalyzer nội bộ.");
    if (!serialValid) invalid("baseline.fortianalyzerSerial", "Nhập đúng một serial FortiAnalyzer đã đối chiếu (tiền tố FAZ, FL hoặc FLG).");
    if (serverValid && !serverIpv4 && dnsRequested && !dnsReady) {
      invalid("baseline.fortianalyzerServer", "FortiAnalyzer dùng FQDN. Hoàn thành cấu hình DNS đang nhập hoặc dùng IPv4 đã đối chiếu.");
    } else if (serverValid && serialValid) {
      fortianalyzer = { server: fazServer, serial: fazSerial };
    }
  }
  const syslogServer = overrides.syslogServer ?? "";
  const syslogPort = overrides.syslogPort || fortiSyslogDefaultPort;
  const syslogFormat = fortiSyslogFormats.find(({ value }) => value === (overrides.syslogFormat || "default"));
  const mainReady = coreReady && !issues.some(({ severity }) => severity === "error");
  const syslogTargetReady = Boolean(profile && deviceReady && hostnameReady);
  const syslogRequested = Boolean(overrides.syslogServer || overrides.syslogPort || overrides.syslogFormat || overrides.syslogReviewed);
  let syslogPreview: { server: string; port: string; format: string } | undefined;
  if (syslogRequested) {
    const ipv4 = isUnicastIpv4(syslogServer);
    const validServer = ipv4 || isFqdn(syslogServer, 127);
    const validPort = integerInRange(syslogPort, 1, 65535);
    if (!validServer) invalid("baseline.syslogServer", "Nhập IPv4 unicast hoặc FQDN của collector đã duyệt.");
    if (!validPort) invalid("baseline.syslogPort", "Nhập cổng TCP từ 1 đến 65535 hoặc để trống để dùng 6514.");
    if (!syslogFormat) invalid("baseline.syslogFormat", "Chọn định dạng log mà collector hỗ trợ.");
    const needsDns = validServer && !ipv4 && dnsRequested && !mainReady;
    if (needsDns) invalid("baseline.syslogServer", "Syslog dùng FQDN. Hoàn tất baseline chứa cấu hình DNS đã chọn hoặc dùng IPv4 của collector.");
    if (validServer && validPort && syslogFormat && !needsDns) {
      syslogPreview = { server: syslogServer, port: syslogPort, format: syslogFormat.value };
      if (overrides.syslogReviewed !== "yes") {
        invalid("baseline.syslogReviewed", "Xác nhận CA, listener TLS và bộ lọc log theo thiết kế trước khi xuất Syslog.");
      }
    }
  }
  const syslog = overrides.syslogReviewed === "yes" ? syslogPreview : undefined;
  const observedNtp = input.fortiEvidence?.ntp;
  if (ntpReady && observedNtp?.serverMode === "enable" && observedNtp.listen.length) {
    issues.push({ path: "baseline.ntpPrimary", message: "FortiGate đang cấp giờ cho cổng đã cấu hình. Sau khi đổi nguồn đồng bộ, kiểm tra lại các thiết bị nhận giờ.",
      severity: "warning", section: "baseline" });
  }
  const emit = mainReady ? "emit" : "missing";
  const item = (control: Control, status: BaselineItem["status"], source = "Baseline khuyến nghị"): BaselineItem => ({ ...control, status, source });
  const items: BaselineItem[] = [
    item({ id: "hostname", code: "SYS-01", group: identity, label: "Hostname", value: hostname || "Chưa nhập",
      criterion: "Tên duy nhất, khớp danh mục thiết bị và tên dùng trong giám sát.",
      evidence: "Đối chiếu get system status với danh mục thiết bị.", url: sources.global.url }, emit, "Người dùng nhập"),
    item({ id: "idleMinutes", code: "ADM-01", group: access, label: "Admin idle timeout", value: idle ? `${idle} phút` : "Chưa nhập",
      criterion: `Dùng thời gian chờ phù hợp quy trình vận hành. Mức khuyến nghị là ${profile?.idleMinutes ?? "5"} phút không hoạt động.`,
      evidence: "Đối chiếu admintimeout trong system global và kiểm tra phiên thử khi không thao tác.",
      note: "Thay đổi timeout có thể làm phiên GUI/CLI hết hạn sớm hơn.", url: sources.global.url }, emit, from(overrides.idleMinutes)),
    item({ id: "tls", code: "ADM-02", group: access, label: "TLS quản trị HTTPS", value: tls === "modern" ? "TLS 1.2 và 1.3" : "Đối chiếu cấu hình thiết bị",
      criterion: "Khuyến nghị TLS 1.2/1.3 cho HTTPS quản trị. Đối chiếu theo phương án truy cập đã chọn.",
      evidence: "Đối chiếu admin-https-ssl-versions và thử kết nối từ máy quản trị.",
      note: "Kiểm tra tương thích GUI và chuẩn bị console.", url: sources.global.url }, tls === "default" ? "manual" : emit, from(overrides.tls)),
    item({ id: "lockout", code: "ADM-03", group: access, label: "Giới hạn đăng nhập sai",
      value: profile ? `${profile.lockoutAttempts} lần / ${profile.lockoutSeconds} giây` : "Chưa chọn profile",
      criterion: `Khóa đăng nhập trong ${profile?.lockoutSeconds ?? 60} giây sau ${profile?.lockoutAttempts ?? 3} lần thử sai trong khoảng thời gian khóa.`,
      evidence: "Đối chiếu admin-lockout-threshold và admin-lockout-duration. Kiểm thử bằng tài khoản lab khi có console.",
      note: "Nhiều lần thử sai có thể làm gián đoạn phiên đăng nhập mới.", url: sources.global.url }, emit),
    item({ id: "password", code: "ADM-04", group: access, label: "Chính sách mật khẩu admin cục bộ",
      value: profile ? `Tối thiểu ${profile.passwordLength} ký tự, đủ 4 nhóm ký tự` : "Chưa chọn profile",
      criterion: `Mật khẩu admin cục bộ dài ít nhất ${profile?.passwordLength ?? 14} ký tự, có chữ hoa, chữ thường, số và ký tự đặc biệt.`,
      evidence: "Đối chiếu system password-policy. Thử đăng nhập lại bằng tài khoản lab.",
      note: "Kiểm tra console và thử đường đăng nhập local với tài khoản đáp ứng policy trước khi áp dụng. Tài khoản chưa đáp ứng phải đổi mật khẩu ở lần đăng nhập tiếp theo.", url: sources.passwordGuide.url }, emit),
    item({ id: "ssh", code: "ADM-11", group: access, label: "Phiên bản SSH", value: "Tắt SSHv1",
      criterion: "Khi SSH được phép theo thiết kế, chỉ sử dụng SSHv2. Review thuật toán và xác thực trên máy quản trị.",
      evidence: "Đối chiếu admin-ssh-v1 và thử SSHv2 từ nguồn được phép.",
      note: "SSH client cũ chỉ có SSHv1 sẽ không kết nối được.", url: sources.global.url }, emit),
    item({ id: "timezone", code: "NET-01", group: services, label: "Múi giờ", value: timezone?.label ?? "Chưa xác minh",
      criterion: "Thiết lập múi giờ theo quy ước vận hành và kiểm tra timestamp của log.",
      evidence: "Đối chiếu System > Settings hoặc execute time. Kiểm tra timestamp của sự kiện tại thiết bị và collector.",
      note: timezoneCli ? `Trong config system global, dùng set timezone ? để đối chiếu ${timezoneCli} trên thiết bị đích.` : undefined,
      url: sources.timezone.url }, timezoneCli ? emit : timezone?.value === "manual" ? "manual" : "missing", from(overrides.timezone)),
    item({ id: "ntp", code: "NET-02", group: services, label: "NTP", value: ntp ? ntp.join(" / ") : "Nhập nguồn NTP theo thiết kế",
      criterion: "Đồng bộ với nguồn NTP theo thiết kế. Khuyến nghị có nguồn dự phòng khi sẵn có. Kiểm tra riêng cấu hình cấp giờ cho thiết bị khác và NTP xác thực.",
      evidence: "Đối chiếu show system ntp trước và sau. Lệnh cập nhật các ID đã nhập. Kiểm tra mục NTP còn lại, tham số từng nguồn và trạng thái đồng bộ bằng diagnose sys ntp status.",
      note: ntpUsesDns
        ? "Kiểm tra UDP/123 và khả năng phân giải tên NTP. Nếu bỏ qua cấu hình DNS, FortiGate dùng resolver hiện tại."
        : "Kiểm tra UDP/123. Đồng bộ có thể thay đổi thời gian hệ thống.", url: sources.ntp.url }, ntpReady && mainReady ? "emit" : "missing", ntp ? "Người dùng nhập" : "Thông tin triển khai"),
    item({ id: "dns", code: "NET-03", group: services, label: "DNS", value: dnsReady && dnsTransport
      ? `${dnsReady.primary} / ${dnsReady.secondary} · ${dnsTransport.label}` : "Cần hai resolver và giao thức được duyệt",
      criterion: "Dùng hai resolver được duyệt. UDP/TCP 53 chỉ dùng trên mạng nội bộ đã được chấp thuận. DoT/DoH theo thiết kế và chuỗi tin cậy.",
      evidence: "Thử phân giải tên nội bộ và tên dùng cho dịch vụ FortiGate. Đối chiếu đường đi và giao thức.",
      note: "Thay resolver có thể ảnh hưởng NTP theo FQDN, FortiGuard và các tích hợp.", url: sources.dns.url }, dnsReady && mainReady ? "emit" : "missing", dnsReady ? "Người dùng nhập" : "Thông tin triển khai"),
    item({ id: "audit", code: "LOG-01", group: logs, label: "Nhật ký lệnh CLI", value: "Bật CLI audit log",
      criterion: "Ghi sự kiện thực thi lệnh CLI. Giới hạn truy cập nhật ký vì log có thể chứa nội dung lệnh.",
      evidence: "Chạy một lệnh đọc vô hại trong lab. Xác nhận sự kiện System Events 0100044548 có người dùng và timestamp.",
      note: "Dùng quy trình nhập bí mật đã duyệt. Không đưa bí mật vào câu lệnh được ghi log hoặc bằng chứng chia sẻ.", url: sources.audit.url }, emit),
    item({ id: "disk", code: "LOG-02", group: logs, label: "Nhật ký cục bộ", value: profile ? `Đĩa · Information · tuổi log tối đa ${profile.localLogDays} ngày` : "Chưa chọn profile",
      criterion: `Thu sự kiện hệ thống từ mức Information và đặt tuổi log tối đa ${profile?.localLogDays ?? 30} ngày. Giám sát dung lượng đĩa và xác nhận chính sách lưu tại collector.`,
      evidence: "Kiểm tra diagnose sys logdisk usage và xác nhận sự kiện xuất hiện trong System Events.",
      note: "Xác nhận SSD hoạt động. Khi đĩa đầy, log cũ có thể bị ghi đè trước tuổi tối đa.", url: sources.log.url,
      ...(logStorage === "memory" ? {
        value: "RAM · Information", criterion: "Ghi sự kiện hệ thống vào bộ nhớ và dùng collector cho lưu trữ lâu dài.",
        evidence: "Đối chiếu log memory setting/filter và xác nhận sự kiện tại collector.",
        note: "Log trong RAM có thể mất khi khởi động lại hoặc khi bộ đệm đầy.",
      } : {}),
    }, emit),
    item({ id: "logging", code: "LOG-03", group: logs, label: "Chuyển log đến FortiAnalyzer", value: fortianalyzer?.server ?? "Cần địa chỉ và serial collector",
      criterion: "Kết nối collector nội bộ qua OFTP/TLS, xác minh chứng thư theo serial của FortiAnalyzer. Duyệt thời gian lưu và các loại log được phép gửi.",
      evidence: "Đối chiếu show log fortianalyzer setting. Authorize thiết bị trong đúng ADOM, kiểm tra execute log fortianalyzer test-connectivity, rồi xác nhận log hệ thống và audit xuất hiện tại collector.",
      note: fortianalyzer ? "Xác nhận TCP/514, serial và chứng thư của collector theo dữ liệu quản trị trước khi áp dụng." : undefined,
      url: sources.fortianalyzer.url }, fortianalyzer && mainReady ? "emit" : "missing", fortianalyzer ? "Người dùng nhập" : "Thông tin triển khai"),
    item({ id: "syslog", code: "LOG-04", group: logs, label: "Chuyển log qua Syslog TLS",
      value: syslog ? `${syslog.server} · TCP/${syslog.port} · ${syslogFormat?.label}` : "Tùy chọn theo collector",
      criterion: "Dùng đích Syslog được duyệt, tối thiểu TLS 1.2. Chuẩn bị CA tin cậy và kiểm tra bộ lọc của syslogd trước khi gửi log.",
      evidence: "Đối chiếu show full-configuration log syslogd setting và filter. Tại collector, xác nhận phiên TLS, định dạng và sự kiện quản trị từ đúng thiết bị.",
      url: sources.syslogTls.url }, syslog && syslogTargetReady ? "emit" : "missing", syslog ? "Người dùng nhập" : "Thông tin triển khai"),
    ...siteControls.map((control) => item(control, ["trustedHosts", "certificate"].includes(control.id) ? "missing" : "manual", "Thông tin triển khai")),
  ];
  const groupOrder = [identity, access, services, logs];
  items.sort((a, b) => groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  return {
    profile, issues, items,
    syslog: syslogTargetReady ? syslog : undefined, syslogPreview: syslogTargetReady ? syslogPreview : undefined,
    values: mainReady && profile ? {
      hostname, idleMinutes: Number(idle), enforceModernTls: tls === "modern", timezone: timezoneCli,
      lockoutAttempts: profile.lockoutAttempts, lockoutSeconds: profile.lockoutSeconds,
      passwordLength: profile.passwordLength, localLogDays: profile.localLogDays,
      ntp: ntpReady, dns: dnsReady, fortianalyzer,
    } : undefined,
  };
}
