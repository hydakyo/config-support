# Nghiệm thu Network Config Assistant

Chạy `node scripts/benchmark-assistant.mjs` từ thư mục gốc bằng Node 24. Runner dùng dữ liệu tổng hợp, gọi cùng bộ điều phối và bộ sinh mà giao diện sử dụng. Kết quả JSON trả mã thoát 1 khi một ca hồi quy sai. Mục `roadmap` ghi riêng các yêu cầu vượt phạm vi đã nghiệm thu và giữ nguyên toàn bộ mẫu số khi sản phẩm mở rộng.

## Kết quả trên bộ dữ liệu đi kèm

| Phép đo | Kết quả | Điều kiện để tính đạt |
| --- | ---: | --- |
| Nhận diện SKU và release | 1.038/1.038 | Khớp đồng thời vendor, SKU, firmware, build và revision của từng mục catalog |
| Tạo baseline theo từng release | 997 xuất CLI, 41 chờ xác nhận, 0 lỗi khác | CLI chứa đúng hostname hoặc đúng cổng kiểm soát của 41 FortiSwitch standalone cần đối chiếu hiện trạng |
| Trường thiết kế của adapter xuất hiện trong ngữ cảnh planner | 6.122/6.122 | So với định nghĩa biểu mẫu từng nền tảng và release. Bao gồm 69 tên trường phân biệt |
| Trường baseline FortiOS xuất hiện trong ngữ cảnh planner | 4.720/4.720 | So 16 tên trường mong đợi trên 295 mục FortiOS |
| Trường wizard dành cho người vận hành được giữ ngoài ngữ cảnh chỉnh sửa | 1.355/1.355 | So 13 tên trường dựa trên danh sách kiểm soát cố định độc lập với bộ lọc trong ứng dụng |
| Quy trình cục bộ | 20/20 | Kiểm tra đầu ra cụ thể của từng yêu cầu, gồm CLI, bản thiết kế chờ review hoặc báo cáo |
| Tình huống cần chặn | 13/13 | Thiếu hoặc sai hiện trạng, SKU mơ hồ, yêu cầu ghép có phần chưa hỗ trợ, đường truyền sai hoặc giá trị nhạy cảm |
| Phản hồi planner giả lập | 3/3 | Chuẩn hóa cách ghi cổng và netmask có căn cứ, chặn cổng hoặc IP do planner tự thêm |
| Hoàn tất sau khi bổ sung đúng dữ kiện còn thiếu | 3/3 | OSPF, eBGP và một SD-WAN member được biên dịch sau lượt trả lời xác định phạm vi hoặc địa chỉ cục bộ |
| Các yêu cầu mở rộng viết tự do ở lượt đầu | 2/4 có CLI xem trước, 0/4 xuất CLI | OSPF trên Catalyst và VLAN–VNI trên Nexus hiện CLI ngay, chờ xác nhận để xuất. Các câu eBGP và SD-WAN trong bộ đo thiếu thông số cục bộ |

Trong 20 ca quy trình cục bộ, ca access/trunk và LACP đối chiếu preview, ca VPN IKEv2 đối chiếu template, ca compliance đối chiếu báo cáo và ca idempotence xác nhận bộ sinh bỏ qua thay đổi khi giá trị đã khớp. Các ca còn lại kiểm tra baseline, route/firewall policy/SNAT, OSPFv2 trên SVI và phiên eBGP kết nối trực tiếp, SD-WAN có khai báo ưu tiên đầy đủ, rollback từ As-is, baseline dự án lưu theo phiên bản, di trú timeout console có ánh xạ dòng nguồn và đích, giao việc một câu có baseline lưu sẵn và hai đầu của trunk khác hãng. Dữ liệu mẫu số nhỏ và dùng cách diễn đạt đã biết. Kết quả riêng cho bốn câu mở rộng giúp theo dõi khoảng cách với giao việc bằng tiếng Việt tự do.

## Phạm vi của phép đo wizard

Kiểm tra ngữ cảnh đọc trực tiếp từng `fieldsForDevice` hoặc `fields` và so với catalog candidate mà planner nhận cho đúng firmware. Số trường đo được thể hiện khả năng truyền dữ liệu thiết kế. Nghiệm thu từng chức năng wizard từ hội thoại đến CLI còn cần kịch bản riêng cho các tổ hợp trường, topology, parser console và các bước review thiết bị. Phép đo này chưa chứng minh mục tiêu 100% chức năng wizard.

