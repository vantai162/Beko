---
name: Issue nghiên cứu
about: Câu hỏi kỹ thuật cần nghiên cứu trước khi viết story (không gọi là "Spike")
labels: research
---

## Câu hỏi

## Mở khoá

<!-- Quyết định / story / epic nào chờ kết quả này. -->

## Bối cảnh nghiệp vụ đã chốt

<!-- Trích ngắn, kèm link `docs/product/...` -->

## Trong phạm vi / ngoài phạm vi

## Acceptance criteria riêng

- [ ] 

## Acceptance criteria chung (mọi issue nghiên cứu)

- [ ] Deliverable `docs/research/<slug>.md` trong một PR: Câu hỏi · Tóm tắt kết luận · Phương án · Số đo · Tuỳ chọn đưa vào app · Đề xuất · Câu hỏi còn mở · Story tiếp theo.
- [ ] Mọi khẳng định kỹ thuật có nguồn gốc chính: docs chính thức, spec/RFC, hoặc link tới dòng code có commit hash.
- [ ] ≥ 2 phương án có pros/cons và một đề xuất kèm lý do (issue thuần đo đạc: phương pháp đo và sai số của chính phép đo).
- [ ] Mọi con số tái hiện được bằng code trong repo (script/test, môi trường, số lần lặp). Không dùng phép đo cần thiết bị phần cứng hay người thật; những gì chỉ đo được bằng phần cứng ghi vào "Giới hạn và hướng mở rộng".
- [ ] Research → configurable: liệt kê mọi phương án khả dĩ thành tuỳ chọn có thể đưa vào app, kèm trade-off và mitigation khi máy/trình duyệt không kham nổi.
- [ ] Ngưỡng đề xuất ghi thành named constant kèm nguồn/số đo.
- [ ] Nếu là cơ chế cho một cặp (Delivery Mode, Source): đề xuất mục tiêu Skew riêng dưới trần spoil chung (~100 ms p99, tham khảo, không phải SLO) và cập nhật `docs/scenarios.md`.
- [ ] Đúng thuật ngữ `CONTEXT.md`; thuật ngữ mới đề xuất trong cùng PR.
- [ ] Quyết định khó đảo ngược có ADR.
- [ ] Story tiếp theo được tạo hoặc cập nhật, link ở đây.
- [ ] Tự merge PR của mình, không cần ai review. PR cực kỳ quan trọng (ADR, contract giữa các service, đổi điều sản phẩm hứa) thì thêm LyyHua làm reviewer; có góp ý thì xử lý xong rồi tự merge, **không chờ approve**. Làm xong, chọn, làm tiếp.
- [ ] PR có mục "Tóm tắt cho domain expert" (theo template PR): kết luận, phương án đã chọn và lý do, xem ở đâu (tài liệu, code), câu hỏi còn mở kèm mặc định đang dùng. Domain expert đối chiếu sau; feedback thành issue mới, không chặn việc đang làm.

## Timebox

<!-- Team tự đặt khi nhận. Quá timebox: nộp phần đã có cộng câu hỏi còn mở. -->

## Khi có câu hỏi (đọc trước khi hỏi domain expert)

1. Tra `CONTEXT.md` và `docs/` (bắt đầu từ `docs/README.md`). Phần "Quyết định nghiệp vụ" trong `docs/product/` là ràng buộc; phần "Gợi ý cho team" đổi được nếu có lý do.
2. Câu hỏi kỹ thuật, UI, câu chữ, con số ngưỡng, công cụ, thư viện: **team tự quyết**, ghi lý do vào tài liệu hoặc PR. Không cần hỏi.
3. Câu hỏi nghiệp vụ mà một nguyên tắc thường trực trả lời được: áp dụng nguyên tắc đó, ghi "giả định theo nguyên tắc ...". Các nguyên tắc:
   - Chất lượng tốt nhất và Skew thấp nhất là ưu tiên; mọi phương án tìm được bày thành tuỳ chọn kèm trade-off; máy/trình duyệt không kham nổi thì cho mitigation (hạ âm thanh, hình, frame rate).
   - Không con số ảo: mọi con số có nguồn hoặc đo được bằng code. Con số là lựa chọn UX thì ghi rõ "lựa chọn UX".
   - Host không bao giờ đi trước Viewer, và không bao giờ ép Viewer lên hay xuống chất lượng.
   - Không ai bị bất ngờ: thay đổi ảnh hưởng cả phòng được báo cho cả phòng; thứ bị khoá được hiện kèm lý do, không ẩn.
   - Phòng chỉ chờ một Viewer khi Sync Policy là Wait for All, và luôn có hạn.
4. Chỉ hỏi domain expert khi câu trả lời đổi **sản phẩm hứa gì, ai được làm gì, hoặc điều gì không bao giờ được xảy ra**, và không nguyên tắc nào ở trên trả lời được. Khi đó: ghi vào mục "Câu hỏi cho domain expert" ở cuối issue (gom nhiều câu một lần, mỗi câu kèm phương án team đề xuất và mặc định), rồi **làm tiếp theo mặc định**, không ngồi chờ.
