# FGT-BL-001 · Baseline khuyến nghị cho FortiGate

**Phiên bản 0.4 · Khuyến nghị cho thiết bị mới**

Tài liệu hướng dẫn cấu hình nền và kiểm tra sau khi áp dụng trên FortiGate mới, standalone, NAT/route và single VDOM `root`. Thiết bị tham chiếu là FortiGate 201G chạy FortiOS 7.6.7 build 3704. Các giá trị 5 phút, 3 lần / 60 giây, 14 ký tự và 30 ngày là đề xuất nội bộ. Đối chiếu theo thiết kế và yêu cầu vận hành của từng thiết bị. Khi chọn build, kiểm tra khả năng tương thích, PSIRT và known issues của Fortinet.

## 1. Giá trị khuyến nghị và cách kiểm tra

| Mã | Hạng mục | Khuyến nghị | Cách kiểm tra | Cách thực hiện |
|---|---|---|---|---|
| SYS-01 | Hostname | Tên duy nhất, khớp danh mục thiết bị và tên giám sát. | Kết quả `get system status` và mã tài sản. | CLI |
| SYS-02 | Firmware và vòng đời | Model/build đúng hồ sơ. Đã rà soát PSIRT, known issues và có quyết định sử dụng build. | Thông tin phiên bản và tham chiếu phê duyệt. | Thủ công |
| ADM-01 | Admin idle timeout | Khuyến nghị 5 phút không hoạt động. Chọn giá trị phù hợp quy trình vận hành. | `admintimeout` và kết quả kiểm tra phiên thử. | CLI |
| ADM-02 | TLS quản trị HTTPS | Chỉ cho TLS 1.2 và 1.3. | `admin-https-ssl-versions` và thử kết nối từ máy quản trị. | CLI |
| ADM-03 | Khóa đăng nhập | Khóa 60 giây sau 3 lần sai trong khoảng thời gian khóa. | Cấu hình ngưỡng, thời gian và kết quả thử với tài khoản lab khi có console. | CLI |
| ADM-04 | Mật khẩu admin cục bộ | Bật policy phạm vi admin. Tối thiểu 14 ký tự, có chữ hoa, chữ thường, số và ký tự đặc biệt. | `system password-policy` và đăng nhập lại bằng tài khoản lab. | CLI |
| ADM-05 | Tài khoản và phân quyền | Quản trị viên dùng tài khoản định danh với quyền tối thiểu. Tài khoản khẩn cấp có chủ sở hữu và quy trình kiểm soát. | Danh sách tài khoản/quyền đã che bí mật và kết quả kiểm tra đường khôi phục. | Thủ công |
| ADM-06 | MFA | Dùng MFA cho quản trị tương tác nếu nền tảng xác thực hỗ trợ. Kiểm thử phương án khôi phục trước khi bật. | Kết quả thử đăng nhập MFA và sử dụng phương án khôi phục trong lab. | Thủ công |
| ADM-07 | Trusted hosts | Giới hạn nguồn cho tài khoản áp dụng, bao gồm IPv6 nếu sử dụng. | Kết quả thử từ mạng được phép và từ nguồn bị chặn. | Theo thiết kế |
| ADM-08 | Dịch vụ quản trị | Chỉ mở dịch vụ cần dùng trên mạng quản trị được duyệt. Không dùng HTTP hoặc Telnet để quản trị. | `allowaccess` và thử truy cập từ các vùng mạng liên quan. | Theo thiết kế |
| ADM-09 | Chứng thư HTTPS | Gán chứng thư cục bộ đã cài. SAN khớp tên DNS hoặc IPv4 dùng để quản trị, chứng thư còn hạn, chuỗi CA được tin cậy và có đầu mối gia hạn. | Đối chiếu `admin-server-cert` và kết quả kiểm tra từ máy quản trị. | Tệp `09-admin-https-cert.cli` sau khi đối chiếu chứng thư |
| ADM-10 | Tích hợp quản trị | Rà soát FortiCloud SSO, quản trị tập trung, API admin, SNMP và SCP. Chỉ giữ tích hợp được duyệt. Nếu dùng SNMP, áp dụng SNMPv3 authPriv và giới hạn nguồn. | Hồ sơ tích hợp và cấu hình đã che bí mật. | Theo thiết kế |
| ADM-11 | SSH | Tắt SSHv1. Khi có SSH quản trị, rà soát thuật toán, cơ chế xác thực và truy cập từ nguồn được phép. | `admin-ssh-v1` và kết quả thử SSHv2. | CLI và kiểm tra |
| NET-01 | Múi giờ | Chọn UTC hoặc giờ Việt Nam theo quy ước vận hành. Mặc định giữ múi giờ trên thiết bị. | Đối chiếu `set timezone ?` trong `config system global`. Sau khi áp dụng, kiểm tra System > Settings hoặc `execute time` và timestamp tại collector. | CLI khi đã chọn |
| NET-02 | NTP | Dùng nguồn đồng bộ theo thiết kế. Thêm nguồn dự phòng khi sẵn có. Khối baseline cập nhật ID tương ứng với các nguồn đã nhập và giữ cấu hình cấp giờ hiện có. | Đối chiếu `show system ntp` trước và sau, gồm các ID cũ và tham số của từng nguồn. Xác nhận nguồn đang đồng bộ và sai lệch giờ bằng `diagnose sys ntp status`. | CLI khi có nguồn NTP |
| NET-03 | DNS | Hai resolver được duyệt. UDP/TCP 53 dùng trong mạng nội bộ được chấp thuận. Với DoT/DoH, đối chiếu tên trong Subject/SAN, chuỗi CA, đồng hồ và TCP port trước khi nạp. | Kết quả phân giải tên nội bộ, tên dùng cho dịch vụ FortiGate và giao thức trong `diagnose test application dnsproxy 3`. | CLI cho hai resolver IPv4 qua UDP/TCP 53, DoT hoặc DoH |
| LOG-01 | Audit CLI | Bật audit. Giới hạn truy cập log và che dữ liệu nhạy cảm khi trích xuất. | System Events có sự kiện `0100044548` sau một lệnh đọc trong lab. | CLI |
| LOG-02 | Nhật ký cục bộ | SSD hoạt động. Thu sự kiện hệ thống từ mức Information. Tuổi log tối đa 30 ngày. | `diagnose sys logdisk usage`, cấu hình log và sự kiện mẫu. | CLI |
| LOG-03 | Chuyển tiếp log | FortiAnalyzer nội bộ dùng OFTP/TLS với xác minh chứng thư theo serial. Đối chiếu các loại log và thời gian lưu theo thiết kế. | Đối chiếu địa chỉ, serial, đường TCP/514 và phiên bản tương thích. Authorize thiết bị vào đúng ADOM. Chạy `execute log fortianalyzer test-connectivity` và kiểm tra sự kiện mẫu. | CLI cho FortiAnalyzer nội bộ khi đủ địa chỉ và serial |
| LOG-04 | Syslog qua TLS | Dùng collector được duyệt, TCP với octet-counted framing và TLS tối thiểu 1.2. Đối chiếu CA, port, định dạng và bộ lọc log của đích chính. | Kiểm tra phiên TLS và bản ghi tại collector từ đúng thiết bị. Với cụm FGCP, kiểm tra trên cả hai node và sau chuyển Primary. | Tệp `03-syslog-tls.cli` khi có địa chỉ và xác nhận collector |
| OPS-01 | Sao lưu và khôi phục | Có bản sao lưu mã hóa trước và sau thay đổi, console và quy trình khôi phục đã kiểm tra. | Mã tham chiếu bản sao lưu, người phụ trách và kết quả kiểm tra khôi phục. | Thủ công |
| OPS-02 | FortiGuard và bảo trì | Xác nhận đăng ký, quyền sử dụng, cập nhật cơ sở dữ liệu bảo mật và lịch bảo trì. | Trạng thái license, thời điểm cập nhật và đầu mối xử lý. | Thủ công |

