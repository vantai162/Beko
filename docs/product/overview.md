# Tổng quan sản phẩm

> Đọc tài liệu này đầu tiên. Nó tóm tắt Beko là gì, các quyết định nền tảng, các nguyên tắc dùng để tự trả lời câu hỏi,
> và chỉ tới tài liệu chi tiết. Thuật ngữ: [`CONTEXT.md`](../../CONTEXT.md) (luôn dùng đúng thuật ngữ đó).

## Beko là gì

Watch party tự host cho nhóm nhỏ (4–5 người). Bài toán lõi là **Synchronized Playout**: mọi Viewer thấy cùng một frame
cùng lúc để phản ứng của người này (hét, giật mình qua Discord/Meet/Teams) không spoil cảnh đó cho người khác.
Voice/text chat nằm ở nền tảng khác.

Đây là đồ án môn học nặng nghiên cứu. Có hai giá trị cốt lõi:

1. Đồng bộ: Skew thấp, đo được bằng code, so với nhóm đối chứng.
2. `docs/scenarios.md`: ma trận mọi kịch bản Source × Delivery Mode × Playout Priority với pros/cons, mục tiêu Skew,
   độ trễ, giới hạn, mọi con số có nguồn hoặc đo được.

## Quyết định nền tảng

- **Source** theo thứ tự ưu tiên: Media File → External URL → Virtual Browser → Host Screen (cuối cùng vì Host luôn
  đi trước Viewer).
- **Delivery Mode**: Client Playback (kiểu Jellyfin SyncPlay) và Server Stream (SFU + Synchronized Playout). Chỉ Media
  File cho Host chọn; UI hiện pros/cons từng lựa chọn.
- **Kiến trúc**: media server tự viết bằng **Go + Pion** (SFU tối ưu cho phòng nhỏ và cho độ trễ *bằng nhau*, không
  phải *nhỏ nhất*; tham khảo LiveKit, Neko, được học/bê code nếu hiểu và nghiên cứu được); coordinator **C# /
  ASP.NET Core**; web client **React**.
- **Triển khai**: chỉ self-host (`docker compose`), qua internet, coturn tuỳ chọn. Không có tài khoản; admin password
  qua env. DB/Redis chưa quyết, phải chứng minh bằng nghiên cứu.
- **Trình duyệt**: chỉ Chrome/Edge desktop. App native Windows/Linux là epic ưu tiên cuối, chỉ đáng cho Viewer có AV
  receiver Atmos/DTS:X ([native-app-audio](../research/native-app-audio.md)).
- **Playback Control**: Host Only / Everyone.
- **Chất lượng**: không dùng ladder cố định; Direct Play / Remux / Transcode kiểu Jellyfin, Variant suy ra từ file gốc.
- **Voice/text chat**: người dùng tự dùng Discord/Meet/Teams; ngân sách Skew tính cả độ trễ voice của các nền tảng đó.

## Nguyên tắc thường trực

Dùng các nguyên tắc này để tự trả lời câu hỏi nghiệp vụ trước khi hỏi domain expert (quy tắc đầy đủ:
[backlog](../process/backlog.md), mục "Khi có câu hỏi").

- **Chất lượng tốt nhất và Skew thấp nhất** là ưu tiên.
- **Research → configurable**: research không chỉ để biết thị trường làm gì, mà để tìm *mọi* phương án rồi biến chúng
  thành tuỳ chọn trong app (chất lượng âm thanh, độ phân giải, frame rate, Delivery Mode...). Bày hết cho người dùng
  chọn, kèm trade-off rõ ràng; khi máy/trình duyệt không kham nổi thì cho mitigation (hạ âm thanh, hình, frame rate).
- **Không con số ảo**: mọi con số có nguồn gốc hoặc đo được bằng code. Con số là lựa chọn UX thì ghi rõ "lựa chọn UX".
  Không dùng phép đo cần thiết bị phần cứng hay người thật; thứ chỉ đo được bằng phần cứng vào "Giới hạn và hướng mở
  rộng" của báo cáo.
- **Host không bao giờ đi trước Viewer**, và không bao giờ ép Viewer lên hay xuống chất lượng.
- **Không ai bị bất ngờ**: thay đổi ảnh hưởng cả phòng được báo cho cả phòng; thứ bị khoá được hiện kèm lý do, không ẩn.
- **Phòng chỉ chờ một Viewer khi Sync Policy là Wait for All**, và luôn có hạn.
- **Ưu tiên theo mức độ quan trọng**, không theo PoC/deadline; phần lõi (sync) làm kỹ, không "chạy được là được".
- Nghiên cứu kỹ thuật thuần là việc của team, qua issue nghiên cứu (label `research`, không gọi là "Spike"), theo
  [research-issues](../process/research-issues.md).

