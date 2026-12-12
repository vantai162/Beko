---
name: User story
about: Một thay đổi người dùng thấy được, có acceptance criteria kiểm được
labels: story
---

## User story

Là **<Viewer / Host / admin>**, tôi muốn **<...>** để **<...>**.

## Quyết định nghiệp vụ đã chốt

<!-- Trích từ `docs/product/` (tài liệu nào, mục nào). Bắt buộc; không được phá. -->

## Acceptance criteria

<!-- Mỗi dòng kiểm được mà không cần domain expert: test tự động, số đo trong log/lab, hoặc tài liệu có nguồn. -->

- [ ] 

## Để team thiết kế

<!-- Bố cục, câu chữ, cơ chế. "Gợi ý cho team" trong `docs/product/` là điểm xuất phát, đổi được nếu có lý do. -->

## Phụ thuộc

Blocked by: <!-- issue nghiên cứu / story -->

## Definition of Done (chung)

- [ ] Dùng đúng thuật ngữ `CONTEXT.md`; thuật ngữ mới thì sửa glossary trong cùng PR.
- [ ] Ngưỡng và con số là named constant có nguồn (issue nghiên cứu hoặc số đo); con số là lựa chọn UX thì ghi rõ "lựa chọn UX".
- [ ] Thao tác bị khoá được hiện kèm lý do, không ẩn.
- [ ] Nếu đụng tới một cặp (Delivery Mode, Source): `docs/scenarios.md` được cập nhật.
- [ ] Tự merge PR của mình, không cần ai review. PR cực kỳ quan trọng (ADR, contract giữa các service, đổi điều sản phẩm hứa) thì thêm LyyHua làm reviewer; có góp ý thì xử lý xong rồi tự merge, **không chờ approve**.
- [ ] PR có mục "Tóm tắt cho domain expert" (theo template PR): đã làm gì, mỗi quyết định nghiệp vụ được làm ở đâu trong code và kiểm bằng gì.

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
