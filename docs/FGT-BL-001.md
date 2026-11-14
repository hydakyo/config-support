# FGT-BL-001 · Chuẩn baseline FortiGate nội bộ

**Phiên bản 0.1 · Dự thảo để duyệt**

Chuẩn quy định cấu hình nền và bằng chứng bàn giao cho FortiGate 201G chạy FortiOS 7.6.7 build 3704. Áp dụng cho thiết bị mới, standalone, NAT/route và single VDOM `root`. Các giá trị 5 phút, 3 lần / 60 giây, 14 ký tự và 30 ngày là đề xuất nội bộ của bản này. Việc chọn build trong wizard chỉ xác định cú pháp tương thích. Kỹ sư vẫn cần rà soát PSIRT, known issues và quyết định dùng build trước triển khai.

## 1. Kiểm soát và tiêu chí nghiệm thu

| Mã | Kiểm soát | Tiêu chí đạt | Bằng chứng | Cách thực hiện |
|---|---|---|---|---|
| SYS-01 | Hostname | Tên duy nhất, khớp danh mục thiết bị và tên giám sát. | Kết quả `get system status` và mã tài sản. | CLI |
| SYS-02 | Firmware và vòng đời | Model/build đúng hồ sơ. Đã rà soát PSIRT, known issues và có quyết định sử dụng build. | Thông tin phiên bản và tham chiếu phê duyệt. | Thủ công |
| ADM-01 | Admin idle timeout | Tối đa 5 phút. Giá trị cao hơn cần ngoại lệ. | `admintimeout` và kết quả kiểm tra phiên thử. | CLI |
| ADM-02 | TLS quản trị HTTPS | Chỉ cho TLS 1.2 và 1.3. | `admin-https-ssl-versions` và thử kết nối từ máy quản trị. | CLI |
| ADM-03 | Khóa đăng nhập | Khóa 60 giây sau 3 lần sai trong khoảng thời gian khóa. | Cấu hình ngưỡng, thời gian và kết quả thử với tài khoản lab khi có console. | CLI |
| ADM-04 | Mật khẩu admin cục bộ | Bật policy phạm vi admin. Tối thiểu 14 ký tự, có chữ hoa, chữ thường, số và ký tự đặc biệt. | `system password-policy` và đăng nhập lại bằng tài khoản lab. | CLI |
| ADM-05 | Tài khoản và phân quyền | Quản trị viên dùng tài khoản định danh với quyền tối thiểu. Tài khoản khẩn cấp có chủ sở hữu và quy trình kiểm soát. | Danh sách tài khoản/quyền đã che bí mật và kết quả kiểm tra đường khôi phục. | Thủ công |
| ADM-06 | MFA | Bật MFA cho quản trị tương tác. Có phương án khôi phục đã kiểm thử. | Kết quả thử đăng nhập MFA và sử dụng phương án khôi phục trong lab. | Thủ công |
| ADM-07 | Trusted hosts | Giới hạn nguồn cho tài khoản áp dụng, bao gồm IPv6 nếu sử dụng. | Kết quả thử từ mạng được phép và từ nguồn bị chặn. | Theo thiết kế |
| ADM-08 | Dịch vụ quản trị | Chỉ mở dịch vụ cần dùng trên mạng quản trị được duyệt. Không dùng HTTP hoặc Telnet để quản trị. | `allowaccess` và thử truy cập từ các vùng mạng liên quan. | Theo thiết kế |
| ADM-09 | Chứng thư HTTPS | SAN khớp FQDN quản trị, chuỗi CA được tin cậy và có đầu mối gia hạn. | Kết quả kiểm tra từ máy quản trị. | Theo thiết kế |
| ADM-10 | Tích hợp quản trị | Rà soát FortiCloud SSO, quản trị tập trung, API admin, SNMP và SCP. Chỉ giữ tích hợp được duyệt. Nếu dùng SNMP, áp dụng SNMPv3 authPriv và giới hạn nguồn. | Hồ sơ tích hợp và cấu hình đã che bí mật. | Theo thiết kế |
| ADM-11 | SSH | Tắt SSHv1. Khi có SSH quản trị, rà soát thuật toán, cơ chế xác thực và truy cập từ nguồn được phép. | `admin-ssh-v1` và kết quả thử SSHv2. | CLI và kiểm tra |
| NET-01 | Múi giờ | Đúng quy ước vận hành, timestamp log khớp tại thiết bị và collector. | System > Settings và sự kiện mẫu. | Thủ công |
| NET-02 | NTP | Hai nguồn NTP được duyệt và đồng bộ ổn định. FortiGate chạy NTP client. Khi thiết bị cần cấp NTP cho máy khác hoặc dùng NTP có xác thực, thực hiện theo thiết kế riêng. | `diagnose sys ntp status`, `server-mode` và kết quả kiểm tra sai lệch giờ. | CLI khi đủ dữ liệu |
| NET-03 | DNS | Hai resolver được duyệt. UDP/TCP 53 dùng trong mạng nội bộ được chấp thuận. DoT/DoH theo thiết kế và chuỗi tin cậy. | Kết quả phân giải tên nội bộ và tên dùng cho dịch vụ FortiGate. | CLI cho IPv4 UDP/TCP 53 khi đủ dữ liệu |
| LOG-01 | Audit CLI | Bật audit. Giới hạn truy cập log và che dữ liệu nhạy cảm khi trích xuất. | System Events có sự kiện `0100044548` sau một lệnh đọc trong lab. | CLI |
| LOG-02 | Nhật ký cục bộ | SSD hoạt động. Thu sự kiện hệ thống từ mức Information. Tuổi log tối đa 30 ngày. | `diagnose sys logdisk usage`, cấu hình log và sự kiện mẫu. | CLI |
| LOG-03 | Chuyển tiếp log | Collector được duyệt nhận sự kiện đăng nhập, thay đổi cấu hình và sự kiện hệ thống. Ghi rõ giao thức và thời gian lưu. | Bằng chứng sự kiện mẫu tại collector đã che dữ liệu nhạy cảm. | Theo thiết kế |
| OPS-01 | Sao lưu và khôi phục | Có bản sao lưu mã hóa trước và sau thay đổi, console và quy trình khôi phục đã kiểm tra. | Mã tham chiếu bản sao lưu, người phụ trách và kết quả kiểm tra khôi phục. | Thủ công |
| OPS-02 | FortiGuard và bảo trì | Xác nhận đăng ký, quyền sử dụng, cập nhật cơ sở dữ liệu bảo mật và lịch bảo trì. | Trạng thái license, thời điểm cập nhật và đầu mối xử lý. | Thủ công |