Các trường dành cho người vận hành gồm `auditSyslog`, `azureNicReviewed`, `defaults`, `dhcpDownloads`, `factoryReviewed`, `routingIntent`, `sanActiveA`, `sanActiveB`, `sanIsolatedA`, `sanIsolatedB`, `ssh`, `vwireConfirmed` và `ztp`. Một số trường biểu đạt ý định có tác động vận hành, ví dụ tắt ZTP. Một số trường xác nhận điều kiện tiên quyết, ví dụ fabric cô lập hoặc nội dung cần xóa. Dữ liệu trong bộ benchmark để trống các xác nhận đó.

## Tái lập kết quả

Tệp runner cố định danh sách kịch bản trước khi thực thi, tách tỷ lệ nhận diện catalog, tỷ lệ có file CLI, kết quả workflow, tình huống chặn và phản hồi từ planner giả lập. Khi thêm năng lực, giữ lại ca cũ và bổ sung kịch bản cho đầu ra mới. Dùng `npm test`, `npm run build` và `npm run test:e2e` để kiểm tra thêm các generator, mã biên dịch và thao tác trình duyệt.

Độ ổn định của nhà cung cấp AI với câu hỏi độc lập, độ tương thích trên firmware và tác động khi nạp trên thiết bị thực cần được đo trong môi trường tương ứng. Các mục tiêu 95% yêu cầu thực tế và 100% truy vết toàn bộ CLI vẫn cần tập nghiệm thu độc lập với thiết kế của runner.

[Đánh giá trên commit 98530d2](assistant-assessment-98530d2.md) bổ sung 19 ca kiểm tra từ hội thoại đến ZIP và từ snapshot đến delta/rollback, kèm đầu vào, kết quả và lệnh chạy lại.

Bộ nghiệm thu hiện tại có 57 ca. Các ca bổ sung kiểm tra preview FortiGate HA ở lượt đầu, tạo dịch vụ chi nhánh, bổ sung dữ kiện SD-WAN, sửa cổng ra policy, cấu hình Catalyst StackWise bằng một câu, giữ đúng cổng peer-link/keepalive trên hai node Nexus vPC, xem trước CLI OSPF hoặc VLAN–VNI khi ZIP đang chờ xác nhận và khôi phục yêu cầu của thiết bị trước theo hostname sau khi tải lại trang. Ca eBGP kiểm tra từ câu giao việc viết tự do qua phản hồi DeepSeek mô phỏng đến xem trước, xác nhận phạm vi và xuất ZIP bằng chat. Ca FG-200F kiểm tra phản hồi DeepSeek mô phỏng, đúng 20 VLAN, ngoại lệ IP, CLI hai node và sao chép cấu hình chung. Ca cấu hình hàng loạt kiểm tra đủ 100 switch từ một câu giao việc, xem CLI theo hostname, ghi nhận điều kiện xuất xưởng và đối chiếu ZIP. Ca topology nhiều thiết bị đối chiếu CLI từng hostname và bảng đấu nối trước và sau xác nhận. Ca WAN chi nhánh kiểm tra từ câu giao việc qua DeepSeek mô phỏng đến CLI switch, WAN, default route, SNAT và đổi next-hop trước khi xuất. Ca hội thoại topology kiểm tra tạm chuyển sang thiết bị khác, tải lại trang, tiếp tục bằng hostname và điền firmware, native VLAN, gateway qua các câu trả lời ngắn.

Ca chi nhánh FGCP dùng hai FG-200F và một Catalyst 1000. Ca này sao chép CLI từng node, đối chiếu hai port-channel riêng, từng cặp cáp và IP WAN dùng chung, rồi sửa next-hop qua chat. ZIP chỉ phát hành phần dùng chung theo Primary đọc được. Tệp dọn tháo `port1` và `port2` khỏi switch LAN, giữ `port3` và DHCP còn phục vụ switch. Khi kết quả mới cho thấy cụm mất đồng bộ, Assistant khóa lại thao tác tải ZIP trong hội thoại. Ca sửa topology kiểm tra ba thao tác trong cùng lượt chat, đối chiếu cấu hình switch và bảng đấu nối trước sau, rồi giữ bản nháp khi phản hồi mô phỏng bỏ sót một thao tác. Ca Worker đối chiếu payload phía DeepSeek và kiểm tra chặn một dòng CLI ở chế độ sửa. Ca sửa tiếp topology kiểm tra lúc có hai default route, chuyển cuộc trò chuyện, tải lại trang, chọn firewall rồi điền next-hop. Ca này đối chiếu ZIP của đúng firewall và xác nhận các câu trả lời ngắn được xử lý tại chỗ. Chạy `npm run build` rồi `npm run test:assessment` với Chromium cục bộ.

Kiểm thử topology đối chiếu một cấu hình LACP mẫu trên 11 bộ sinh switch độc lập. Mẫu chat FortiGate HA qua LACP mở rộng 20 VLAN, kiểm tra ngoại lệ IP và giữ thứ tự cặp cổng trong bảng cáp.