## 2. Trình tự áp dụng và bàn giao

1. Đối chiếu đúng SKU, firmware, build và chế độ hoạt động. Lưu backup mã hóa vào nơi lưu được duyệt và chuẩn bị console.
2. Review từng khối trong `01-baseline.cli`. Xác nhận tài khoản local đáp ứng chính sách mới hoặc có phương án đổi mật khẩu. Kiểm tra tương thích GUI/SSH, xác nhận SSD và kiểm tra đường tới DNS/NTP nếu dùng.
3. Áp dụng từng khối sau khi review và kiểm tra kết quả. Nếu mạng dịch vụ chưa hoạt động, hoãn khối DNS/NTP tới khi đã xác nhận reachability. Xử lý riêng cấu hình `02-interfaces.cli` và kiểm tra membership, tên interface, tham chiếu trước khi áp dụng. Nạp `03-syslog-tls.cli` sau khi xác nhận đường tới collector, thời gian và CA. Nạp `09-admin-https-cert.cli` riêng qua console sau khi đường quản trị hoạt động. Ghi lại giá trị trước khi đổi, mở lại GUI và thử từng địa chỉ quản trị. Nếu kiểm tra không đạt, khôi phục giá trị `admin-server-cert` đã ghi qua console.
4. Ghi giá trị áp dụng và kết quả kiểm tra trong `review-checklist.md`. Nếu nhật ký cục bộ đầy, FortiGate có thể ghi đè trước 30 ngày. Xác nhận thời gian lưu thực tế tại collector theo yêu cầu vận hành.
5. Khi dùng giá trị khác khuyến nghị, ghi lý do theo thiết kế triển khai.