## 2. Trình tự áp dụng và bàn giao

1. Đối chiếu đúng SKU, firmware, build và chế độ hoạt động. Lưu backup mã hóa vào nơi lưu được duyệt và chuẩn bị console.
2. Review từng khối trong `01-baseline.cli`. Xác nhận tài khoản local đáp ứng chính sách mới hoặc có phương án đổi mật khẩu. Kiểm tra tương thích GUI/SSH, xác nhận SSD và kiểm tra đường tới DNS/NTP nếu dùng.
3. Áp dụng từng khối sau khi review và kiểm tra kết quả. Nếu mạng dịch vụ chưa hoạt động, hoãn khối DNS/NTP tới khi đã xác nhận reachability. Xử lý riêng cấu hình `02-interfaces.cli` và kiểm tra membership, tên interface, tham chiếu trước khi áp dụng.
4. Hoàn thành các kiểm soát theo thiết kế và ghi kết quả từng mã trong `review-checklist.md`. Nếu nhật ký cục bộ đầy, FortiGate có thể ghi đè trước 30 ngày. Xác nhận thời gian lưu thực tế tại collector theo yêu cầu vận hành.
5. Với mục cần ngoại lệ, ghi mã kiểm soát, lý do, phạm vi, biện pháp bù trừ, người phê duyệt và thời điểm xem lại. Mục còn thiếu bằng chứng được giữ ở trạng thái chờ xác nhận.

