# Làm việc với Network Config Assistant

Mở chat, mô tả việc cần làm rồi chọn **Tạo / cập nhật CLI**. Có thể dùng nút mẫu để thử trực tiếp với địa chỉ tài liệu. Mọi gói ZIP là hồ sơ để kỹ sư rà soát và áp dụng theo quy trình vận hành. Ứng dụng tạo tệp trong trình duyệt.

Trong thiết kế đang mở, nhắn **“xem CLI node B”**, **“xem baseline”** hoặc **“mở rà soát”** để chuyển phần xem trước. Mục **Rà soát** mở các biểu mẫu thiết bị ngay cạnh chat. Với đợt switch, chọn thiết bị trong phần **CLI** rồi mở **Rà soát** để ghi nhận riêng từng switch.

Khi đang làm một thiết bị, giao việc với SKU và hostname của thiết bị khác để mở cuộc trò chuyện mới. Ví dụ **“Tạo baseline C1000-24T-4G-L 15.2(7)E14 hostname SW-02”**. Assistant cũng mở cuộc trò chuyện riêng khi bạn giao một đợt switch mới có chỉ định model. Bản nháp và câu hỏi đang chờ vẫn có trong mục **Cuộc trò chuyện**. Nhắn **“Quay lại SW-01”** để mở lại rồi trả lời thông số còn thiếu. Nếu trùng hostname, chọn cuộc trò chuyện cần mở trong danh sách.

Nếu một yêu cầu ghép có phần vượt phạm vi hỗ trợ, có thể nhắn phần cần giữ, ví dụ **“Chỉ VLAN 20 tên USERS, cổng 1 access VLAN 20”**. Assistant dùng lại model, firmware và hostname đã xác định cho yêu cầu đang chờ.

## Cấu hình hàng loạt qua chat

Ví dụ **“Tạo 100 switch C1000-24T-4G-L 15.2(7)E14, hostname ACC-001 đến ACC-100, IP quản trị 192.0.2.11/24 đến 192.0.2.110/24, VLAN quản trị 99 tên MGMT, VLAN 20 USERS, cổng 1-24 access VLAN 20.”** Trình duyệt ghép hostname và IP theo thứ tự tăng và đối chiếu số lượng trước khi tạo bản nháp. Khi chỉ nêu địa chỉ bắt đầu, ghi đủ prefix CIDR. Có thể thêm **“loại trừ IP 192.0.2.11”** để bỏ qua địa chỉ đã dùng trong dải.

Nhắn **“Xem CLI ACC-100”** để chuyển bản xem trước. **“Xem điều kiện xuất xưởng”** hiện checklist của từng mẫu trong nhóm đang chọn. Sau khi đối chiếu từng thiết bị, nhắn **“Tôi đã đối chiếu xuất xưởng cho 100 switch đã chọn”** theo đúng số lượng Assistant báo. Nhắn **“Xuất ZIP”** để ứng dụng kiểm tra lại và đóng gói các switch được chọn. Các xác nhận riêng khác theo model vẫn được xử lý trong mục **Rà soát**.

Với FortiGate HA, nhắn **“xác minh Primary”** để mở mục đọc trạng thái cụm. Sao chép nhóm lệnh chỉ đọc, chạy từ đúng console rồi chọn **Dán kết quả qua chat**. Trình duyệt kiểm tra transcript và cập nhật điều kiện xuất tệp. Dữ liệu console thô chỉ dùng cho lượt xác minh tại chỗ. Nhắn **“xuất gói ZIP”** để tải những tệp đủ điều kiện của thiết kế đang mở.

## FortiGate HA với dải VLAN

> Cấu hình FortiGate 200F FortiOS 7.6.7 hostname FW-A. Port ha + port16 làm HA. Port1-2 làm LACP tên ABCXYZ. Trong LACP ABCXYZ có 20 VLAN 1-20, tên theo mẫu VLAN-{id:02}, gateway 10.1.{id}.1/24. VLAN 20 tên CCTV IP 10.8.20.1/24. Dùng baseline khuyến nghị, timeout 10 phút.

`{id}` lấy VLAN ID. `{id:02}` thêm số 0 đầu cho tên như `VLAN-01`. Bạn có thể bỏ mẫu và ghi tên, IP/CIDR cho từng VLAN. Một VLAN có tên hoặc IP ghi riêng sẽ dùng đúng giá trị riêng. WAN có thể bổ sung sau. Khi đủ thông số, phần xem trước có CLI hai node, baseline cụm và các interface để sao chép. Tệp cấu hình dùng chung được mở trong ZIP sau khi hoàn tất các bước xác minh của cụm.