## Tóm tắt quyết định

Nghiệp vụ (ràng buộc):

- [skew-targets](skew-targets.md): mục tiêu chỉ đặt trên Skew render (đo bằng code); Perceived Skew không có mục tiêu,
  chỉ giảm thiểu; trần spoil chung ~100 ms p99 (tham khảo, không phải SLO) + mục tiêu riêng từng (Delivery Mode,
  Source); Playout Priority cho Virtual Browser/Host Screen; thêm `docs/scenarios.md`.
- [sync-policy](sync-policy.md): giữ 3 Sync Policy, tách Drift Correction khỏi policy; Wait for All có timeout rồi riêng
  người lag sang Degrade then Skip; không pause cả phòng khi late join; tab ẩn → Away (phòng không chờ, hạ hình); Break
  Request (phiếu là tín hiệu, không phải công tắc).
- [quality](quality.md): mỗi Viewer chọn Variant trong Quality Ceiling hai tầng instance/Room; mặc định Auto tốt nhất,
  nhãn là thông số thật, khoá kèm lý do thay vì ẩn; hứa giữ gốc kể cả fps, không giữ được thì nói rõ; Degrade then
  Skip: độ phân giải → fps → âm thanh → Skip; track/phụ đề theo từng Viewer.
- [user-journey](user-journey.md): không tài khoản, admin password để tạo Room; mọi sự kiện báo cả phòng kèm ai làm;
  mọi chờ đợi có ghi chú giai đoạn; mọi thao tác dùng được bằng bàn phím; Room sống qua restart, trống thì pause, lâu
  không ai vào thì hết hạn.

Cách làm việc:

- [research-issues](../process/research-issues.md): khung issue nghiên cứu và acceptance criteria chung.
- [backlog](../process/backlog.md): epic theo mức độ quan trọng, label, template, khi nào hỏi domain expert.

Research đã làm (nền tảng kỹ thuật): xem [`docs/research/`](../research/README.md).

## Phần chưa chốt

Không đem đi hỏi thêm: mỗi mục là một issue nghiên cứu label `needs-proposal`. Team nghiên cứu, tự
chọn một phương án và làm tiếp; domain expert đối chiếu tóm tắt trong PR với implementation và feedback, không chặn tiến độ.

- **Phân quyền chi tiết** (nhóm người được điều khiển, thay vì chỉ Host Only / Everyone): [#44](https://github.com/vantai162/Beko/issues/44).
- **Quyền điều khiển Virtual Browser** (ai cầm chuột/bàn phím, chuyển quyền): [#88](https://github.com/vantai162/Beko/issues/88).
- **Host Screen**: che lợi thế đi trước của Host: [#90](https://github.com/vantai162/Beko/issues/90).
- **Library Media File** và trải nghiệm import: [#58](https://github.com/vantai162/Beko/issues/58).
- **Observability**: hiển thị gì về Skew/độ trễ cho người dùng và báo cáo (đã chốt: Skew đo tự động trong app): [#23](https://github.com/vantai162/Beko/issues/23).
- **Track và phụ đề chi tiết** (nguyên tắc đã chốt ở [quality](quality.md) mục 29–30; còn mở: codec khác nhau theo
  từng track, PGS/VobSub burn-in, ASS với libass WebAssembly, phụ đề file rời, font đính kèm, track forced/commentary): [#59](https://github.com/vantai162/Beko/issues/59).
- **Surround cho Server Stream** (chỉ có đường `multiopus` không chuẩn): [#74](https://github.com/vantai162/Beko/issues/74).
- **Hàng chờ / tập tiếp theo**: [#45](https://github.com/vantai162/Beko/issues/45).

Khi các issue nghiên cứu có kết quả, một service (media server, coordinator, web) có thể cần tài liệu thiết kế riêng.

## Ngoài phạm vi

- **Livestream thường** (kiểu Discord/Meet): họ làm tốt hơn; Beko chỉ làm Synchronized Playout.
- **Voice/text chat trong app**: người dùng tự dùng nền tảng khác.
- **Triển khai multi-tenant SaaS**: chỉ một tài liệu định hướng, không code.
- **Mobile, Safari, Firefox**.
- **Stream game / nội dung realtime tương tác**: không thể đồng bộ bên phát với bên xem.
