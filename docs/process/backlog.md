# Quy ước backlog trên GitHub

> Đã chốt với domain expert ngày 2026-12-12. Phần **Quyết định nghiệp vụ** là ràng buộc; phần **Gợi ý cho team** là điểm xuất phát, đổi được nếu có lý do. Thuật ngữ: [`CONTEXT.md`](../../CONTEXT.md).

## Quyết định nghiệp vụ

1. **Epic theo mức độ quan trọng** (không theo PoC/deadline; thứ tự làm do quan hệ blocked-by quyết):

   | # | Epic | Vì sao ở vị trí này |
   |---|---|---|
   | [#3](https://github.com/vantai162/Beko/issues/3) | Sync Core | bài toán lõi |
   | [#18](https://github.com/vantai162/Beko/issues/18) | Đo Skew và Lab đối chứng | không đo được thì không biết lõi có chạy |
   | [#24](https://github.com/vantai162/Beko/issues/24) | Ma trận kịch bản, tài liệu và báo cáo | `docs/scenarios.md` là giá trị cốt lõi thứ hai |
   | [#27](https://github.com/vantai162/Beko/issues/27) | Kiến trúc nền tảng | ranh giới service, SFU, state: chặn gần hết story |
   | [#32](https://github.com/vantai162/Beko/issues/32) | Room và hành trình người dùng | [user-journey](../product/user-journey.md) |
   | [#46](https://github.com/vantai162/Beko/issues/46) | Media File · Client Playback | Source ưu tiên 1, vertical đầu tiên đo được Skew |
   | [#49](https://github.com/vantai162/Beko/issues/49) | Media Pipeline và Media Analysis | |
   | [#60](https://github.com/vantai162/Beko/issues/60) | Chất lượng và Viewer Settings | [quality](../product/quality.md) |
   | [#69](https://github.com/vantai162/Beko/issues/69) | Media Server (Go/Pion) và Server Stream | Delivery Mode thứ hai cho Media File, nền cho Source live |
   | [#75](https://github.com/vantai162/Beko/issues/75) | Self-host và Deploy | |
   | [#80](https://github.com/vantai162/Beko/issues/80) | External URL | Source ưu tiên 2 |
   | [#83](https://github.com/vantai162/Beko/issues/83) | Virtual Browser | Source ưu tiên 3 |
   | [#89](https://github.com/vantai162/Beko/issues/89) | Host Screen | Source ưu tiên 4 |
   | [#92](https://github.com/vantai162/Beko/issues/92) | App native (passthrough AV receiver) | ưu tiên cuối ([native-app-audio](../research/native-app-audio.md)) |

   So với bản nháp ban đầu: "Đo đạc và Lab" thành [#18](https://github.com/vantai162/Beko/issues/18); "Coordinator C#", "State và Persistence" và phần kiến trúc của "Media Server" gộp vào **Kiến trúc nền tảng** (epic theo tính năng, service thể hiện bằng label `area:*`); "Web Client" tách theo tính năng vào [#32](https://github.com/vantai162/Beko/issues/32)/[#60](https://github.com/vantai162/Beko/issues/60); thêm epic **Chất lượng và Viewer Settings**; "Tài liệu" lên [#24](https://github.com/vantai162/Beko/issues/24) vì chứa `docs/scenarios.md`.
2. **Cấu trúc GitHub**: epic là issue label `epic`; story, issue nghiên cứu và chore là **sub-issue** của epic; phụ thuộc dùng quan hệ **blocked-by native** của GitHub. Thứ tự sub-issue trong epic = thứ tự quan trọng.
3. **Label**: loại `epic` / `story` / `research` / `chore`; vùng `area:sync`, `area:coordinator`, `area:media`, `area:web`, `area:deploy`, `area:docs`; thêm `needs-proposal` ("chưa chốt — team tự nghiên cứu, chọn và làm; domain expert xem sau") cho phần chưa chốt.
4. **Template**: user story (user story · quyết định nghiệp vụ đã chốt · acceptance criteria kiểm được · để team thiết kế · phụ thuộc) và issue nghiên cứu (theo [research-issues](research-issues.md)). AC phải kiểm được bằng test tự động, số đo trong log, hoặc tài liệu có nguồn; không có AC kiểu "domain expert thấy ổn". Domain expert không duyệt từng issue: đối chiếu mục "Tóm tắt cho domain expert" trong PR với implementation thật, feedback thành issue mới (xem [research-issues](research-issues.md) mục 4).
5. **Chi tiết ngay hay để khung**: story mà hành vi đã được các tài liệu trong `docs/product/` chốt thì viết đủ AC ngay; story mà cơ chế phụ thuộc issue nghiên cứu thì để **khung** (user story + quyết định đã chốt + "AC hoàn thiện sau issue nghiên cứu ...") và bị blocked-by issue đó. Phần "Gợi ý cho team" của các tài liệu vào story ở mục "Để team thiết kế", không vào AC.
6. **Issue tự đứng được**: body trích quyết định nghiệp vụ liên quan và link tới `docs/` trong repo. Kiến thức nghiệp vụ và research được chuyển thành bộ tài liệu riêng trong repo: `docs/product/` (quyết định nghiệp vụ, ràng buộc), `docs/research/` (research đã làm, làm nền cho code), `docs/process/` (cách làm issue nghiên cứu, quy ước backlog).
7. **`docs/scenarios.md`** thuộc [#24](https://github.com/vantai162/Beko/issues/24), là story riêng; mọi issue cơ chế có AC cập nhật nó; thẻ pros/cons (8 dòng, dòng cuối là dự báo cho Room đang tạo) ở [#32](https://github.com/vantai162/Beko/issues/32) lấy nội dung từ đó. Báo cáo cuối ([#24](https://github.com/vantai162/Beko/issues/24)) có mục "Giới hạn và hướng mở rộng" (M1–M5, Perceived Skew).
8. Media Analysis và tạo Variant thuộc [#49](https://github.com/vantai162/Beko/issues/49). App native là [#92](https://github.com/vantai162/Beko/issues/92), một story khung (helper mpv qua JSON IPC, giữ UI web).
9. **Phần chưa chốt** (xem [overview](../product/overview.md)) → issue nghiên cứu `needs-proposal` trong epic liên quan, không hỏi thêm domain expert trước khi team đề xuất.
10. [`AGENTS.md`](../../AGENTS.md), `CLAUDE.md`, `README.md` (còn mô tả LiveKit) được viết lại cùng lúc với `docs/`, trỏ người và agent đọc `CONTEXT.md` và `docs/` trước. 
11. **Backlog phục vụ người làm, không để domain expert bị hỏi ngược** (domain expert yêu cầu sau lượt duyệt): mỗi issue nghiên cứu có mục "Bắt đầu từ đâu" (đọc gì, tự quyết được gì, đầu ra cụ thể); mọi story/research/chore có mục "Khi có câu hỏi" với 5 nguyên tắc thường trực và quy tắc chỉ hỏi khi đổi điều sản phẩm hứa / ai được làm gì / điều không bao giờ được xảy ra, câu hỏi gom trong issue kèm mặc định và không làm dừng tiến độ; thêm chore [#50](https://github.com/vantai162/Beko/issues/50) bộ file test dùng chung có đáp án. Tổng 91 issue.
12. Issue nghiên cứu là sub-issue của epic mà nó mở khoá (không gom vào một epic "Research" riêng), để người nhận epic thấy ngay việc nào phải nghiên cứu trước và story nào đang chờ nó.

## Gợi ý cho team (không khoá)

- Bảng [GitHub Project Beko](https://github.com/users/LyyHua/projects/1) (public, thuộc tài khoản LyyHua nên không gắn được vào tab Projects của repo). Trường:
  - **Status**: Todo → In Progress → Done. Kéo thẻ khi bắt đầu và khi merge.
  - **Đợt**: mỗi đợt 2 ngày, từ 13/12/2026. Lịch chỉ để định hướng, không phải deadline. Epic không có Đợt.
  - **Slice**: phần việc của một người trong một đợt, gồm cả research lẫn code.
  - Issue mới (kể cả issue tạo từ feedback của domain expert): thêm vào bảng, điền Đợt và Slice.
- Cách chia việc: **lõi trước, rồi slice song song.**
  - Đợt 1 chỉ vantai162 code phần lõi: clock sync, đo Skew, contract giữa các service, state, khung repo (#28 #29 #19 #4
    #30 #31 #8 #20). Không ai khác code phần dùng chung lúc này, nên không có va chạm.
  - Từ đợt 2, mỗi người một slice ở vùng code riêng, đi qua contract đã chốt ở lõi. Trong một đợt, không issue nào chờ
    issue của người khác.
    - vantai162: lõi và sync (Drift, Joining, phát Media File, Sync Policy, lab, Server Stream qua Pion).
    - tlee2100: Room và trải nghiệm (Room, điều khiển phát, trạng thái phòng, External URL, báo cáo cuối, App native,
      Host Screen).
    - curyhao123: media và chất lượng (Media File và pipeline, chất lượng theo từng Viewer, self-host, Virtual Browser).
  - Không review chéo (đổi 2026-12-12): ai làm thì tự merge. PR cực kỳ quan trọng (ADR, contract giữa các service, đổi
    điều sản phẩm hứa) thì thêm LyyHua làm reviewer; có góp ý thì xử lý xong rồi tự merge, không chờ approve.
  - Chỉ khi gần deadline mới tính tới chuyện nhiều người làm chung một phần.

## Label

| Label | Nghĩa |
|---|---|
| `epic` | Epic; mọi issue khác là sub-issue của một epic |
| `story` | User story |
| `research` | Issue nghiên cứu (không gọi là "Spike") |
| `chore` | Việc kỹ thuật/tài liệu không phải user story |
| `needs-proposal` | Chưa chốt — team tự nghiên cứu, chọn và làm; domain expert xem sau |
| `area:sync` `area:coordinator` `area:media` `area:web` `area:deploy` `area:docs` | Vùng / service |

## Khi có câu hỏi (quy tắc chung, có sẵn trong mọi template issue)

1. Tra `CONTEXT.md` và `docs/` (bắt đầu từ `docs/README.md`). Phần "Quyết định nghiệp vụ" trong `docs/product/` là ràng buộc; phần "Gợi ý cho team" đổi được nếu có lý do.
2. Câu hỏi kỹ thuật, UI, câu chữ, con số ngưỡng, công cụ, thư viện: **team tự quyết**, ghi lý do vào tài liệu hoặc PR. Không cần hỏi.
3. Câu hỏi nghiệp vụ mà một nguyên tắc thường trực trả lời được: áp dụng nguyên tắc đó, ghi "giả định theo nguyên tắc ...". Các nguyên tắc:
   - Chất lượng tốt nhất và Skew thấp nhất là ưu tiên; mọi phương án tìm được bày thành tuỳ chọn kèm trade-off; máy/trình duyệt không kham nổi thì cho mitigation (hạ âm thanh, hình, frame rate).
   - Không con số ảo: mọi con số có nguồn hoặc đo được bằng code. Con số là lựa chọn UX thì ghi rõ "lựa chọn UX".
   - Host không bao giờ đi trước Viewer, và không bao giờ ép Viewer lên hay xuống chất lượng.
   - Không ai bị bất ngờ: thay đổi ảnh hưởng cả phòng được báo cho cả phòng; thứ bị khoá được hiện kèm lý do, không ẩn.
   - Phòng chỉ chờ một Viewer khi Sync Policy là Wait for All, và luôn có hạn.
4. Chỉ hỏi domain expert khi câu trả lời đổi **sản phẩm hứa gì, ai được làm gì, hoặc điều gì không bao giờ được xảy ra**, và không nguyên tắc nào ở trên trả lời được. Khi đó: ghi vào mục "Câu hỏi cho domain expert" ở cuối issue (gom nhiều câu một lần, mỗi câu kèm phương án team đề xuất và mặc định), rồi **làm tiếp theo mặc định**, không ngồi chờ.

## Câu hỏi ban đầu

Chốt cách backlog lên GitHub `vantai162/Beko` rồi duyệt để đẩy lên:

- Danh sách epic và thứ tự theo mức độ quan trọng (bản nháp: Sync Core; Đo đạc và Lab; Media Server Go/Pion; Coordinator C#; Media Pipeline; Media File Client Playback; Media File Server Stream; Web Client; External URL; Virtual Browser; Host Screen; State và Persistence; Self-host và Deploy; Tài liệu).
- Epic = issue có label `epic`, story/issue nghiên cứu = sub-issue; quan hệ blocked-by native của GitHub; label cho type (story/research/chore) và area (server/media/web/deploy/docs).
- Template user story (user story + acceptance criteria) và template issue nghiên cứu (từ [research-issues](research-issues.md)).
- Story nào chi tiết ngay, story nào chỉ để khung chờ issue nghiên cứu.
- Kết luận kỹ thuật của các file research chuyển vào repo (`docs/research/`) làm nền cho code; ví dụ bảng codec trình duyệt và mô hình file/server.
- Epic ưu tiên cuối: app native Windows/Linux ([native-app-audio](../research/native-app-audio.md): chỉ đáng cho passthrough sang AV receiver; nếu làm thì helper mpv qua JSON IPC, giữ UI web).
- Tài liệu sống `docs/scenarios.md` (ma trận Source × Delivery Mode × Playout Priority, pros/cons, mục tiêu Skew, độ trễ, giới hạn) là deliverable cốt lõi thứ hai; đặt vào epic nào. Báo cáo cuối có mục "Giới hạn và hướng mở rộng" (M1–M5).
- Từ [quality](../product/quality.md): Media Analysis (phân tích file lúc import) và tạo Variant nằm trong epic Media Pipeline; kết luận về Variant, Quality Ceiling hai tầng (instance/Room) và bảng khả năng phát theo từng Viewer/track chuyển vào `docs/research/`. Thẻ pros/cons Delivery Mode gồm 8 dòng (xem ticket đó), dòng cuối là dự báo cho chính Room đang tạo.