Cú pháp được đối chiếu với tài liệu hãng. Kiểm tra các giá trị đã chọn trên thiết bị lab trước khi dùng cho triển khai. Profile chạy trong app nằm tại [src/profiles.ts](../src/profiles.ts). Nội dung khuyến nghị và cách kiểm tra nằm tại [src/baseline.ts](../src/baseline.ts).

## 3. Rà soát cấu hình mặc định trước khi dùng lại cổng

Với baseline chỉ có hostname, dùng `00-preflight-readonly.txt` để xác nhận model và build. Khi có cấu hình mạng, tệp thêm lệnh kiểm tra đúng các cổng được dùng. Chỉ xử lý cấu hình xuất xưởng cản trở thiết kế. Với mỗi đối tượng cần xử lý, ghi tên hoặc ID, lý do, tham chiếu và cách khôi phục. Kiểm tra lại trước khi cấu hình cổng.

| Đối tượng | Bước kiểm tra |
|---|---|
| Firewall policy và address | Xác định rule cần giữ hoặc bỏ theo thiết kế. Giải quyết rule và các tham chiếu trước khi bỏ address. |
| DHCP | Đối chiếu từng ID với interface và phạm vi cấp phát. Xác nhận máy quản trị không phụ thuộc DHCP dự kiến bỏ. |
| Switch và FortiLink | Xác nhận tên, membership, VLAN con và thiết bị FortiSwitch phụ thuộc. Xác nhận đường console và giữ các thành viên còn dùng. |
| Session helper | Chỉ rà soát khi thiết kế ứng dụng yêu cầu. Đối chiếu tên, protocol và port. Với SIP, kiểm tra cả cơ chế SIP ALG và VoIP profile. |

