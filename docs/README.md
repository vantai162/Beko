# Tài liệu Beko

Đọc theo thứ tự này trước khi nhận việc (người và agent như nhau):

1. [`CONTEXT.md`](../CONTEXT.md): glossary. Dùng đúng thuật ngữ ở đây trong code, issue, PR và tài liệu.
2. [`product/overview.md`](product/overview.md): Beko là gì, quyết định nền tảng, nguyên tắc thường trực, phần chưa chốt.
3. Tài liệu nghiệp vụ của phần đang làm (bảng dưới).
4. [`process/backlog.md`](process/backlog.md): label, template, và **khi nào được tự quyết, khi nào mới hỏi domain expert**.

## Cấu trúc

| Thư mục | Nội dung | Tính chất |
|---|---|---|
| [`product/`](product/) | Quyết định nghiệp vụ đã chốt với domain expert | **Ràng buộc**. Phần "Gợi ý cho team" trong mỗi file là điểm xuất phát, đổi được nếu có lý do |
| [`research/`](research/README.md) | Research đã làm, có nguồn | Nền tảng kỹ thuật cho code; con số của hệ thống khác không phải con số của Beko |
| [`self-host.md`](self-host.md) | Cài đặt Linux/Windows, HTTPS, mạng NAT/TURN, xử lý sự cố (#78) | Hướng dẫn triển khai |
| [`process/`](process/) | Cách làm issue nghiên cứu và backlog | Quy ước làm việc |

### `product/`

| File | Trả lời câu hỏi |
|---|---|
| [`overview.md`](product/overview.md) | Beko là gì, phạm vi, quyết định nền tảng, nguyên tắc, phần chưa chốt |
| [`skew-targets.md`](product/skew-targets.md) | Đo Skew cái gì, mục tiêu tham khảo, Perceived Skew, Playout Priority |
| [`sync-policy.md`](product/sync-policy.md) | Sync Policy, Drift Correction, Joining, Away, reconnect, Host thoát, Break Request |
| [`quality.md`](product/quality.md) | Ai chọn chất lượng, Variant, Auto, lời hứa giữ bản gốc, âm thanh, Degrade then Skip |
| [`user-journey.md`](product/user-journey.md) | Hành trình từ dựng instance, tạo Room, mời, xem, tới rời Room |

### `process/`

| File | Nội dung |
|---|---|
| [`research-issues.md`](process/research-issues.md) | Khung issue nghiên cứu, acceptance criteria chung, danh sách issue nghiên cứu ban đầu |
| [`backlog.md`](process/backlog.md) | Epic theo mức độ quan trọng, cấu trúc GitHub, label, quy tắc khi có câu hỏi |

## Thêm hoặc sửa tài liệu

- Quyết định nghiệp vụ mới hoặc thay đổi: sửa đúng file trong `product/`, ghi trong PR và báo domain expert; domain expert
  xem sau, không chặn merge.
- Research mới: theo [`process/research-issues.md`](process/research-issues.md), đặt ở `research/<slug>.md`.
- Quyết định kỹ thuật khó đảo ngược: ADR trong [`docs/adr/`](adr/), tên `NNNN-<slug>.md`, số tăng dần. Đầu tiên:
  [0001](adr/0001-coordinator-owns-room-state.md) (ranh giới service),
  [0002](adr/0002-sqlite-for-coordinator-state.md) (lưu state bằng SQLite),
  [0003](adr/0003-client-playback-segments-through-coordinator.md) (Remux và Transcode đi qua coordinator),
  [0004](adr/0004-encode-slots-from-playback-tickets.md) (Encode Slot suy từ playback ticket).
- Ma trận kịch bản [`docs/scenarios.md`](scenarios.md) thuộc epic "Ma trận kịch bản, tài liệu và báo cáo" ([#24](https://github.com/vantai162/Beko/issues/24)).
- Báo cáo nghiên cứu tổng hợp [`docs/report.md`](report.md) ([#24](https://github.com/vantai162/Beko/issues/24)): bài toán, cách làm, số đo từng cơ chế so với nhóm đối chứng `Free`, trả lời "hạ chất lượng có giúp Skew không", và giới hạn (`Perceived Skew`, `M1–M5`, giới hạn lab).
- Báo cáo đồ án bằng LaTeX, kèm PDF: [`docs/report-latex/`](report-latex/README.md).
- Lab tự động nhiều Viewer [`docs/lab.md`](lab.md) ([#21](https://github.com/vantai162/Beko/issues/21)): cách chạy, kịch bản,
  số đo và giới hạn; số Skew và thời gian hồi phục trong `scenarios.md` lấy từ đây.
- Blocker đã gặp và cách giải quyết: [`docs/blockers.md`](blockers.md).