Ca chi nhánh FGCP nhận câu nói VLAN trước hai đầu LACP và đi từ yêu cầu tự do đến ZIP. Kiểm thử riêng mô phỏng lần đọc đầu chưa phân tích được link, sau đó đối chiếu lần đọc lại với đúng yêu cầu gốc. Các ca sai kiểm tra đầu cáp nằm ngoài câu, thiếu native VLAN, trích dẫn chồng lên nhau và STP bị bỏ sót. Ca tiếp tục hội thoại xác nhận có thể bổ sung firmware bằng một câu ngắn sau khi đã nhận diện link.

Ca SD-WAN chính/dự phòng dùng phản hồi DeepSeek mô phỏng để nhận hai đường ISP, hỏi đúng member còn thiếu IP và tạo CLI xem trước sau câu trả lời ngắn. ZIP sau xác nhận được đối chiếu thứ tự ưu tiên, hai đích ping, default route theo zone và trình tự rollback.

Ca FGCP kết hợp SD-WAN kiểm tra hai FG-200F nối LACP tới Catalyst 1000. Assistant nhận yêu cầu qua phản hồi DeepSeek mô phỏng, cho sao chép CLI dùng chung ngay từ preview và chỉ đưa phần SD-WAN cùng policy NAT vào ZIP của Primary đã xác minh. Kiểm thử đối chiếu phần sao chép với tệp trong ZIP, hai đích ping, route theo zone, policy đã sửa qua chat và thứ tự rollback.

Ca sửa SD-WAN giữ yêu cầu qua lần tải lại trang. Sau khi gateway đầu tiên sai subnet, Assistant hỏi lại đúng cổng và giữ hai đích ping đã nhận. ZIP đối chiếu gateway, thứ tự cổng, zone, default route và policy sau sửa. Kiểm thử ghi nhận chỉ lượt diễn giải ban đầu gọi planner mô phỏng và nội dung planning được giữ tại trình duyệt.

Ca sửa topology với câu đặt hostname, giá trị và đối tượng theo thứ tự tự do mô phỏng lần đọc lại của DeepSeek rồi đối chiếu gateway, thứ tự WAN, zone và đích policy trong một ZIP. Các ca kiểm tra lỗi đối chiếu giá trị lấy từ câu khác, trích dẫn chồng lấn, thao tác bị phủ định và điều kiện bị bỏ sót.

Ca tạo topology từ câu viết tự do đối chiếu switch Arista, WAN FortiGate, default route và policy. Assistant giữ bản nháp qua lần tải lại trang, hỏi đúng policy thiếu NAT, nhận câu trả lời ngắn tại trình duyệt và sinh ZIP sau khi xác nhận điều kiện. Ca FGCP qua LACP cũng kiểm tra khai báo SD-WAN có đường dự phòng được viết trước đường chính.

Ca truy vấn lưu lượng đối chiếu route, policy và SNAT từ cửa sổ chat với CLI đã sinh. Ca FGCP kiểm tra câu hỏi qua hostname node B trước khi xác minh Primary. Ca standalone kiểm tra hội thoại hỏi dịch vụ qua lần tải lại, ZIP giữ nguyên sau truy vấn, và kết quả phân tích cập nhật sau khi sửa đích policy.

Ca hội thoại lưu lượng đưa IP đích lên đầu câu và đối chiếu phản hồi DeepSeek mô phỏng với từng cụm gốc. Ca này tải lại cuộc trò chuyện, mô phỏng mất WAN chính, kiểm tra SNAT của member dự phòng và hỏi lại bằng dịch vụ DNS. Kiểm thử từ chối IPv4 không có trong câu, đối chiếu ZIP trước và sau, và xác nhận Worker chỉ gửi một tin nhắn tới DeepSeek.

Ca đối chiếu sau triển khai kiểm tra transcript standalone và cụm FGCP từ đúng console, quy tắc NAT lệch và WAN được đọc ở trạng thái `dead`. Ca FGCP từ chối chứng cứ cụm mất đồng bộ. Kiểm thử đối chiếu nội dung ZIP và xác nhận chat chỉ lưu báo cáo sau lần tải lại.

Ca sửa sau hậu kiểm đối chiếu CLI và rollback của gateway, thứ tự WAN và SNAT với giá trị đã đọc. Trình duyệt tải lại cuộc trò chuyện, sinh gói sửa, tải ZIP và quay lại gói thiết kế cũ. Kiểm thử riêng giữ lệnh sửa khi dữ kiện hợp lệ và yêu cầu đọc lại khi phiên bản thiết kế thay đổi, next-hop sai subnet, chế độ IP pool chưa rõ hoặc cổng vào policy lệch.

