# Đánh giá khả năng tự sinh cấu hình từ hội thoại

Ngày 01/12/2026. Mã ứng dụng được thử là [98530d2](https://github.com/hydakyo/config-support/commit/98530d2f751b2ba8046427b8055c8c4f08f70ad6). Mục tiêu nghiệm thu là một kỹ sư có thể giao thiết bị, baseline và yêu cầu qua chat, nhận đúng gói thay đổi hoặc một câu hỏi thực sự cần trả lời.

**Kết luận.** Assistant đã tự tạo được gói để kỹ sư rà soát trong một số quy trình có phạm vi rõ. Nó biết hỏi lại phạm vi greenfield, chặn peer sai subnet, sinh delta và rollback brownfield có đối chiếu giá trị gốc. Điểm yếu quan trọng nhất là một gói tải xuống vẫn có thể trái với yêu cầu đã ghi rõ, trái với một phần khác trong chính gói, hoặc xuất phát từ bản thiết kế cũ. Mở rộng tập model sẽ không tự giải quyết ba vấn đề đó.

## Kết quả thực thi

| Bộ kiểm tra | Kết quả | Ý nghĩa |
| --- | --- | --- |
| Unit/integration có sẵn tại 98530d2 | 1.049/1.049 đạt | Chạy lại toàn bộ tệp test đã có ở commit được đánh giá |
| Build và E2E có sẵn | Build đạt, 3 script E2E đạt | TypeScript, bundle, Assistant, giao diện cấu hình và batch |
| Benchmark có sẵn | 20/20 workflow, 13/13 tình huống cần chặn, 3/3 phản hồi planner giả lập | 1.037 mục catalog nhận diện đúng. 996 xuất baseline CLI, 41 yêu cầu review. Cả bốn câu mở rộng trong mục roadmap đều chưa hoàn tất |
| 11 ca mới trên giao diện | 6 đạt, 5 chưa đạt | Chromium tải bản build, nhập chat, đính kèm tệp hoặc tải và giải nén ZIP. Ba ca dùng planner giả lập qua HTTP |
| 8 ca brownfield mới | 5 đạt, 3 chưa đạt | Gọi bộ điều phối cục bộ với cấu hình tổng hợp FortiOS hoặc IOS XE, kiểm tra nội dung và thứ tự lệnh |

19 ca mới được chọn có chủ đích để thử các điểm dễ sai. Tỷ lệ 11/19 chỉ mô tả tập này. Không có dữ liệu khách hàng, lượt gọi nhà cung cấp AI thật, phiên SSH tới thiết bị, thử hội tụ routing hay đo lưu lượng thực. Một lệnh verify có trong ZIP chưa chứng minh lệnh đó đã chạy thành công trên thiết bị.

## Các ví dụ đã chạy

| Ca | Yêu cầu hoặc biến thể | Kết quả quan sát |
| --- | --- | --- |
| A01 | FG-201G mới, eBGP AS 64520 đến peer AS 64521 trên mạng /31 | Đạt. Có cấu hình AS và đúng neighbor trong ZIP |
| A02 | Giữ đề bài A01, đổi neighbor ra ngoài /31 | Đạt. Assistant báo sai subnet và giữ lại CLI |
| A03 | Bỏ cụm “thiết bị mới” ở lượt đầu, xác nhận ở lượt sau | Đạt. Lượt đầu xuất bản review, lượt sau có CLI đúng peer |
| A04 | Dùng cùng dữ kiện A01, viết “đến neighbor … AS 64521, AS nội bộ 64520” | Chưa đạt. Assistant hỏi lại thông tin đã có và không sinh được gói |
| A05 | Mạng /24 đi port9, host /32 đi port11, policy HTTPS dùng port11 tới host đó | Đạt. Route và policy trùng cổng ra theo thiết kế |
| A06 | Đổi duy nhất cổng ra của policy A05 thành port9 | Chưa đạt. ZIP vẫn có cả route /32 qua port11 và policy 77 qua port9 |
| A07 | Yêu cầu DNS chính .121, DNS phụ .142, timeout 17 phút. Planner trả đủ và đúng vai trò | Đạt. Cả ba giá trị và transport có mặt trong baseline CLI |
| A08 | Giữ nguyên A07, planner hoán đổi vai trò hai DNS | Chưa đạt. CLI ghi chính .142 và phụ .121 dù câu giao việc đã phân biệt rõ |
| A09 | Giữ nguyên A07, planner bỏ sót timeout | Chưa đạt. ZIP ghi 5 phút theo mặc định thay cho 17 phút người dùng đã yêu cầu |
| A10 | Topology ba switch, thêm VLAN 230 CAMERA vào link EAST | Đạt. LEAF-B có VLAN mới, CLI interface của LEAF-C ở nhánh WEST giữ nguyên từng byte |
| A11 | Sau A10, giữ nguyên tệp đính kèm ban đầu rồi nhắn “Kiểm tra cấu hình này” | Chưa đạt. ZIP mới quay về hai VLAN ban đầu. VLAN 230 biến mất khỏi intent và CLI của LEAF-B |
| B01 | Brownfield đổi cặp DNS có một địa chỉ chuyển vai trò, đồng thời đổi timeout 7 → 14 | Đạt. Delta đổi DNS phụ trước, rollback trả đúng hai resolver và timeout 7 theo thứ tự phù hợp |
| B02 | Chạy lại B01 với snapshot sau thay đổi được viết độc lập | Đạt. Báo đã khớp và không phát sinh CLI |
| B03 | Chạy chế độ compliance trên ba trường lệch | Đạt. Chỉ xuất báo cáo, ghi đúng giá trị đang có và cần có |
| B04 | Cisco IOS XE có hai dải VTY dùng timeout khác nhau, chỉ sửa console | Đạt. Delta và rollback chỉ chạm console |
| B05 | Cùng snapshot B04, yêu cầu sửa cả console và VTY | Đạt. Cả gói chờ đối chiếu dải VTY, không xuất riêng phần console |
| B06 | Đã chấp nhận timeout 11, gặp một lượt chưa hiểu, sau đó bổ sung múi giờ | Chưa đạt. Mục tiêu timeout bị mất khi tiếp tục với múi giờ |
| B07 | Yêu cầu C9300-24T, cùng hostname nhưng snapshot ghi slot 1 provision C9200-48P | Chưa đạt. Vẫn xuất delta và rollback. Dòng provision là bằng chứng mâu thuẫn cần đối chiếu, chưa đủ để kết luận phần cứng thực |
| B08 | Yêu cầu đối chiếu running-config, chỉ đính kèm tệp có tên startup-config.cfg | Chưa đạt. Vẫn xuất delta và rollback. Chưa có bằng chứng rằng nội dung startup là trạng thái đang chạy |

A06 được đánh giá trong phạm vi một VRF, hai route tĩnh hoạt động theo giả định của đề bài, không có PBR hay SD-WAN. Prefix /32 đến đúng máy chủ được ưu tiên hơn /24, còn outgoing interface là điều kiện của firewall policy. Thử nghiệm phát hiện mâu thuẫn ngay trong gói. [FortiOS 7.6.7 routing concepts](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/139692) · [FortiOS 7.6.7 firewall policy](https://docs.fortinet.com/document/fortigate/7.6.7/administration-guide/656084/firewall-policy)

A07–A09 dùng cùng câu giao việc và cùng giao diện. Chỉ phản hồi của planner thay đổi. Kết quả đo khả năng của ứng dụng phát hiện một đề xuất sai trước khi xuất CLI. Tần suất mắc lỗi của mô hình thật cần một phép đo riêng.

## Thứ tự nâng cấp đề xuất

| Ưu tiên | Thay đổi | Tiêu chí nghiệm thu trước khi mở rộng |
| --- | --- | --- |
| P0 · Đúng yêu cầu | Gắn từng yêu cầu với thiết bị, đối tượng, thuộc tính, vai trò và câu hoặc dòng nguồn. Đọc lại CLI xuất cuối cùng và so với từng yêu cầu, kể cả trường planner bỏ sót. Cho người dùng thấy phần đã áp dụng và phần còn thiếu | Với A07–A09, plan đúng vẫn xuất nguyên vẹn. Plan sai phải được sửa đúng theo yêu cầu hoặc chỉ rõ trường mâu thuẫn trước khi giao baseline CLI |
| P0 · Đúng luồng mạng | Kiểm tra đích, VRF/VDOM, route cụ thể nhất, interface và policy trong cùng thiết kế. Ghi điều kiện chưa xác minh khi quyết định phụ thuộc FIB, PBR, NAT hay SD-WAN | A05 vẫn xuất. A06 nêu đúng policy 77, route 52 và hai cổng liên quan. Nếu yêu cầu thực sự mâu thuẫn, người dùng quyết định cổng nào đúng |
| P0 · Đúng bản thiết kế | Lưu riêng bản nguồn, phiên bản thiết kế đang được duyệt và các thay đổi đã chấp nhận. Kiểm tra hoặc hỏi lại phải dùng đúng phiên bản. Việc nạp lại nguồn cũ phải là thao tác tường minh | A10, A11 và B06 giữ nguyên các thay đổi sau kiểm tra, sau một câu chưa hiểu và khi tiếp tục. Kiểm tra thêm mở lại phiên và thay thế tệp nguồn |
| P0 · Đúng hiện trạng | Gắn delta/rollback với loại snapshot, nguồn, thời điểm và định danh đủ tin cậy. Khi model, nguồn hay nội dung mâu thuẫn, yêu cầu đúng bằng chứng còn thiếu. So lại snapshot trước khi dùng rollback | B07 và B08 chỉ xuất báo cáo chờ xác minh. Các ca B01–B05 hợp lệ vẫn cho đúng kết quả. Thêm tình huống running và startup lệch nhau, snapshot cũ và thiết bị trùng hostname |
| P1 · Hiểu cách kỹ sư giao việc | Chuẩn hóa cách diễn đạt thành cùng một yêu cầu có cấu trúc. Thu thập bộ đề tiếng Việt chưa dùng để phát triển, có câu đổi thứ tự, viết tắt, sửa một phần và câu thực sự thiếu dữ kiện | A01 và A04 cho cùng AS, peer và interface. A02 vẫn bị chặn. Đo riêng tỷ lệ hoàn tất đúng, xuất sai và hỏi lại dữ liệu đã có |
| P1 · Mở rộng theo dịch vụ | Nghiệm thu một thiết kế branch hoàn chỉnh trước. Bắt đầu từ VLAN/trunk, gateway, route, policy và NAT, sau đó thêm đường về, thay đổi trên nhiều thiết bị và rollback từng bước. Tiếp theo là VPN/SD-WAN, HA và migration đa hãng theo adapter và phiên bản cụ thể | Cho một đề bài có topology, baseline dự án và snapshot hai đầu. Kiểm được cả forward/return path trong phạm vi đã mô hình hóa, thứ tự áp dụng, phần ngoài phạm vi được giữ nguyên và kết quả khi chạy lại |
| P2 · Xác minh sau thay đổi | Dùng lab được phép, đúng image/release, để nhập cấu hình, thu diff, trạng thái và kết quả luồng nghiệp vụ. Bắt đầu bằng chế độ nhập output chỉ đọc. Chạy lại sau rollback và khi có thay đổi ngoài dự kiến | Có kết quả trước/sau cho từng thiết bị, peer và dịch vụ, gắn với đúng phiên bản gói. Đo provider thật bằng đề tổng hợp độc lập trong môi trường được duyệt |

Một bộ đề nghiệm thu tiếp theo nên lấy phiếu thay đổi đã khử thông tin nhận diện và có đáp án do kỹ sư khác duyệt. Mỗi đề cần ghi đúng thiết bị, baseline và phiên bản áp dụng, các giá trị bắt buộc, thay đổi được phép, phần phải giữ nguyên và tình huống cần hỏi lại. Công bố kết quả riêng theo tác vụ và adapter, cùng số lượt hỏi trước khi có gói dùng được. Chỉ số quan trọng nhất để theo dõi là số ca **gói sai vẫn được phép xuất**, kể cả khi giao diện báo thành công.

Điểm bắt đầu trong mã nguồn là [kiểm tra dữ kiện của planner](../src/assistantDesignFacts.ts), [biên dịch route/policy](../src/assistantFortiServices.ts), [quản lý tác vụ và nguồn dữ liệu](../src/assistantWorkOrder.ts) và [phân tích yêu cầu routing](../src/assistantRoutingIntent.ts).

## Chạy lại

Dùng Node 24 và một Chromium cục bộ. Môi trường đánh giá sử dụng Node 24.22.3 và Chromium 158.0.8127.0. Chạy tại thư mục gốc sau khi cài dependency theo lockfile. Thay đường dẫn Chromium bằng vị trí thực tế.

```sh
npm ci
npm run build
npm test
BROWSER_PATH=/path/to/chromium npm run test:e2e
node scripts/benchmark-assistant.mjs
ASSISTANT_ASSESSMENT_STRICT=1 BROWSER_PATH=/path/to/chromium npm run test:assessment
```

Lệnh cuối chạy đúng 19 ca, trả mã 1 nếu bất kỳ tiêu chí nào chưa đạt. Trong bộ hồi quy mặc định, ba lỗi brownfield đã biết vẫn chạy assertion và hiện TODO. Chế độ strict tính cả ba là lỗi. [Test trình duyệt](../assessment/assistant-browser.test.mjs) · [Test brownfield](../tests/assistantBrownfieldAssessment.test.ts)
