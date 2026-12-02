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

Bộ nghiệm thu hiện tại có 37 ca. Các ca bổ sung kiểm tra preview FortiGate HA ở lượt đầu, tạo dịch vụ chi nhánh, bổ sung dữ kiện SD-WAN, sửa cổng ra policy, cấu hình Catalyst StackWise bằng một câu, giữ đúng cổng peer-link/keepalive trên hai node Nexus vPC, xem trước CLI OSPF hoặc VLAN–VNI khi ZIP đang chờ xác nhận và khôi phục yêu cầu của thiết bị trước theo hostname sau khi tải lại trang. Ca eBGP kiểm tra từ câu giao việc viết tự do qua phản hồi DeepSeek mô phỏng đến xem trước, xác nhận phạm vi và xuất ZIP bằng chat. Ca FG-200F kiểm tra phản hồi DeepSeek mô phỏng, đúng 20 VLAN, ngoại lệ IP, CLI hai node và sao chép cấu hình chung. Ca cấu hình hàng loạt kiểm tra đủ 100 switch từ một câu giao việc, xem CLI theo hostname, ghi nhận điều kiện xuất xưởng và đối chiếu ZIP. Ca topology nhiều thiết bị đối chiếu CLI từng hostname và bảng đấu nối trước và sau xác nhận. Ca WAN chi nhánh kiểm tra từ câu giao việc qua DeepSeek mô phỏng đến CLI switch, WAN, default route, SNAT và đổi next-hop trước khi xuất. Ca hội thoại topology kiểm tra tạm chuyển sang thiết bị khác, tải lại trang, tiếp tục bằng hostname và điền firmware, native VLAN, gateway qua các câu trả lời ngắn.

Ca chi nhánh FGCP dùng hai FG-200F và một Catalyst 1000. Ca này sao chép CLI từng node, đối chiếu IP WAN dùng chung và hai đầu cáp, sửa next-hop qua chat rồi xuất ZIP gồm baseline, interfaces, route, policy SNAT và rollback cho Primary đọc được. Khi kết quả mới cho thấy cụm mất đồng bộ, Assistant khóa lại thao tác tải ZIP trong hội thoại. Ca sửa topology kiểm tra ba thao tác trong cùng lượt chat, đối chiếu cấu hình switch và bảng đấu nối trước sau, rồi giữ bản nháp khi phản hồi mô phỏng bỏ sót một thao tác. Ca Worker đối chiếu payload phía DeepSeek và kiểm tra chặn một dòng CLI ở chế độ sửa. Ca sửa tiếp topology kiểm tra lúc có hai default route, chuyển cuộc trò chuyện, tải lại trang, chọn firewall rồi điền next-hop. Ca này đối chiếu ZIP của đúng firewall và xác nhận các câu trả lời ngắn được xử lý tại chỗ. Chạy `npm run build` rồi `npm run test:assessment` với Chromium cục bộ.

Kiểm thử `assistantTopology.test.ts` đối chiếu 1.038 release với hàm tra cứu catalog của Worker. Các kịch bản vPC, VSX, PAN-OS VM HA, StackWise, FortiLink và VLAN–VNI kiểm tra dữ liệu thiết kế đến CLI xem trước. Kiểm thử Worker mô phỏng nhiều vòng Responses API để đối chiếu cặp mã tra cứu và kết quả, giới hạn số vòng và xác nhận quyền truy cập.