Tại **Interfaces**, chọn cổng hoặc nhóm LACP rồi bấm **Kiểm tra cổng từ CLI**. Dán kết quả nhóm lệnh từ `get system status` đến dấu nhắc `#` cuối của cùng một console để wizard đối chiếu model, build và serial. Sau khi đọc theo serial, dùng lại nhóm lệnh nhận diện khi dán thêm `show` hoặc `refcnt`. Bấm **Chuẩn bị dọn cho các cổng đã chọn** để điền một lượt các member cần tháo, DHCP client đã xác định và ID DHCP server gắn trực tiếp với cổng LACP. Phương án giữ DHCP của LAN hoặc FortiLink còn member. Đối chiếu serial trực tiếp trên console với checklist trước khi áp dụng. [Nhận diện FortiGate](https://community.fortinet.com/fortigate-3/technical-tip-explaining-get-system-status-command-output-154964) · [Hardware switch](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/100999/hardware-switch) · [Điều kiện cổng LACP](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/567758)

Khi dùng hết member của LAN switch, đọc đầy đủ interface, membership, DHCP, NTP và `refcnt` của switch từ cùng serial. Nếu chỉ còn các DHCP server gắn với switch và ID khớp giữa bảng DHCP và `refcnt`, CLI xóa tự hiện để sao chép. Với FortiLink, đọc thêm toàn bộ `show switch-controller managed-switch`. Wizard chỉ tự hiện lệnh xóa FortiLink khi bảng này trống và DHCP, NTP khớp với `refcnt`. Rà riêng các tham chiếu policy và address. Xác nhận qua console độc lập và kiểm tra mạng quản trị trước khi nạp. Dán `refcnt` của cổng LACP nếu cần để kiểm tra phụ thuộc. Nếu member còn IP, PPPoE, DHCP relay hoặc IPv6, xử lý qua console rồi đọc lại. Nạp `00-factory-cleanup.cli` và `00-fortilink-cleanup.cli` nếu có theo thứ tự trong checklist trước `02-interfaces.cli`. [Kiểm tra tham chiếu](https://community.fortinet.com/fortigate-3/technical-tip-understanding-error-message-node-check-object-fail-for-interface-name-218061)

## 4. Nguồn Fortinet

- Thiết bị và phiên bản. [Supported models](https://docs.fortinet.com/document/fortigate/7.6.7/fortios-release-notes/760203/introduction-and-supported-models) · [Known issues](https://docs.fortinet.com/document/fortigate/7.6.7/fortios-release-notes/236526) · [PSIRT](https://www.fortiguard.com/psirt) · [Data Sheet](https://www.fortinet.com/content/dam/fortinet/assets/data-sheets/fortigate-200g-series.pdf)
- Quản trị. [System global](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/339914554/config-system-global) · [Lockout](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/631730/setting-the-administrator-password-retries-and-lockout-time) · [Password policy](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/364729/password-policy) · [Password policy CLI](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/127236326/config-system-password-policy)
- Dịch vụ hệ thống. [Múi giờ theo bản FortiOS](https://community.fortinet.com/fortigate-3/setting-the-system-time-95191) · [NTP](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/105110478/config-system-ntp) · [DNS](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/190194324/config-system-dns)
- FortiAnalyzer nội bộ. [CLI thiết lập](https://docs2.fortinet.com/document/fortigate/7.6.7/cli-reference/269170403/config-log-fortianalyzer-setting) · [Authorize FortiGate](https://community.fortinet.com/fortigate-3/technical-tip-integrating-fortianalyzer-with-fortigate-184119)
- Syslog TLS. [Cấu hình CA và TLS](https://community.fortinet.com/fortigate-3/technical-tip-how-to-send-encrypted-logs-to-syslog-server-126495) · [Syslog trong cụm HA](https://community.fortinet.com/fortigate-3/technical-tip-fortigate-syslog-communication-for-ha-setup-107858)
- Kiểm kê mặc định. [Phụ thuộc cấu hình](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/163148/finding-object-dependencies) · [Lệnh CLI](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/627485/subcommands) · [SIP ALG và session helper](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/147933/sip-alg-and-sip-session-helper)
- Nhật ký và khôi phục. [CLI audit log](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/334417/logs-for-the-execution-of-cli-commands) · [Disk setting](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/188501544/config-log-disk-setting) · [Disk filter](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/190583676/config-log-disk-filter) · [Event filter](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/320373792/config-log-eventfilter) · [Configuration backups](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/702257/configuration-backups)