Ca Catalyst đọc kết quả C1000 có LACP trong topology hai switch. Sau lần tải lại cuộc trò chuyện, Assistant sinh đúng CLI đổi access VLAN trên cổng vật lý và allowed VLAN trên Port-channel. Ca này đối chiếu ZIP và rollback, kiểm tra console sai hostname và giữ gói thiết kế. Ca unit đối chiếu thêm C9200, C9300, giá trị `all`, native VLAN, member thiếu nhất quán và SVI có thể mất kết nối.

Ca đọc sơ đồ dán PNG vào chat, đối chiếu bản đọc DeepSeek mô phỏng, sửa IP quản trị rồi bổ sung firmware sau khi tải lại trang. ZIP được so với đúng hai Port-channel, native VLAN, IP đã sửa và cổng trong bảng đấu nối. Kiểm thử Worker kiểm tra quyền truy cập, giới hạn ảnh và định dạng yêu cầu một ảnh gửi tới DeepSeek.

Ca VPN hai đầu đưa một yêu cầu qua DeepSeek mô phỏng, tải lại khi còn thiếu gateway, trả lời địa chỉ và xem Phase 1 theo hostname. Sau xác nhận cổng, kiểm thử đối chiếu selector đảo chiều, route underlay, blackhole, policy theo chiều khởi tạo và rollback trong ZIP. Ca này kiểm tra luồng HTTPS được đổi sang DNS qua một câu tiếp theo. Ứng dụng chặn chuỗi khóa mẫu trước khi thêm tin nhắn hoặc gọi DeepSeek.

Ca hậu kiểm VPN đọc hai transcript riêng, từ chối nhầm console, tiếp tục sau tải lại trang và báo Child SA 1/1 cùng route Null và policy lệch. Khi hỏi lại qua chat, nội dung lấy từ bản đọc đã lưu trên trình duyệt. Kiểm thử đối chiếu ZIP thiết kế trước và sau hậu kiểm, rồi đổi policy để xác nhận bản đọc cũ hết hiệu lực với thiết kế mới.

Ca SAN MDS khôi phục yêu cầu thiếu VSAN sau tải lại trang, xem riêng WWPN Fabric B và đối chiếu ZIP theo giai đoạn. Ca này phát hiện dán nhầm console, chạy xác minh Enhanced Zoning và license tại chỗ, rồi kiểm tra lệnh mở FC chỉ được xuất cho Fabric A đã đủ điều kiện. Ca Fabric OS dùng trích dẫn DeepSeek mô phỏng để sinh alias và cfg đúng mỗi fabric, sau đó xác nhận cô lập riêng Fabric B. Kiểm thử đơn vị đối chiếu thêm Dell, HPE, IBM, WWPN trùng, trích dẫn thiếu dữ kiện và thu hồi xác nhận của fabric khi chỉnh WWPN.

Ca Palo Alto PA-440 đi từ trích dẫn DeepSeek mô phỏng đến bổ sung địa chỉ HA1 Backup bằng một câu trả lời ngắn. Hai candidate và CLI mạng hiện trước xác nhận. Ca này đối chiếu ZIP khi đọc được PA-B là Active, sau khi kiểm tra cổng dữ liệu và khi bản đọc mới báo mất đồng bộ. Ca VM-Series đọc lần lượt hai console để đối chiếu vNIC, từ chối bản đọc lặp serial và kiểm tra baseline theo Active sau khi ghép cặp. Kiểm thử Worker xác nhận ngữ cảnh trích dẫn giữ lại ở đúng lượt và console HA đọc tại chỗ.

Ba ca vPC, VSX và MLAG kiểm tra CLI từng node, ZIP theo giai đoạn, từ chối kết quả console sai và giữ trạng thái xác nhận sau khi tải lại. Ca vPC bổ sung cổng node B bằng một câu trả lời ngắn. Ca VSX dùng trích dẫn DeepSeek mô phỏng để dựng cặp và sinh Active Gateway. Ca MLAG so khớp member peer-link, heartbeat và CLI LACP hai đầu.

Kiểm thử `assistantTopology.test.ts` đối chiếu 1.038 release với hàm tra cứu catalog của Worker. Các kịch bản vPC, VSX, PAN-OS VM HA, StackWise, FortiLink và VLAN–VNI kiểm tra dữ liệu thiết kế đến CLI xem trước. Kiểm thử Worker mô phỏng nhiều vòng Responses API để đối chiếu cặp mã tra cứu và kết quả, giới hạn số vòng và xác nhận quyền truy cập.
