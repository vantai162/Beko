# Mục tiêu Skew tham khảo

> Đã chốt với domain expert ngày 2026-12-12. Mọi mục dưới đây là quyết định nghiệp vụ. Con số là **tham khảo, không phải SLO**. Nền tảng: [skew-budget](../research/skew-budget.md). Thuật ngữ: [`CONTEXT.md`](../../CONTEXT.md).

- **Đo cái gì**: chỉ **Skew** (render) có mục tiêu. Nó đo bằng code: đồng hồ chung + thời điểm frame lên màn hình (`requestVideoFrameCallback`), log ra, test tự động được. **Perceived Skew** (lệch tại mắt/tai, gồm độ trễ màn hình/loa/tai nghe của từng Viewer) là thuật ngữ và một mục "giới hạn" trong báo cáo, **không có mục tiêu**. Giảm thiểu bằng ba việc rẻ: đọc `outputLatency`, thanh chỉnh lệch thủ công cho Viewer, cảnh báo khi dùng Bluetooth. Lý do: không nên phụ thuộc nặng vào con số mà code không đo được; nhưng thiếu khái niệm này thì Bluetooth làm spoil trong khi dashboard báo Skew = 0.
- **Thống kê**: hai chỉ số. (1) Steady-state: p99 Skew của cặp Viewer xấu nhất, lấy mẫu đều trong lúc phát ổn định. (2) Thời gian hồi phục sau seek, resume, late join, reconnect (số cụ thể do [sync-policy](sync-policy.md) chốt).
- **Hai tầng con số**: một **trần spoil chung** cho mọi chế độ (khoảng 100 ms p99, từ [skew-budget](../research/skew-budget.md); là tham khảo, không phải SLO). Dưới trần, **mỗi cặp (Delivery Mode, Source) có mục tiêu riêng**, vì mỗi approach có trade-off và nguyên lý riêng; con số do issue nghiên cứu của cơ chế đó đề xuất. Chế độ nào không đạt dưới trần thì ghi thẳng vào thẻ pros/cons.
- **Độ trễ đầu-cuối tuỳ chế độ**: không có trần chung. Media File (kể cả Server Stream) chậm bao nhiêu cũng được; pause/seek là lệnh trên mốc thời gian của phim nên buffer dài không làm chậm điều khiển. Với Virtual Browser và Host Screen có **Playout Priority**: Synchronized (Skew trước) hoặc Interactive (độ trễ trước).
  - Mặc định có nút **auto**: tự sang Interactive khi có người thao tác. Host tắt auto để tự chuyển.
  - Khi chuyển chế độ, cả phòng nhảy cóc; UI báo rõ. Có giai đoạn chờ (sang Interactive: bỏ buffer, chờ keyframe mới; sang Synchronized: chờ buffer đầy lại). Mỗi giai đoạn có ghi chú chi tiết dưới loading indicator, kiểu các bước "thinking" của app chat AI.
- **M1–M5 không thành issue nghiên cứu**: cần audio interface, photodiode, người thật; không hợp app thuần code và deadline. Ghi vào báo cáo thành mục **"Giới hạn và hướng mở rộng"** (đo gì, đo bằng cách nào). Thay bằng **đo Skew tự động trong app**: Viewer gửi thời điểm frame lên màn hình, server tính Skew theo cặp; con số tham khảo nằm trong docs, app đo thật và so với nó.
- **Deliverable mới**: tài liệu sống `docs/scenarios.md`, ma trận Source × Delivery Mode × Playout Priority với pros/cons, mục tiêu Skew, độ trễ, giới hạn. Đây là giá trị cốt lõi thứ hai của dự án (sau đồng bộ); thẻ pros/cons trên UI và báo cáo lấy nội dung từ đây.

## Câu hỏi ban đầu

Không có khách hàng nên đây **không phải cam kết hay SLO**. Đây là một con số mục tiêu do nhóm tự đưa ra, có lý lẽ dựa trên [skew-budget](../research/skew-budget.md), dùng làm **yếu tố tham khảo** cho các quyết định sau (ngưỡng Sync Policy, mức buffer, thiết kế đo đạc), không phải ràng buộc cứng. Chốt cùng domain expert:

- Con số Skew mục tiêu (và percentile) cho từng Delivery Mode, kèm lý lẽ dẫn từ research.
- Phạm vi của con số: phần nhóm kiểm soát (lệch lúc hiển thị frame) với phần ngoài tầm kiểm soát (Bluetooth, loa ngoài, app voice). Phần ngoài tầm kiểm soát xử lý thế nào: tự bù khi đo được, cảnh báo trên UI, thanh chỉnh lệch thủ công cho Viewer.
- Độ trễ đầu-cuối tối đa chấp nhận để đổi lấy Skew thấp.
- Các phép đo M1–M5 trong research thành issue nghiên cứu nào trên backlog; con số được xem lại khi có số đo thật.