Nếu thiếu firmware, hostname hoặc mẫu gateway, trả lời ngay trong cùng hội thoại. Với câu viết tự do cần DeepSeek, Assistant đối chiếu cụm từ gốc trước khi mở rộng dải và tạo CLI. [DeepSeek · Responses API](https://api-docs.deepseek.com/guides/responses_api/)

## Thay đổi trên thiết bị đang chạy

Đính kèm `running-config.cfg` và nhắn **“Đổi timeout 10 phút cho FortiGate 201G chạy FortiOS 7.6.7 theo running-config đính kèm”**. Assistant có thể đọc hostname từ cấu hình nguồn. Bản trích tối thiểu cho ví dụ này là

```text
config system global
    set hostname "FW-HQ"
    set admintimeout 5
end
```

Gói thành công chứa delta đổi timeout thành 10, rollback về 5, precheck, verification và báo cáo liên kết từng giá trị với dòng nguồn. Trường đã đúng được ghi trong báo cáo. Nếu cần đối chiếu tuân thủ, dùng dòng đầu `Compliance FG-201G FortiOS 7.6.7 hostname FW-HQ` rồi ghi các trường đích ở dòng kế. Chế độ này chỉ xuất báo cáo.

Adapter brownfield hiểu các trường được mô tả trong bảng dưới. Thiết bị phải khớp catalog và có dữ liệu hiện trạng đủ để đảo thay đổi. Giữ nguyên cấu trúc stanza của các trường đã trích. Nếu parser phát hiện thông tin xác thực, dùng bản trích đã bỏ các dòng chứa bí mật. Báo cáo ghi các dòng ngoài phạm vi phân tích.

| Nền tảng | Trường hỗ trợ trong delta |
| --- | --- |
| FortiOS | Hostname, admin timeout, múi giờ có ánh xạ, TLS quản trị, DNS chính/phụ và hai slot NTP trong cấu hình tương thích |
| IOS, IOS XE, NX-OS | Hostname và timeout console/VTY cho dải line mà adapter nhận diện được |
| Junos | Hostname ở dạng `set system host-name` |

## Lưu và dùng lại baseline

Gửi một lượt để lưu bản đã duyệt trên trình duyệt đang dùng.

```text
Lưu baseline BANK@1 [project]
Dự án BANK
FG-201G FortiOS 7.6.7 hostname FW-HQ
Timeout 10 phút
Khóa idleMinutes
```

Áp dụng cho thiết bị khác cùng SKU/release bằng một lượt mới.

```text
Thiết bị mới FG-201G FortiOS 7.6.7 hostname FW-DR
Dự án BANK
Dùng baseline dự án
```

Có thể chỉ định `Dùng baseline BANK@1` và thêm override từng trường ở các dòng sau. `Danh sách baseline` liệt kê những bản đã lưu. Các lớp vendor, personal, project, device và giá trị ở yêu cầu hiện tại có thứ tự ưu tiên tăng dần. Trường khóa và hai giá trị khác nhau ở cùng mức ưu tiên tạo xung đột. Mỗi phiên bản đã lưu có nội dung bất biến.

## Topology, bảng planning và cụm HA

Có thể giao việc một câu cho các topology có trong catalog. Ví dụ **“Cấu hình stack 2 switch C9300-24T 17.15.6 hostname SW-STACK, VLAN 20 USERS, cổng Gi1/0/1 và Gi2/0/1 access VLAN 20”**. Khi firmware, cổng và mode hợp lệ, các bước cấu hình stack hiện ngay trong phần CLI. Gói ZIP phát hành từng phần sau khi có đủ kết quả rà soát.

Với **Nexus vPC**, **Aruba VSX** và **PAN-OS HA**, có thể nêu cổng khác mặc định theo từng đầu. Ví dụ **“Cấu hình vPC N9K-C93180YC-FX3 NX-OS 10.4(8)M hostname NX-A, peer NX-B, domain ID 42, peer-link Ethernet1/51-52 hai đầu, keepalive Ethernet1/47 hai đầu, IPv4 198.51.100.1/31”**. Khi dùng FortiLink, nêu firmware và build cạnh từng model để Assistant phân biệt FortiOS trên controller và FortiSwitchOS trên switch.

Trong hội thoại trực tuyến, DeepSeek có thể dùng hàm chỉ đọc để tra đúng SKU, firmware, build, revision, topology và cổng từ catalog của ứng dụng. Nếu còn nhiều release phù hợp, Assistant hỏi đúng thông số cần phân biệt. Trình duyệt đối chiếu topology và thông số được yêu cầu trước khi nhận bản thiết kế. [DeepSeek · Responses API](https://api-docs.deepseek.com/guides/responses_api/)

Có thể nói phần VLAN trước rồi nêu hai đầu cáp, ví dụ **“Trunk mang VLAN 20,90 native VLAN 90 chạy từ phía FW-A dùng cổng port9 sang bên CORE-A lấy cổng Gi1/0/1”**. Assistant đối chiếu từng cụm với câu gốc rồi kiểm tra theo model. Khi chưa khớp, Assistant gửi lại yêu cầu gốc cho DeepSeek đọc thêm một lần. Nếu còn thiếu firmware, tên VLAN hoặc gateway, có thể trả lời ngắn để tiếp tục thiết kế đang làm.

Với mạng mới có nhiều thiết bị, có thể giao việc ngay trong chat. Ví dụ **“Tạo topology thiết bị mới. Switch CORE-A là C9300-24T 17.15.6. Firewall FW-A là FG-201G FortiOS 7.6.7. Nối cổng Gi1/0/1 của CORE-A với cổng port9 của FW-A, trunk VLAN 20 và 90, native VLAN 90. VLAN 20 tên USERS. VLAN 90 tên NATIVE. Gateway VLAN 20 trên FW-A là 192.0.2.1/24. Gateway VLAN 90 trên FW-A là 198.51.100.1/24.”** Nhắn **“Xem CLI FW-A”** để mở cấu hình cổng của firewall. Gói ZIP có `02-Cabling.md` ghi hai đầu từng link. Khi chỉ còn điều kiện kiểm tra xuất xưởng, CLI hiện để xem trước và ZIP cấu hình được mở sau khi xác nhận.

Nếu còn thiếu dữ kiện, Assistant giữ bản nháp và hỏi theo đúng thiết bị hoặc link. Có thể trả lời `7.6.7` khi đang được hỏi firmware của FW-A, hoặc ghi **“FW-A dùng FortiOS 7.6.7”** khi bổ sung theo thứ tự khác. Tên VLAN, native VLAN và gateway cũng nhận câu trả lời ngắn theo câu hỏi đang mở. Nếu phát hiện cổng sai, dùng **“Đổi cổng của FW-A trên link L1 thành port9”** để sửa đầu cáp trên bản nháp. Nhắn **“Quay lại FW-A”** để tiếp tục topology đã lưu khi đang làm thiết bị khác hoặc sau khi tải lại trang.

### Đọc sơ đồ hoặc bảng cổng từ ảnh

Trong chat trực tuyến, dán ảnh vào ô nhập hoặc chọn **Thêm ảnh sơ đồ**. Khi bấm **Đọc ảnh bằng DeepSeek**, ứng dụng gửi phần ảnh đã chuẩn bị cho `deepseek-flash`. Ứng dụng chuyển ảnh PNG hoặc JPEG thành JPEG, bỏ metadata của tệp gốc. Hình gốc, nội dung chat và các tệp cấu hình nằm ở phía trình duyệt trong bước đọc ảnh. Chỉ dùng sơ đồ được phép chia sẻ. [DeepSeek · Image input trong Responses API](https://api-docs.deepseek.com/guides/responses_api/#image-input)

Mở ảnh ngay trong chat để đối chiếu hostname, model, VLAN, IP/CIDR, cổng access và hai đầu link. Với LACP, ảnh cần ghi rõ nhóm và cổng thành viên ở từng đầu. Các nhãn chưa rõ hiện cạnh ô nhập. Chỉnh dữ kiện trực tiếp trong ô chat rồi chọn **Tạo / cập nhật CLI**. Assistant dùng catalog để kiểm tra cổng, hỏi thông số còn thiếu và tiếp tục theo luồng topology. Ảnh chỉ giữ trong phiên đang nhập. Bản thiết kế đã gửi và câu hỏi còn chờ có thể mở lại trong cuộc trò chuyện.

### Dùng bảng planning

Có thể dán bảng sau vào chat hoặc đính kèm TSV, Excel và LLD Word chứa các hàng dữ liệu. Nút **Topology nhiều thiết bị** có ví dụ hoàn chỉnh.

```text
Topology
Node CORE-A C9300-24T 17.15.6
Node FW-A FG-201G 7.6.7 3704
VLAN 20 USERS
VLAN 90 NATIVE
Link L1 CORE-A Gi1/0/1 FW-A port9 trunk 20,90 90
IP FW-A 20 192.0.2.1/24
IP FW-A 90 198.51.100.1/24
Path CORE-A FW-A 20
```

Assistant đối chiếu hai đầu link, port theo SKU, access/native/tagged VLAN, IP/subnet, đường VLAN được yêu cầu và vòng L2 trong phạm vi khai báo. Kết quả có thư mục theo hostname, manifest, nguồn catalog và hồ sơ kiểm tra. Với topology đã có, thử **“Thêm VLAN 200 tên SERVER vào link L1”**. Có thể chỉ định hai hostname khi giữa chúng có một đường trunk xác định được.

Excel nhận bảng nhiều sheet theo các cột `hostname/model/firmware`, `vlan id/name`, `link id/host a/port a/host b/port b/mode/allowed vlans/native vlan` và `hostname/vlan id/cidr`. Có thể đổi thứ tự cột. Word nhận đoạn văn hoặc bảng chứa các bản ghi có cấu trúc trên. Khi tài liệu có sơ đồ nhúng, công thức, cột lạ hoặc dữ liệu chưa ánh xạ, dùng bảng giá trị thể hiện rõ các liên kết và kiểm tra thông báo trong chat.

### Cụm FortiGate HA nối switch

Dùng mẫu **Cụm HA và Cisco Core** hoặc mô tả cả hai firewall và từng link data đến switch. Khai báo IP và baseline dùng chung theo node đại diện. Ví dụ **“Ghép FW-A và FW-B thành HA A/P, group EDGE ID 42, heartbeat ha + port16, session pickup bật, priority 220/120”**.

- **“Xem CLI FW-A”** và **“Xem CLI FW-B”** mở các khối chuẩn bị riêng cho từng node. **“Xem baseline FW-B”** và **“Xem interfaces FW-B”** mở các khối dùng chung của cụm để xem và sao chép.
- Khi xuất gói, nhắn **“Xem điều kiện topology”**. Sau khi đối chiếu các mục đang chờ xác nhận, nhắn **“Tôi đã đối chiếu điều kiện topology”**. Nếu cần đọc cổng heartbeat trước khi ghép cụm, nhắn **“Đọc chuẩn bị FW-A”** để mở nhóm lệnh và ô dán kết quả của đúng node.
- Khi cụm đã đồng bộ, nhắn **“Xác minh Primary FW-B”** nếu FW-B đang giữ vai trò Primary. Chạy nhóm lệnh chỉ đọc bên phải và dán kết quả vào ô chat. Assistant đối chiếu hostname, thành viên, heartbeat và các bảng cổng. Kết quả console thô được đọc trên trình duyệt. Sau khi xác nhận lại cổng, nhắn **“Xuất ZIP”** để tải cấu hình dùng chung trong thư mục của Primary đã xác minh. [Fortinet · FGCP](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/62403/fgcp)

Nếu đã có kết quả console trong tệp, dùng tên `FW-A.prep.txt`, `FW-B.prep.txt` hoặc `FW-B.primary.txt` theo hostname và vai trò quan sát rồi nhắn **“Kiểm tra cấu hình này”**.

### FortiGate HA qua LACP

Mẫu **FortiGate HA qua LACP** trong chat dùng hai FG-200F và một Catalyst 1000. Mỗi FortiGate dùng `port1-2` trong aggregate `FABRIC`. Hai node nối lần lượt vào Port-channel 1 và 2 trên switch. Ghi danh sách member theo thứ tự cáp ở cả hai đầu. Assistant ghi từng cặp cổng trong `02-Cabling.md`. [Fortinet · Topology LACP cho cụm HA](https://community.fortinet.com/fortigate-3/aggregate-link-configuration-topologies-in-a-high-availability-cluster-101221)

> Nối LACP FABRIC cổng port1-2 của FW-A với port-channel 1 cổng Gi1/0/1-2 của CORE-A, trunk VLAN 20-39,90 native VLAN 90.
>
> VLAN 20-39 tên VLAN-{id}, gateway 10.1.{id}.1/24, riêng VLAN 20 tên USERS IP 10.1.120.1/24 trên FW-A.

Ghi tiếp link của `FW-B` với các cổng switch riêng. Trên FortiGate, hai node dùng cùng tên aggregate và cùng bộ cổng. Khai báo IP cho VLAN native trên node đại diện. Assistant mặc định LACP active và bật `lacp-ha-secondary` cho hai bundle riêng. Có thể ghi `lacp-ha-secondary tắt` trong câu khai báo HA nếu thiết kế yêu cầu Secondary thương lượng lại sau failover. [Fortinet · LACP với HA A/P](https://community.fortinet.com/fortigate-3/technical-tip-fortigate-ha-a-p-active-passive-cluster-connected-to-a-l2-switch-with-lacp-802-3ad-96660)

**“Xem CLI CORE-A”** và **“Xem interfaces FW-A”** mở CLI hai đầu khi dữ liệu đủ. Nếu cần đổi cáp, nhắn **“Đổi cổng thành viên LACP của CORE-A trên link L2 thành Gi1/0/5-6”**. Sau khi đọc các bảng của Primary, Assistant đề xuất phần dọn theo membership và DHCP đã đối chiếu. Kiểm tra và áp dụng tệp dọn trước interfaces. DHCP của switch LAN vẫn phục vụ các cổng còn lại khi chỉ tách một phần member.

Trong bảng Topology, một link LACP có dạng `LACP L1 CORE-A 1 Gi1/0/1-2 FW-A FABRIC port1-2 trunk 20-39,90 90`. Dùng `+` giữa các cổng hoặc dải rời nếu thứ tự cáp cần ghi rõ.

## Route, policy và WAN

Trên FortiGate vật lý standalone dùng FortiOS 7.6.7, mẫu **Route và policy** nhận static route IPv4, address object, firewall policy và interface SNAT. Phần khai báo interface cung cấp subnet dùng để kiểm tra next-hop. Trước khi áp dụng, đối chiếu IP/cổng thực tế, ID, thứ tự rule và chế độ NAT với precheck.

Có thể đưa WAN, route và policy vào cùng yêu cầu tạo topology cho chi nhánh mới. Dùng ví dụ CORE-A/FW-A ở trên rồi thêm các câu sau vào cùng tin nhắn hoặc gửi tiếp trong cuộc trò chuyện đó.

> WAN FW-A port19 IP 203.0.113.2/29. Route mặc định trên FW-A qua 203.0.113.1 cổng port19. Trên FW-A cho phép HTTPS từ VLAN 20 tới 198.18.1.20 qua port19 NAT bật.

Assistant xuất cấu hình switch, baseline và interfaces của FortiGate kèm route, address object và policy WAN. Có thể khai nhiều policy cho một VLAN. Đích policy là IPv4 host hoặc prefix cụ thể. ID route và policy được cấp trong manifest thiết bị mới khi bỏ trống. Trình duyệt kiểm tra next-hop nằm cùng subnet, cổng WAN chưa dùng cho LAN và route cụ thể nhất khớp cổng ra ở từng policy. ZIP có precheck, kiểm chứng, rollback và bảng đấu nối. Các cổng upstream chưa khai báo hiện `TBD`.

Trên bản trực tuyến, có thể đặt cổng, IP hoặc dịch vụ ở đầu câu khi mô tả cùng topology. Assistant đối chiếu từng cụm với câu gốc rồi gắn vào đúng thiết bị và vai trò.

> Cổng port19 trên FW-A dùng IP 203.0.113.2/29 cho WAN.
>
> Qua cổng port19 và next-hop 203.0.113.1, FW-A dùng route mặc định 70.
>
> HTTPS tới 198.18.3.20 được cho phép từ VLAN 20 trên FW-A qua cổng port19, policy 77.

Nếu policy cho phép còn thiếu NAT, Assistant giữ bản nháp và hỏi riêng policy đó. Trả lời **“bật”** hoặc **“tắt”** để cập nhật CLI. Với SD-WAN, ghi rõ **chính** và **dự phòng** cạnh từng cổng. Có thể nêu đường dự phòng trước trong tin nhắn.

Nhắn **“Xem policy FW-A”** để mở CLI route và policy. Có thể dùng **“Đổi gateway route 1 trên FW-A thành 203.0.113.3”** hoặc **“Đổi đích policy 1 trên FW-A thành 198.18.1.23”** để sửa riêng đối tượng theo ID trong manifest. Khi gặp xung đột, Assistant giữ lại thiết kế đã chấp nhận để bạn sửa. Trong bảng topology, các dòng bổ sung tương ứng là `WAN FW-A port19 203.0.113.2/29`, `Route FW-A 1 0.0.0.0/0 203.0.113.1 port19` và `Egress FW-A 1 20 HTTPS 198.18.1.20/32 port19 accept on`.

Với cụm FortiGate FGCP A/P vật lý chạy FortiOS 7.6.7 build 3704, dùng cùng câu WAN, route và policy trên node đại diện `FW-A`. IP WAN là địa chỉ dùng chung. Assistant kiểm tra cổng tương ứng trên cả hai node, loại xung đột với heartbeat hoặc cổng LAN và ghi riêng hai đầu cáp vào `02-Cabling.md`. Hai cổng WAN của cụm cần nối tới cùng segment Layer 2 của gateway upstream. [Fortinet · FGCP](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/62403/fgcp)

Nhắn **“Xem WAN FW-B”** hoặc **“Xem policy FW-B”** để kiểm tra CLI dùng chung trước khi xuất. Ví dụ khi `FW-B` được xác minh là Primary, tệp route/policy nằm trong `clusters/FW-A--FW-B/primary-FW-B/service/` cùng precheck, kiểm chứng và rollback. Đọc lại trạng thái Primary trước khi nạp theo thứ tự trong `03-Implementation.md`. Sau khi kiểm thử failover, đối chiếu lại next-hop, luồng được phép và địa chỉ nguồn sau SNAT.

### Hai ISP trong topology FortiGate

Với FortiGate vật lý mới chạy FortiOS 7.6.7 build 3704, thêm các câu dưới đây vào yêu cầu topology có switch, VLAN và baseline. Có thể dùng chung với HA A/P nối LACP. Ghi cấu hình dùng chung trên node đại diện `FW-A`.

> WAN FW-A port19 IP 203.0.113.2/29 gateway 203.0.113.1.
>
> WAN FW-A port20 IP 198.18.1.2/29 gateway 198.18.1.1.
>
> Trên FW-A dùng SD-WAN zone INTERNET, ưu tiên port19 rồi port20, ping 203.0.113.10 và 203.0.113.11, default route 70.
>
> Trên FW-A cho phép HTTPS từ VLAN 20 tới 198.18.2.20 qua zone INTERNET NAT bật policy 77.

Nếu còn thiếu gateway, trả lời bằng IPv4 của đúng cổng được hỏi. Khi bỏ số sau `default route`, Assistant lấy một ID còn trống trong thiết kế. Câu policy chỉ cần khi muốn tạo quyền truy cập theo VLAN, đích và dịch vụ đã chỉ định.

**“Xem WAN FW-B”** mở CLI đặt IP cổng. **“Xem SD-WAN FW-B”** mở cấu hình zone, hai member, ping health-check, default route và policy dùng chung để sao chép. ZIP của cụm đặt phần dùng chung trong thư mục của Primary đã xác minh. Trước khi lưu lượng người dùng chạy, kiểm tra cả hai ISP tới đích ping. Thử bằng phiên mới sau khi mất đường chính và đối chiếu IP nguồn sau SNAT. [Fortinet · SD-WAN trong cụm FGCP](https://docs.fortinet.com/document/fortigate/7.6.6/administration-guide/23145/sd-wan-with-fgcp-ha) · [Fortinet · Route và policy qua SD-WAN zone](https://docs.fortinet.com/document/fortigate/7.6.4/administration-guide/87794)

Trong bảng Topology, các bản ghi tương ứng có dạng `WAN FW-A port19 203.0.113.2/29 gateway 203.0.113.1`, `SD-WAN FW-A INTERNET port19,port20 203.0.113.10,203.0.113.11 70` và `Egress FW-A 77 20 HTTPS 198.18.2.20/32 INTERNET accept on`.

### Hỏi đường đi của lưu lượng

Trong cuộc trò chuyện có topology FortiGate hoặc gói route và policy, nhắn **“Kiểm tra HTTPS từ VLAN USERS tới 198.18.2.20 qua FW-B”**. Dùng ID, tên VLAN hoặc IPv4 nguồn. Với gói standalone khai báo interface bằng CIDR, dùng IPv4 nguồn. Nếu một nguồn khớp nhiều firewall hoặc còn thiếu dịch vụ, trả lời ngắn bằng hostname hoặc `HTTPS`, `HTTP`, `DNS`, `PING`, `SSH`.

Assistant đối chiếu interface, prefix cụ thể nhất và policy khớp đầu tiên theo thứ tự CLI đã sinh. Kết quả phân biệt chặn theo policy, implicit deny, thiếu route, lưu lượng cùng subnet và đích là IP của firewall. Khi chọn zone SD-WAN, câu trả lời ghi thứ tự WAN, next-hop và IP SNAT dự kiến của từng member. [Fortinet · Route lookup](https://docs.fortinet.com/document/fortigate/7.6.6/administration-guide/139692/routing-concepts) · [Fortinet · Firewall policy](https://docs.fortinet.com/document/fortigate/7.6.6/administration-guide/656084/firewall-policy) · [Fortinet · SD-WAN routing logic](https://docs.fortinet.com/document/fortigate/7.6.0/sd-wan-deployment-for-mssps/511005/sd-wan-routing-logic)

Luồng phân tích chạy tại trình duyệt trên thiết kế IPv4 của FortiGate vật lý chạy 7.6.7 build 3704. Với HA, dùng hostname bất kỳ trong cặp để xem cấu hình dùng chung ngay từ preview. Điều kiện xuất ZIP vẫn theo bằng chứng Primary đã ghi trong cuộc trò chuyện.

Trên bản trực tuyến, có thể đưa đích lên đầu câu, ví dụ **“198.18.2.20 có nhận HTTPS từ VLAN USERS qua FW-B được không?”**. Khi cần DeepSeek diễn giải, máy chủ chỉ gửi câu vừa nhập để trích cụm nguồn, đích, dịch vụ và hostname. Trình duyệt tra thiết kế đã mở và đối chiếu các cụm với câu gốc trước khi trả kết quả. [DeepSeek · Responses API](https://api-docs.deepseek.com/api/create-response/)

Sau khi kiểm tra một luồng, nhắn **“Nếu đường chính mất thì sao?”**, **“Nếu port20 down thì sao?”** hoặc **“DNS thì sao?”** để so sánh trên cùng luồng. Kịch bản SD-WAN tính đường đi và SNAT cho phiên mới khi member còn lại có route và vượt health-check. Dùng **“Nếu hệ thống trở lại bình thường thì sao?”** để xem lại thiết kế ở trạng thái hai đường khả dụng. Câu hỏi nối tiếp dùng lại luồng đã xem khi mở lại cuộc trò chuyện. [Fortinet · Manual và health-check](https://community.fortinet.com/fortigate-3/technical-tip-sd-wan-rule-in-manual-mode-and-performance-sla-114333)

### Đối chiếu FortiGate sau triển khai

Trong cuộc trò chuyện có topology, nhắn **“Đối chiếu sau triển khai FW-A”**. Sao chép nhóm lệnh chỉ đọc ở khung CLI. Dán kết quả từ prompt đầu đến prompt cuối trong cùng console và bấm **Đọc kết quả**. Với FGCP, dùng hostname của Primary hiện tại. Assistant đối chiếu model, build, VDOM, định danh cụm và trạng thái đồng bộ trước khi đọc cấu hình dùng chung.

Báo cáo gắn mã nhận diện với CLI interfaces và dịch vụ của gói đang mở. Assistant so các trường đã thiết kế, thứ tự policy, SNAT và các mục route, policy hoặc PBR phát sinh. Khi gói có SD-WAN, báo cáo ghi trạng thái `alive`, `dead` hoặc `TBD` theo output health-check của từng member. Kết quả thiết bị được xử lý trong trình duyệt và chỉ lưu phần tóm tắt trong chat. [Fortinet · Show full-configuration](https://community.fortinet.com/fortigate-3/technical-tip-explaining-the-difference-between-show-and-show-full-configuration-in-fortigate-178510) · [Fortinet · SD-WAN diagnose](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/818746/sd-wan-related-diagnose-commands)

Sau khi có kết quả, nhắn **“Tạo CLI sửa phần lệch vừa đọc”** để xem CLI và rollback của đúng firewall. Gói sửa áp dụng cho next-hop cùng subnet, thứ tự của hai member đã có, đích ping, NAT của policy đã đối chiếu chế độ IP pool và chế độ log. Khi còn lệch interface, phạm vi policy, thứ tự policy hoặc có route hay PBR ngoài thiết kế, Assistant yêu cầu rà các mục đó trước khi tạo gói sửa.

Chọn **Tải gói sửa ZIP** để lấy CLI, rollback, nhóm lệnh đọc lại và bảng giá trị trước, sau. Rollback lấy đúng giá trị đã đọc từ console. Chọn **Xem gói thiết kế** để quay lại cấu hình đầy đủ. Khi sửa thiết kế hoặc đọc console mới, dùng kết quả hậu kiểm tương ứng với phiên bản đang mở. [Fortinet · Firewall policy](https://docs.fortinet.com/document/fortigate/7.6.1/cli-reference/333889629) · [Fortinet · SD-WAN](https://docs.fortinet.com/document/fortigate/7.6.6/cli-reference/838040159/config-system-sdwan)

### Đối chiếu Catalyst sau triển khai

Với Catalyst C1000, C9200 hoặc C9300 standalone trong topology, nhắn **“Đối chiếu sau triển khai ACCESS-A”**. Sao chép nhóm lệnh chỉ đọc và dán nguyên kết quả từ console của switch. Assistant đối chiếu model, firmware, VLAN active, chế độ access/trunk, native VLAN, địa chỉ IPv4 SVI và thành viên EtherChannel. Với LACP, báo cáo ghi chế độ active/passive và số member đang bundled. [Cisco · C1000 switchport](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst1000/software/releases/15_2_7_e/command_reference/b_1527e_1000_cr/interface_and_hardware_commands.html) · [Cisco · C9300 show lacp](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/software/release/17-15/command_reference/b_1715_9300_cr/layer_2_3_commands.html)

**“Tạo CLI sửa phần lệch vừa đọc”** sinh lệnh và rollback cho Access VLAN và Allowed VLAN đủ dữ kiện. Với EtherChannel, gói sửa đặt cấu hình trên Port-channel sau khi đã đối chiếu hai giá trị ở các member. Sai mode, native VLAN, sai thành viên hoặc thay đổi có thể bỏ VLAN đang có SVI IPv4 khỏi trunk cần được rà trước khi sinh CLI. [Cisco · C1000 VLAN trunks](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst1000/software/releases/15_2_7_e/configuration_guides/vlan/b_1527e_vlan_c1000_cg/configuring_vlan_trunks.html) · [Cisco · C9200 EtherChannels](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9200/software/release/17-15/configuration_guide/lyr2/b_1715_lyr2_9200_cg/configuring_etherchannels.html)

### Sửa nhiều mục của topology trong một lượt

Khi thiết kế đang có policy 77 trên FW-A, có thể nhắn các thao tác trong cùng một tin nhắn.

> Đổi next-hop của route mặc định trên FW-A sang 203.0.113.3. Policy 77 của FW-A đổi máy chủ đích sang 198.18.1.21. Bổ sung trên FW-A cho phép DNS từ VLAN 20 tới 198.18.1.53 qua port19 NAT bật policy 81.

Assistant kiểm tra cổng ra, next-hop và policy trên kết quả cuối của lượt sửa. Có thể đổi cổng của route và policy cùng lúc nếu thiết kế cần chuyển WAN. Nếu có nhiều đối tượng khớp, ghi hostname và ID trong manifest. Khi một thao tác còn thiếu hoặc mâu thuẫn, Assistant giữ thiết kế đã chấp nhận. Nhắn **“Kiểm tra cấu hình này”** để xem lại gói theo thiết kế đó.

Ví dụ với hai firewall cùng có default route, bạn nhắn **“Đổi next-hop của route mặc định”**, rồi trả lời **“FW-B”** và **“203.0.113.11”** khi được hỏi. Nếu cùng một hostname có nhiều route khớp, trả lời kèm ID, chẳng hạn **“FW-B / 1”**. Câu hỏi đang chờ và các câu trả lời đã chấp nhận được lưu trong cuộc trò chuyện. Nhắn **“Quay lại FW-B”** để tiếp tục thiết kế sau khi chuyển việc. Khi giá trị bị kiểm tra từ chối, bạn có thể gửi giá trị khác cho đúng đối tượng đã chọn.

Trên bản trực tuyến, khi cần DeepSeek diễn giải câu sửa, Worker chỉ chuyển tin nhắn đang sửa và một cờ báo loại tác vụ. Topology, tệp planning và dữ liệu console được dùng tại chỗ để đối chiếu các trích dẫn và sinh CLI. [DeepSeek · Responses API](https://api-docs.deepseek.com/api/create-response/)

Với topology hai ISP đã có, Assistant tra cổng WAN theo vai trò ở thời điểm đọc từng câu. Có thể ghi hostname của một trong hai node HA để chỉ cụm. Ví dụ đặt `port20` làm đường chính sau khi sửa gateway của đường dự phòng hiện tại.

> Đổi gateway WAN dự phòng trên FW-B sang 198.18.1.3. Đặt port20 làm đường chính SD-WAN trên FW-B. Đổi đích ping SD-WAN thành 203.0.113.12 và 203.0.113.13.

Khi chuyển subnet, nhắn **“Đổi IP và gateway WAN dự phòng thành 198.18.2.2/29 gateway 198.18.2.1”**. Có thể đổi tên zone bằng **“Đổi tên zone SD-WAN thành EDGE-INET”**. Default route và policy tham chiếu zone được cập nhật cùng thiết kế. Nếu câu **“Đổi gateway WAN”** khớp nhiều cổng, trả lời chẳng hạn **“FW-B / port20”**, rồi gửi IP gateway. Khi gateway sai subnet, Assistant hỏi lại giá trị đó và giữ đích ping đã nhận trong cùng yêu cầu.

Trên bản trực tuyến, có thể đặt hostname hoặc giá trị lên đầu câu. Ví dụ **“Ở FW-B, để 198.18.1.3 làm gateway cho cổng port20”** hoặc **“Với policy 77, đích đổi thành 198.18.3.21”**. DeepSeek nhận diện từng cụm trong câu. Trình duyệt đối chiếu các cụm với yêu cầu gốc, giữ thứ tự thao tác và kiểm tra thiết kế trước khi cập nhật CLI. Nếu cách đọc đầu tiên chưa ánh xạ được câu, Assistant có thể đọc lại một lần. [DeepSeek · Responses API](https://api-docs.deepseek.com/api/create-response/)

### SD-WAN chính và dự phòng

Mẫu **SD-WAN chính/dự phòng** dùng FortiGate vật lý mới, FortiOS 7.6.7 build 3704. Có thể nhắn một lượt hoặc dán mẫu rồi thay IP và cổng theo thiết kế.

> Thiết bị mới FG-200F FortiOS 7.6.7 hostname EDGE-DUAL, cấu hình SD-WAN zone INTERNET. Đường chính member 1 port19 IP 192.0.2.2/30 gateway 192.0.2.1. Đường dự phòng member 2 port20 IP 198.51.100.2/30 gateway 198.51.100.1. Đặt IP tĩnh cho các cổng WAN. Kiểm tra cả hai đường bằng ping 203.0.113.10 và 203.0.113.11. Route mặc định 70 qua zone INTERNET.

Nếu thiếu IP, nhắn **“Member 2 IP local 198.51.100.2/30”**. CLI xem trước xuất hiện khi đủ thiết kế. **“Xác nhận đây là thiết bị mới”** đưa CLI đã kiểm tra vào ZIP nếu phạm vi chưa được ghi ở lượt đầu. Khai báo đặt IP tĩnh để đưa phần cấu hình interface WAN vào gói.

Theo ví dụ, Assistant đặt tên health-check `WAN-PING`, dùng rule `WAN-FAILOVER` theo thứ tự chính trước và đặt rule tổng quát sau các rule theo luồng. Đối chiếu policy đi ra zone và đường quản trị trước khi nạp. Kiểm tra các health-check áp vào cùng member, vì FortiOS xét kết quả của tất cả health-check ở đường đó. Hậu kiểm bằng phiên mới khi cả hai đường hoạt động, khi đường chính mất ping và sau khi phục hồi. [Fortinet · Manual và health-check](https://community.fortinet.com/fortigate-3/technical-tip-sd-wan-rule-in-manual-mode-and-performance-sla-114333) · [Fortinet · Route qua SD-WAN zone](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/87794)

Mẫu **SD-WAN theo luồng** nhận zone, thành viên, gateway, address và rule chọn thứ tự đường truyền cho từng nguồn/đích. Mẫu **VPN IKEv2 một đầu** tạo hồ sơ review Phase 1/2 với peer, proposal, nhóm DH/PFS và traffic selector.

### VPN IKEv2 cho hai FortiGate

Chọn **VPN IKEv2 hai đầu** trong nhóm mẫu chat. Nêu hai hostname, SKU, release, IP trên WAN, gateway nếu peer nằm ngoài subnet WAN, một LAN hoặc VLAN ở mỗi đầu và chiều dịch vụ cần mở.

> Tạo VPN IKEv2 HQ-BR giữa FW-HQ và FW-BR. Thiết bị mới. FW-HQ là FG-200F FortiOS 7.6.7. FW-BR là FG-100F FortiOS 7.6.7. WAN FW-HQ port19 IP 203.0.113.2/29 gateway 203.0.113.1. WAN FW-BR wan1 IP 198.51.100.2/29 gateway 198.51.100.1. LAN FW-HQ VLAN 120 tên APPS trên port9 IP 10.20.120.1/24. LAN FW-BR port9 IP 10.30.20.1/24. Cho phép HTTPS từ FW-BR tới FW-HQ.

Assistant lập tunnel route-based với peer tĩnh cho hai FortiGate vật lý standalone chạy FortiOS 7.6.7 build 3704. Proposal mặc định của hai đầu là AES-256/SHA-256, DH/PFS nhóm 19. Mỗi đầu nhận baseline, interfaces, route tới peer nếu cần, Phase 1/2, route qua tunnel, route blackhole và policy theo đúng chiều dịch vụ. Policy giữ nguyên IP nguồn. Gói có trình tự, nhóm lệnh chỉ đọc và rollback theo hostname. [Fortinet · Site-to-site IKEv2](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/913287/basic-site-to-site-vpn-with-pre-shared-key) · [Fortinet · Route blackhole](https://docs.fortinet.com/document/fortigate/7.6.0/administration-guide/139692/routing-concepts)

Nếu Assistant hỏi gateway của một đầu, trả lời bằng địa chỉ IPv4 của gateway đó. Nhắn **“Xem VPN FW-BR”** hoặc **“Xem Phase 1 FW-HQ”** để chọn đúng tệp. Sau khi đối chiếu các cổng đang độc lập, nhắn **“Tôi đã đối chiếu cổng WAN/LAN của hai FortiGate”** nếu wizard yêu cầu. Nhập khóa chia sẻ trên từng console theo tệp Phase 1 trước khi nạp Phase 2. Dùng **“Chỉ cho phép DNS từ FW-BR tới FW-HQ”** để thay nhóm policy của bản thiết kế đang mở.

#### Hậu kiểm tunnel trên hai FortiGate

Trong cuộc trò chuyện chứa bản thiết kế, nhắn **“Kiểm tra VPN”** hoặc chỉ định **“Kiểm tra VPN FW-HQ”**. Sao chép nhóm lệnh trong khung CLI, chạy trên console tương ứng và dán kết quả gồm cả prompt đầu và cuối. Assistant kiểm tra hostname, model, build và scope, rồi đối chiếu Child SA, bộ đếm RX/TX, peer, Phase 2, route blackhole và policy. Hai tra cứu RIB dùng IP WAN và IP gateway LAN của đầu bên kia. Nhắn lại **“Kiểm tra VPN”** để lấy nhóm lệnh của đầu chưa đọc.

Nhắn **“VPN HQ-BR đã lên chưa?”** để xem hai bản đọc gần nhất của thiết kế. Nếu summary ghi Child SA 1/1 nhưng route tới LAN chọn Null, Assistant báo cả hai dữ kiện để khoanh vùng. Kết quả hiển thị thời điểm đọc và trạng thái TBD cho đầu còn thiếu bằng chứng. Trình duyệt xử lý dữ liệu console tại chỗ và lưu phần tóm tắt theo bản CLI đang mở. Sau khi sửa cấu hình, đọc lại cả hai đầu để có kết quả theo bản mới. Dùng traffic nghiệp vụ theo đúng chiều policy để xác nhận phiên thực tế. [Fortinet · Ví dụ bộ đếm tunnel](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/50631/sla-link-monitoring-for-dynamic-ipsec-and-ssl-vpn-tunnels) · [Fortinet · Route blackhole trong VPN](https://community.fortinet.com/fortigate-3/using-blackhole-routes-in-site-to-site-ipsec-vpn-94855)

## Palo Alto HA Active/Passive qua chat

Chọn mẫu **Palo Alto HA**. Nhập cùng SKU và release cho hai firewall mới, hostname và IPv4/CIDR MGT từng node, gateway và HA Group ID. Assistant tra cổng và transport theo model. Khi hai MGT cùng subnet, có thể ghi gateway một lần. Với đường HA dùng `/30` nối trực tiếp, nhập IP của node A để tính đầu B. Nếu đã ghi cả hai đầu, Assistant đối chiếu hai IP trước khi sinh CLI. [Palo Alto Networks · HA Links and Backup Links](https://docs.paloaltonetworks.com/ngfw/administration/high-availability/ha-links-and-backup-links)

```text
Cấu hình HA Active/Passive cho hai Palo Alto PA-440 mới PAN-OS 11.2.16-h2. Group ID 7.
Node A PA-A MGT 192.0.2.11/24 gateway 192.0.2.1 priority 100.
Node B PA-B MGT 192.0.2.12/24 priority 110.
HA1 qua MGT. HA1 Backup cổng ethernet1/7 IP 198.51.100.5/30. HA2 cổng ethernet1/8 Ethernet.
DNS 192.0.2.53. NTP 192.0.2.123.
Ethernet1/3 IP 10.20.0.1/24 zone TRUST.
```

1. Nhắn **“Xem đấu nối Palo Alto”** để đối chiếu cổng và địa chỉ HA. Xem trước candidate A/B, baseline và mạng ngay khi thiết kế hợp lệ. Trên các release PAN-OS 12.1 dùng Web UI, nhắn **“Xem bảng HA Web UI”** để lấy các thông số của từng node cùng CLI quản trị.
2. Với **VM-Series ESXi/KVM**, nhắn **“Kiểm tra vNIC HA”**. Dán kết quả của hai console theo thứ tự Assistant hỏi. Assistant kiểm tra đúng profile, hai serial riêng và các vNIC đã chọn. Sau khi đối chiếu mapping trên hypervisor, nhắn **“Xác nhận chuẩn bị HA Palo Alto”**. Với firewall vật lý, dùng câu xác nhận này sau khi đối chiếu model, release, MGT và đấu nối.
3. Sau khi validate, commit hai candidate và chờ đồng bộ, nhắn **“Kiểm tra HA Palo Alto”**. Dán kết quả `show high-availability all` trên hai firewall vật lý. Với VM-Series, đưa nhóm lệnh Assistant cung cấp từ từng console. Assistant xác định Active từ bản đọc của cả cặp. [Palo Alto Networks · Configure Active/Passive HA](https://docs.paloaltonetworks.com/ngfw/administration/high-availability/set-up-activepassive-ha/configure-activepassive-ha/configure-activepassive-ha-pan-os)
4. Đối chiếu đường HA, snapshot và candidate rồi nhắn **“Xác nhận Active PA-B”** nếu bản đọc xác định PA-B đang Active. Với candidate mạng trên firewall vật lý, kiểm tra cổng, zone, virtual wire và phụ thuộc trên Active, rồi nhắn **“Xác nhận cổng dữ liệu PA-B đã sẵn sàng”**. Nhắn **“Xuất ZIP”** để lấy các tệp của giai đoạn đã đủ điều kiện. Đọc lại vai trò sau khi failover hoặc mở lại bản nháp.

## Zoning SAN Fibre Channel qua chat

Chọn mẫu **Zoning SAN** trong Assistant hoặc mô tả một switch mới cho Fabric A, hai switch mới cho Fabric A/B độc lập. Với hai switch, khai báo cùng model và firmware theo danh mục, hostname riêng và WWPN của từng đầu nối trên mỗi fabric. Danh mục SAN dùng chung với wizard gồm Cisco MDS, Brocade, Dell Connectrix B-Series, HPE B-series và IBM b-type.

```text
Tạo zoning SAN mới cho hai fabric. Cisco MDS 9148T 9.4(5a).
Fabric A hostname MDS-A VSAN 10 mode Enhanced zoneset PROD_A cổng fc1/1-4.
Fabric B hostname MDS-B VSAN 20 zoneset PROD_B cổng fc1/1-4.
Initiator HBA01 WWPN A 10:00:00:00:00:00:00:01 B 10:00:00:00:00:00:00:02.
Target ARRAY01 WWPN A 50:00:00:00:00:00:00:11 B 50:00:00:00:00:00:00:12.
Zone HBA01 tới ARRAY01 trên cả hai fabric.
```

Với Brocade G610 Fabric OS `9.2.2c1`, dùng dòng như `Fabric A hostname SAN-A cfg PROD_A cổng 0-3`. Nếu cần nhiều cặp, nhắn `Zone HBA01+HBA02 tới ARRAY01+ARRAY02 trên cả hai fabric`. Mặc định Assistant tạo một zone cho mỗi cặp. Báo rõ `theo initiator` khi muốn gom nhiều target trong cùng zone. Khi Assistant hỏi riêng một giá trị, có thể trả lời bằng đúng giá trị đó, ví dụ `20` cho VSAN của Fabric B. [Cisco · Zoning](https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/sw/9x/configuration/fabric/cisco-mds-9000-nx-os-fabric-configuration-guide-9x/configuring_and_managing_zones.html) · [Broadcom · SAN Design and Best Practices](https://docs.broadcom.com/doc/53-1004781#page=57)

1. Chọn **Fabric xem trước** hoặc nhắn **“Xem zoning fabric B”** để xem và sao chép CLI. Khối khai báo xuất hiện khi thông số hợp lệ. Gói ZIP theo từng giai đoạn có checklist và lệnh chỉ đọc.
2. Nhắn **“Kiểm tra fabric A”** để lấy nhóm lệnh preflight. Đối chiếu đúng switch mới, console, mode, firmware và cáp FC/ISL đang rời. Sau đó nhắn **“Xác nhận fabric A đã cô lập”** để phát hành các bước chuẩn bị cổng và zoning theo điều kiện của fabric đó.
3. Sau khi kích hoạt zoneset hoặc cfg, và sau commit nếu dùng Enhanced, nhắn **“Kiểm tra zoning fabric A”**. Dán nhóm kết quả có dòng lệnh và dấu nhắc cuối vào ô đọc console. Assistant đối chiếu zoning active, WWPN và default deny tại chỗ. Nhắn **“Kiểm tra giấy phép fabric A”** để đối chiếu license của các cổng đã chọn.
4. Dùng **“Kiểm tra cổng fabric A”** rồi đối chiếu cổng FC đang tắt, cấu hình F-port và phạm vi fabric. Nhắn **“Xác nhận fabric A đã đối chiếu cổng FC”** để lấy khối mở cổng khi zoning và license đã khớp. Thực hiện tương tự trên Fabric B rồi nhắn **“Xuất ZIP”**. Khi mở lại bản nháp, đối chiếu các bước kiểm tra trên console. [Cisco · Enhanced Zoning](https://www.cisco.com/c/en/us/td/docs/dcn/mds9000/sw/9x/configuration/fabric/cisco-mds-9000-nx-os-fabric-configuration-guide-9x/configuring_and_managing_zones.html) · [Broadcom · Fabric OS Command Reference](https://techdocs.broadcom.com/content/dam/broadcom/techdocs/us/en/pdf/fc-networking/software-fabric-os/fos-92x-command.pdf)

## vPC, VSX và MLAG qua chat

Chọn mẫu **Nexus vPC**, **Aruba VSX** hoặc **Arista MLAG** để dựng hai switch mới cùng SKU và release có trong danh mục. Ghi cổng hai đầu riêng theo node hoặc ghi **“hai đầu”** nếu dùng cùng số cổng. Assistant kiểm tra từng cổng theo model trước khi sinh setup, baseline và cấu hình mạng A/B.

```text
Dựng cặp vPC N9K-C93180YC-FX3 NX-OS 10.4(8)M.
Node A NX-A. Node B NX-B. Domain ID 42.
Peer-link 100 cổng Ethernet1/51-52 hai đầu. Keepalive Ethernet1/47 hai đầu IP A 198.51.100.1/31.
VLAN 20 USERS. VLAN 30 VOICE. Cổng A Ethernet1/1-2 access VLAN 20.
LACP 10 A Ethernet1/11 B Ethernet1/12 trunk native 20 allowed 20+30.
HSRP VLAN 20 A 10.20.0.2/24 B 10.20.0.3/24 VIP 10.20.0.1.
```

Với VSX, khai báo ISL, System MAC và keepalive trực tiếp hoặc OOB. Nếu dùng Active Gateway, khai báo IP hai SVI cùng VIP và MAC ảo. Với MLAG, khai báo peer-link, VLAN điều khiển, địa chỉ `/30` và IP heartbeat OOB từng node. Trên CX6300, đối chiếu profile phần cứng bằng nhóm lệnh chỉ đọc trong checklist.

1. Nhắn **“Xem CLI node B”**, **“Xem baseline node A”** hoặc **“Xem mạng node B”** để xem và sao chép theo node. Dùng **“Xem đấu nối cặp switch”** và **“Xem lệnh đối chiếu cặp switch”** để lấy bảng đấu dây và lệnh kiểm tra.
2. Sau khi đối chiếu thiết bị, cổng và đường dự phòng, nhắn **“Xác nhận chuẩn bị cặp switch”** và **“Xuất ZIP”** để lấy setup từng node.
3. Sau khi ghép cặp, nhắn **“Kiểm tra cặp switch”** rồi dán đúng nhóm kết quả console theo hướng dẫn. Việc đọc console diễn ra trên trình duyệt. Sau khi kiểm tra cặp và các cổng dữ liệu, nhắn **“Xác nhận đã đối chiếu cặp switch”** rồi **“Xuất ZIP”** để lấy baseline và CLI mạng của cả hai node.

## Di trú một số trường đã xác định

Đính kèm `source.cfg` và `destination.cfg`, ghi rõ trường cần chuyển.

```text
Migration
Nguồn C9300-24T 17.15.6 hostname CORE-OLD
Đích C9300-24T 17.15.6 hostname CORE-NEW
Chuyển timeout console
```

Assistant đọc nguồn, kiểm tra adapter tương ứng, tạo delta cho đích và lấy giá trị rollback từ chính đích. Qua hai nền tảng khác nhau, phạm vi hiện có gồm hostname và timeout console/VTY giữa IOS và NX-OS có ngữ nghĩa tương ứng. Việc chuyển routing, policy hoặc toàn bộ cấu hình cần adapter riêng.

## Dữ liệu và mức kiểm chứng

Sau khi nhận delta brownfield, lưu bản trích running-config sau triển khai vào `after.cfg`, đính kèm vào cùng hội thoại và nhắn **Kiểm tra sau thay đổi**. Sau khi hoàn tác, dùng `post-rollback.cfg` và nhắn **Kiểm tra sau rollback**. Có thể thêm hostname vào tên, ví dụ `FW-HQ.after.cfg`. Gói hậu kiểm trả báo cáo chỉ đọc, đối chiếu tất cả trường yêu cầu và baseline đã chấp nhận với giá trị trước hoặc sau theo đúng giai đoạn, kể cả các trường đã đúng ngay từ bản chụp đầu và không cần sinh lệnh. Báo cáo dẫn dòng trong bản trích, ghi tên tệp và SHA-256 của tệp gốc khi trình duyệt hỗ trợ Web Crypto. Các giá trị khớp trong tệp vẫn cần kiểm tra vận hành trên thiết bị.

Khi đã sửa topology qua chat, **Kiểm tra cấu hình này** đọc lại thiết kế đang làm việc, kể cả khi tệp planning đầu tiên vẫn còn đính kèm. Để chủ động thay thiết kế bằng planning đính kèm, dùng **Nạp lại topology từ tệp đính kèm**. Nút gỡ bên cạnh từng tên tệp cho phép thay riêng nguồn đó.

Tệp đính kèm được đọc trên trình duyệt. Lịch sử có thể lưu kết quả biên dịch và thiết kế topology đã được nhận diện. Khi tải lại trang có thể cần đính kèm lại dữ liệu console hoặc hiện trạng. **Kết thúc tác vụ cục bộ** giải phóng tệp khỏi tác vụ hiện tại. Với chat tự do trên bản hosted, thông tin gửi đến provider theo thông báo tại ô nhập. Benchmark và E2E của dự án kiểm tra luồng tạo tệp, không xác minh trạng thái hoặc hành vi của thiết bị thật.

Mẫu eBGP hỗ trợ FG-100F, FG-200F và FG-201G chạy FortiOS 7.6.7 build 3704 với một IPv4 neighbor trực tiếp trong VRF 0. Mẫu OSPFv2 hỗ trợ C9300-24T 17.15.6 với một SVI. Khi đủ thông số hợp lệ, Assistant hiện CLI để xem và sao chép. ZIP nhận tệp CLI sau khi xác nhận phạm vi thiết bị mới. Nếu thiếu IP cục bộ, Assistant có thể dùng lại địa chỉ đã khai báo trong bản nháp standalone đúng hostname, SKU và release khi tìm được đúng một cổng kết nối trực tiếp. Có thể bổ sung qua chat, ví dụ **“Thiết bị mới, trên port9 192.0.2.1/24 VRF 0”** cho eBGP. [Fortinet · Model hỗ trợ FortiOS 7.6.7](https://docs.fortinet.com/document/fortigate/7.6.7/fortios-release-notes/760203/introduction-and-supported-models) · [Fortinet · CLI BGP](https://docs.fortinet.com/document/fortigate/7.6.7/cli-reference/225427711/config-router-bgp)

Trong bản trực tuyến, có thể diễn đạt tự nhiên với các cụm như **“AS phía mình là 64512”**, **“tiến trình số 2 thuộc vùng backbone”** hoặc **“thành viên số 1, dùng cổng port19”**. DeepSeek trích các cụm từ trong yêu cầu. Trình duyệt kiểm tra lại vai trò và giá trị rồi chạy bộ sinh tương ứng. Sau khi xác nhận phạm vi thiết bị mới, nhắn **“Xuất ZIP”** để tải gói. [DeepSeek · Responses API](https://api-docs.deepseek.com/guides/responses_api/)

Với topology dùng baseline dự án, thêm các dòng `Project BANK` và `Baseline FW-A BANK@1` vào bảng. Baseline dùng chung của FGCP được gắn với thành viên đại diện trong thiết kế và xuất theo Primary đã xác minh.

Với Nexus standalone, ví dụ **“N9K-C93180YC-FX3 10.4(3)F hostname LEAF-1, cấu hình VLAN 200 VNI 10200 cho VXLAN.”** sinh phần ánh xạ Layer 2 ở `02-interfaces.cli`. Để thay đổi một cặp trong bản nháp, nhắn **“Đổi VNI của VLAN 200 thành 10201.”** Xác nhận điều kiện triển khai trong bước rà soát để đưa tệp interfaces vào ZIP. Thiết kế fabric gồm NVE, underlay, EVPN và replication cần dữ kiện riêng. [Cisco · Cấu hình VXLAN trên NX-OS 10.4(x)](https://www.cisco.com/c/en/us/td/docs/dcn/nx-os/nexus9000/104x/configuration/vxlan/cisco-nexus-9000-series-nx-os-vxlan-configuration-guide-release-104x/m_configuring_vxlan_93x.html)

## Đối chiếu yêu cầu với CLI của planner

Với thiết bị FortiGate được xác định trong hội thoại trực tuyến, Assistant đối chiếu các giá trị người dùng nêu với bản nháp và với tệp CLI có thể tải xuống. Phạm vi gồm timeout và TLS quản trị, múi giờ, DNS chính/phụ và giao thức DNS, NTP chính/phụ, server/port/format của Syslog TLS, địa chỉ và serial FortiAnalyzer. Khi planner bỏ giá trị hoặc hoán đổi vai trò mà câu giao việc xác định rõ, Assistant dùng giá trị người dùng đã giao rồi đọc lại kết quả. Khi thiếu bằng chứng, nó nêu trường cần làm rõ. Bước đối chiếu CLI xác nhận nội dung gói, còn việc nhận log, đồng bộ NTP hoặc kết nối với collector cần bằng chứng vận hành riêng.

## Giao việc theo dịch vụ cho một chi nhánh mới

Mở **Mẫu chi nhánh, HA, WAN và baseline dự án → Chi nhánh · VLAN và policy** để xem ví dụ Catalyst nối với FortiGate. Khi đã có topology hoặc vừa đính kèm bảng planning, có thể thêm VLAN, cấu hình cổng người dùng, gateway và luồng dịch vụ trong một tin nhắn.

> Thêm VLAN 230 tên CAMERA từ CORE-A đến FW-A, cổng access Gi1/0/10 trên CORE-A, gateway 10.23.0.1/24 trên FW-A, chỉ cho phép HTTPS tới máy chủ 198.51.100.25

Ví dụ dùng topology CORE-A/FW-A ở phần trên, trong đó FW-A có IP 198.51.100.1/24 trên VLAN đích. Assistant tìm các trunk trên đường đi, kiểm tra cổng theo SKU, sinh VLAN và gateway, rồi xuất policy tới đúng host /32. Nếu VLAN đã có gateway trong planning, chỉ cần nhắn **“Chỉ cho phép HTTPS từ VLAN 230 tới máy chủ 198.51.100.25”**. Để sửa rõ ràng một policy đã chấp nhận, dùng **“Đổi policy VLAN 230 thành SSH tới máy chủ 198.51.100.26”**. Câu **“Gán cổng Gi1/0/12 trên CORE-A vào VLAN 230”** cập nhật riêng cổng access.

Trong manifest có thể dùng `Access CORE-A Gi1/0/10 230` và `PermitOnly FW-A 230 HTTPS 198.51.100.25`. Với bảng planning có header, dùng các cột `Hostname / Access ports / VLAN ID` hoặc `Firewall / Source VLAN / Only service / Server IPv4`. Mỗi VLAN nguồn có một dịch vụ được phép đến một host IPv4 ở VLAN khác, hai subnet kết nối trực tiếp trên cùng FortiGate vật lý standalone FortiOS 7.6.7. Policy dùng ID bằng VLAN nguồn, không NAT. Những flow IPv4 chuyển tiếp còn lại từ VLAN nguồn dựa vào implicit deny trên bảng policy mới. Traffic Layer 2 cùng VLAN, IPv6 và local-in có phạm vi kiểm soát riêng.

ZIP có cấu hình switch, interface firewall, baseline đã chỉ định và thư mục `devices/<hostname>/service/`. Assistant đọc lại các trường gateway, VLAN, địa chỉ nguồn/đích và policy trong CLI FortiOS trước khi xuất. Thực hiện theo `00-Precheck.md` và `03-Implementation.md`. Xác minh gateway hai chiều, bảng policy, object/ID trống và trạng thái cổng trước khi mở lưu lượng. Đối chiếu cả một kết nối được phép lẫn một kết nối cần chặn. Khi có sai khác, cô lập cổng người dùng, hoàn tác policy/object rồi khôi phục interfaces theo backup đúng hostname. [Fortinet, firewall policy cho FortiOS 7.6.7](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/656084/firewall-policy)

Với tác vụ route/policy độc lập, Assistant so cổng policy với route cụ thể nhất trên toàn dải địa chỉ ở cả hai chiều. Khi có mâu thuẫn, có thể sửa đúng một thuộc tính, ví dụ **“Đổi cổng ra của policy 77 thành port11”**. Với yêu cầu một SD-WAN member, Assistant có thể hỏi xác nhận đây là thiết bị mới và IP/CIDR cục bộ rồi sinh riêng zone/member sau khi đối chiếu gateway.

Chạy `npm run build` rồi `npm run test:assessment` để nghiệm thu các yêu cầu qua chat và bản chụp brownfield. Khi Chromium nằm ngoài vị trí mặc định, cung cấp đường dẫn thực thi trong biến `BROWSER_PATH`.