Chuẩn và CLI đã đối chiếu tài liệu cho phạm vi MVP. Cần xác nhận hiệu lực trên thiết bị lab trước khi dùng làm chuẩn chính thức. Profile chạy trong app nằm tại [src/profiles.ts](../src/profiles.ts). Các mã kiểm soát, tiêu chí và bằng chứng xuất từ wizard nằm tại [src/baseline.ts](../src/baseline.ts). Khi duyệt thay đổi chuẩn, cập nhật cùng phiên bản trong cả tài liệu và profile.

## 3. Rà soát cấu hình mặc định trước khi dùng lại cổng

Với baseline chỉ có hostname, dùng `00-preflight-readonly.txt` để xác nhận model và build. Khi có cấu hình mạng, tệp thêm lệnh kiểm tra đúng các cổng được dùng. Chỉ xử lý cấu hình xuất xưởng cản trở thiết kế. Với mỗi đối tượng cần xử lý, ghi tên hoặc ID, lý do, tham chiếu và cách khôi phục. Kiểm tra lại trước khi cấu hình cổng.

| Đối tượng | Bước kiểm tra |
|---|---|
| Firewall policy và address | Xác định rule cần giữ hoặc bỏ theo thiết kế. Giải quyết rule và các tham chiếu trước khi bỏ address. |
| DHCP | Đối chiếu từng ID với interface và phạm vi cấp phát. Xác nhận máy quản trị không phụ thuộc DHCP dự kiến bỏ. |
| Switch và FortiLink | Xác nhận tên, membership, VLAN con và thiết bị FortiSwitch phụ thuộc. Xác nhận đường console và giữ các thành viên còn dùng. |
| Session helper | Chỉ rà soát khi thiết kế ứng dụng yêu cầu. Đối chiếu tên, protocol và port. Với SIP, kiểm tra cả cơ chế SIP ALG và VoIP profile. |

Tại **Interfaces → Dọn cấu hình xuất xưởng**, chọn đối tượng đã xác nhận để xuất `00-factory-cleanup.cli`. Tệp xử lý policy, DHCP server và address được chọn trước LAN switch. Có thể tháo đúng cổng cần dùng hoặc xóa toàn bộ switch theo thiết kế. Nếu chọn `port1`/`port2` làm LACP, xác nhận xử lý DHCP client xuất xưởng của build 3704. Qua console, kiểm tra lại phụ thuộc và trạng thái cổng trước khi nạp `02-interfaces.cli`. [Hardware switch](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/100999/hardware-switch) · [Thay đổi mặc định 7.6.7](https://docs.fortinet.com/document/fortigate/7.6.7/fortios-release-notes/230510)

## 4. Nguồn Fortinet

- Thiết bị và phiên bản. [Supported models](https://docs.fortinet.com/document/fortigate/7.6.7/fortios-release-notes/760203/introduction-and-supported-models) · [Known issues](https://docs.fortinet.com/document/fortigate/7.6.7/fortios-release-notes/236526) · [PSIRT](https://www.fortiguard.com/psirt) · [Data Sheet](https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/fortigate-200g-series.pdf)
- Quản trị. [System global](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/339914554/config-system-global) · [Lockout](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/631730/setting-the-administrator-password-retries-and-lockout-time) · [Password policy](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/364729/password-policy) · [Password policy CLI](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/127236326/config-system-password-policy)
- Dịch vụ hệ thống. [NTP](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/105110478/config-system-ntp) · [DNS](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/190194324/config-system-dns)
- Kiểm kê mặc định. [Phụ thuộc cấu hình](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/163148/finding-object-dependencies) · [Lệnh CLI](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/627485/subcommands) · [SIP ALG và session helper](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/147933/sip-alg-and-sip-session-helper)
- Nhật ký và khôi phục. [CLI audit log](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/334417/logs-for-the-execution-of-cli-commands) · [Disk setting](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/188501544/config-log-disk-setting) · [Disk filter](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/190583676/config-log-disk-filter) · [Event filter](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/320373792/config-log-eventfilter) · [Configuration backups](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/702257/configuration-backups)
