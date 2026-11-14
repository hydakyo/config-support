import type { BaselineItem, Issue, ProjectInput } from "./model.ts";
import { profiles, timezoneOptions } from "./profiles.ts";
import { sources } from "./sources.ts";
import { integerInRange, isFqdn, isUnicastIpv4 } from "./validator.ts";

const identity = "Nhận diện và vòng đời";
const access = "Truy cập quản trị";
const services = "Thời gian và phân giải tên";
const logs = "Nhật ký và khôi phục";

type Control = Omit<BaselineItem, "status" | "source">;
const siteControls: Control[] = [
  { id: "firmware", code: "SYS-02", group: identity, label: "Firmware và tình trạng hỗ trợ", value: "Build được duyệt cho đợt triển khai",
    criterion: "Model/build khớp hồ sơ thiết bị. Đã rà soát Fortinet PSIRT, known issues và quyết định sử dụng build trước khi bàn giao.",
    evidence: "Lưu get system status và biên bản rà soát phiên bản.", url: sources.release.url },
  { id: "admin", code: "ADM-05", group: access, label: "Tài khoản và phân quyền", value: "Tài khoản định danh và quyền tối thiểu",
    criterion: "Mỗi quản trị viên dùng tài khoản riêng. Tài khoản đặc quyền và tài khoản khẩn cấp có chủ sở hữu, lưu trong kho bí mật và được kiểm soát.",
    evidence: "Đối chiếu danh sách admin và quyền đã che dữ liệu nhạy cảm. Kiểm tra quy trình sử dụng tài khoản khẩn cấp.", url: sources.passwordGuide.url },
  { id: "mfa", code: "ADM-06", group: access, label: "MFA và truy cập khẩn cấp", value: "MFA cho quản trị tương tác",
    criterion: "Tài khoản quản trị tương tác dùng MFA. Phương án khôi phục đã kiểm thử. Ngoại lệ có phê duyệt và thời hạn.",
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
  { id: "logging", code: "LOG-03", group: logs, label: "Syslog / FortiAnalyzer", value: "Đích log và thời gian lưu theo thiết kế",
    criterion: "Đích nhận được duyệt nhận sự kiện đăng nhập, thay đổi cấu hình và sự kiện hệ thống. Dùng kênh bảo vệ phù hợp và ghi rõ thời gian lưu.",
    evidence: "Kiểm tra sự kiện mẫu tại collector và lưu bằng chứng đã che dữ liệu nhạy cảm.", url: sources.log.url },
  { id: "backup", code: "OPS-01", group: logs, label: "Sao lưu và khôi phục", value: "Bản sao lưu trước và sau thay đổi",
    criterion: "Bản sao lưu được mã hóa và giới hạn truy cập. Có console, người chịu trách nhiệm và phương án phục hồi đã được kiểm tra.",
    evidence: "Ghi mã tham chiếu bản sao lưu và kết quả kiểm tra phương án phục hồi. Không đính kèm cấu hình chứa bí mật." },
  { id: "updates", code: "OPS-02", group: logs, label: "FortiGuard và bảo trì", value: "Cập nhật theo lịch và quyền sử dụng",
    criterion: "Xác nhận đăng ký, quyền sử dụng và các cơ sở dữ liệu bảo mật cần cập nhật. Ghi lịch bảo trì và đầu mối xử lý cảnh báo.",
    evidence: "Đối chiếu trạng thái license, thời điểm cập nhật và nhật ký cập nhật." },
];

type Pair = [string, string];
export function prepareBaseline(input: ProjectInput, deviceReady: boolean, hostnameReady: boolean, logStorage: "disk" | "memory" = "disk") {
  const { baseline: overrides, device: { hostname } } = input;
  const profile = profiles.find(({ id }) => id === input.profile);
  const issues: Issue[] = [];
  const invalid = (field: string, message: string) => issues.push({ path: field, message, severity: "error", section: "baseline" });
  const from = (override?: string) => override ? "Người dùng nhập" : "Profile mặc định";
  const idle = overrides.idleMinutes || profile?.idleMinutes || "";
  const tls = overrides.tls || profile?.tls || "";
  const timezone = timezoneOptions.find(({ value }) => value === (overrides.timezone || profile?.timezone));
  if (!profile) invalid("profile", "Chọn một profile có trong danh mục.");
  if (!integerInRange(idle, 1, 480)) invalid("baseline.idleMinutes", "Admin idle timeout phải từ 1 đến 480 phút.");
  if (!["modern", "default"].includes(tls)) invalid("baseline.tls", "Chọn một tùy chọn TLS quản trị có hỗ trợ.");
  if (!timezone) invalid("baseline.timezone", "Múi giờ chưa được xác minh cho build này.");
  const coreReady = Boolean(profile && deviceReady && hostnameReady && !issues.length);
  if (coreReady && Number(idle) > Number(profile!.idleMinutes)) {
    issues.push({ path: "baseline.idleMinutes", message: "Timeout vượt ngưỡng của chuẩn nội bộ. Ghi nhận phê duyệt ngoại lệ trước khi áp dụng.", severity: "warning", section: "baseline" });
  }

  function validatePair(primary: "ntpPrimary" | "dnsPrimary", secondary: "ntpSecondary" | "dnsSecondary", check: (value: string) => boolean, hint: string): Pair | undefined {
    const first = overrides[primary] || "";
    const second = overrides[secondary] || "";
    if (!first && !second) return;
    if (!check(first)) invalid(`baseline.${primary}`, hint);
    if (!check(second)) invalid(`baseline.${secondary}`, hint);
    if (!check(first) || !check(second)) return;
    if (first.toLowerCase() === second.toLowerCase()) {
      invalid(`baseline.${secondary}`, "Hai máy chủ phải khác nhau.");
      return;
    }
    return [first, second];
  }

  const ntp = validatePair("ntpPrimary", "ntpSecondary", (value) => isUnicastIpv4(value) || isFqdn(value, 63), "Nhập hai máy chủ NTP khác nhau. Dùng IPv4 unicast hoặc FQDN tối đa 63 ký tự.");
  const dns = validatePair("dnsPrimary", "dnsSecondary", isUnicastIpv4, "Nhập hai địa chỉ IPv4 unicast cho DNS.");
  const dnsRequested = Boolean(overrides.dnsPrimary || overrides.dnsSecondary || overrides.dnsTransport);
  if (dnsRequested && overrides.dnsTransport !== "cleartext") {
    invalid("baseline.dnsTransport", "Chọn DNS nội bộ UDP/TCP 53 để xuất. Cấu hình DoT/DoH được kiểm tra thủ công theo thiết kế.");
  }
  if (overrides.dnsTransport && !overrides.dnsPrimary && !overrides.dnsSecondary) {
    invalid("baseline.dnsPrimary", "Nhập hai địa chỉ resolver hoặc bỏ chọn giao thức DNS.");
  }
  const dnsReady = dns && overrides.dnsTransport === "cleartext" ? dns : undefined;
  const ntpUsesDns = ntp?.some((server) => !isUnicastIpv4(server));
  const ntpBlocked = ntpUsesDns && dnsRequested && !dnsReady;
  if (ntpBlocked) invalid("baseline.ntpPrimary", "NTP dùng FQDN. Sửa cấu hình DNS đang nhập hoặc xóa phần DNS sau khi đã xác nhận resolver hiện tại.");
  const ntpReady = ntpBlocked ? undefined : ntp;
  const emit = coreReady ? "emit" : "missing";
  const item = (control: Control, status: BaselineItem["status"], source = "Profile mặc định"): BaselineItem => ({ ...control, status, source });
  const items: BaselineItem[] = [
    item({ id: "hostname", code: "SYS-01", group: identity, label: "Hostname", value: hostname || "Chưa nhập",
      criterion: "Tên duy nhất, khớp danh mục thiết bị và tên dùng trong giám sát.",
      evidence: "Đối chiếu get system status với danh mục thiết bị.", url: sources.global.url }, emit, "Người dùng nhập"),
    item({ id: "idleMinutes", code: "ADM-01", group: access, label: "Admin idle timeout", value: idle ? `${idle} phút` : "Chưa nhập",
      criterion: `Phiên quản trị hết hạn sau tối đa ${profile?.idleMinutes ?? "5"} phút không hoạt động. Giá trị cao hơn cần ngoại lệ.`,
      evidence: "Đối chiếu admintimeout trong system global và kiểm tra phiên thử khi không thao tác.",
      note: "Thay đổi timeout có thể làm phiên GUI/CLI hết hạn sớm hơn.", url: sources.global.url }, emit, from(overrides.idleMinutes)),
    item({ id: "tls", code: "ADM-02", group: access, label: "TLS quản trị HTTPS", value: tls === "modern" ? "TLS 1.2 và 1.3" : "Đối chiếu cấu hình thiết bị",
      criterion: "HTTPS quản trị chỉ chấp nhận TLS 1.2/1.3.",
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
      evidence: "Đối chiếu System > Settings và thời gian của một sự kiện tại thiết bị và collector.", url: sources.time.url }, "manual", from(overrides.timezone)),
    item({ id: "ntp", code: "NET-02", group: services, label: "NTP", value: ntp ? ntp.join(" / ") : "Cần hai máy chủ được duyệt",
      criterion: "Đồng bộ với hai nguồn NTP được duyệt và chạy ở chế độ client. Nếu thiết kế yêu cầu cung cấp NTP cho máy khác hoặc dùng NTP xác thực, xử lý riêng.",
      evidence: "Đối chiếu diagnose sys ntp status. Kiểm tra máy chủ đang đồng bộ và chênh lệch giờ.",
      note: ntpUsesDns
        ? "Kiểm tra UDP/123 và resolver được duyệt. Nếu không xuất DNS, FortiGate dùng resolver hiện tại. Xác nhận thiết bị chỉ cần làm NTP client."
        : "Kiểm tra UDP/123 và xác nhận thiết bị chỉ cần làm NTP client. Đồng bộ có thể thay đổi thời gian hệ thống.", url: sources.ntp.url }, ntpReady && coreReady ? "emit" : "missing", ntp ? "Người dùng nhập" : "Thông tin triển khai"),
    item({ id: "dns", code: "NET-03", group: services, label: "DNS", value: dnsReady ? dnsReady.join(" / ") + " · UDP/TCP 53" : "Cần hai resolver và giao thức được duyệt",
      criterion: "Dùng hai resolver được duyệt. UDP/TCP 53 chỉ dùng trên mạng nội bộ đã được chấp thuận. DoT/DoH theo thiết kế và chuỗi tin cậy.",
      evidence: "Thử phân giải tên nội bộ và tên dùng cho dịch vụ FortiGate. Đối chiếu đường đi và giao thức.",
      note: "Thay resolver có thể ảnh hưởng NTP theo FQDN, FortiGuard và các tích hợp.", url: sources.dns.url }, dnsReady && coreReady ? "emit" : "missing", dnsReady ? "Người dùng nhập" : "Thông tin triển khai"),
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
    ...siteControls.map((control) => item(control, ["trustedHosts", "certificate", "logging"].includes(control.id) ? "missing" : "manual", "Thông tin triển khai")),
  ];
  const groupOrder = [identity, access, services, logs];
  items.sort((a, b) => groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  return {
    profile, issues, items,
    values: coreReady && profile ? {
      hostname, idleMinutes: Number(idle), enforceModernTls: tls === "modern",
      lockoutAttempts: profile.lockoutAttempts, lockoutSeconds: profile.lockoutSeconds,
      passwordLength: profile.passwordLength, localLogDays: profile.localLogDays,
      ntp: ntpReady, dns: dnsReady,
    } : undefined,
  };
}
