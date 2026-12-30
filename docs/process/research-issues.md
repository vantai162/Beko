# Issue nghiên cứu và acceptance criteria

> Đã chốt với domain expert ngày 2026-12-12. Phần **Quyết định nghiệp vụ** là ràng buộc; phần **Gợi ý cho team** là điểm xuất phát, đổi được nếu có lý do. Thuật ngữ: [`CONTEXT.md`](../../CONTEXT.md).

Tài liệu này chia hai phần như [quality](../product/quality.md): **Quyết định nghiệp vụ** (bắt buộc) và **Gợi ý cho team (không khoá)**.

## Quyết định nghiệp vụ

**Khung issue nghiên cứu** (template [`.github/ISSUE_TEMPLATE/research.md`](../../.github/ISSUE_TEMPLATE/research.md))

1. Label `research`; không bao giờ gọi là "Spike".
2. Mỗi issue nghiên cứu có: câu hỏi; nó mở khoá quyết định/story/epic nào; bối cảnh nghiệp vụ đã chốt (trích, không bắt team đọc lịch sử thảo luận); trong/ngoài phạm vi; deliverable `docs/research/<slug>.md`.
3. Acceptance criteria chung, áp cho mọi issue nghiên cứu, kiểm được mà không cần domain expert đọc từng dòng:
   - Mọi khẳng định kỹ thuật có **nguồn gốc chính**: docs chính thức, spec/RFC, hoặc link tới dòng code có commit hash. Không con số nào không có nguồn hoặc không đo.
   - **≥ 2 phương án** có pros/cons và **một đề xuất** kèm lý do. Issue thuần đo đạc thì thay bằng phương pháp đo và sai số của chính phép đo.
   - Mọi con số đo được **tái hiện được bằng code** trong repo (script/test, môi trường, số lần lặp). Không dùng phép đo cần thiết bị phần cứng hay người thật; thứ chỉ đo được bằng phần cứng ghi vào mục "Giới hạn và hướng mở rộng".
   - **Research → configurable**: mọi phương án khả dĩ được liệt kê thành tuỳ chọn có thể đưa vào app, kèm trade-off và mitigation khi máy/trình duyệt không kham nổi. Ưu tiên vẫn là chất lượng tốt nhất và Skew thấp nhất.
   - Ngưỡng đề xuất ghi thành **named constant** kèm nguồn/số đo.
   - Issue về một cơ chế cho cặp (Delivery Mode, Source) phải **đề xuất mục tiêu Skew riêng** cho cặp đó, nằm dưới trần spoil chung (~100 ms p99, tham khảo, không phải SLO), và cập nhật `docs/scenarios.md`. Không đạt dưới trần thì ghi thẳng.
   - Dùng đúng thuật ngữ của `CONTEXT.md`; cần thuật ngữ mới thì đề xuất sửa glossary trong cùng PR.
   - Quyết định khó đảo ngược → **ADR**.
   - Tạo hoặc cập nhật story tiếp theo (link trong issue).
   - Tự merge PR của mình, không cần ai review. PR cực kỳ quan trọng (ADR, contract giữa các service, đổi điều sản phẩm hứa) thì thêm LyyHua làm reviewer; có góp ý thì xử lý xong rồi tự merge, **không chờ approve**.
4. **Domain expert không phải cổng chặn** (đổi ngày 2026-12-12): team làm xong hẳn (research, chọn phương án, implement tiếp), PR có mục "Tóm tắt cho domain expert" (template PR). Không có buổi demo: domain expert đối chiếu tóm tắt với implementation thật khi rảnh, feedback thành issue sửa mới, team làm tiếp, không dừng lại chờ. Sửa sau khi làm sai rẻ hơn để cả team chờ duyệt. Không có bước đáp án đối chiếu bằng research AI.
5. **Phần chưa chốt không đem đi hỏi thêm** (xem [overview](../product/overview.md)) mà thành issue nghiên cứu label `needs-proposal` (chưa chốt — team tự nghiên cứu, chọn và làm; domain expert xem sau"): team nghiên cứu, tự chọn một phương án (ghi lý do), làm tiếp; domain expert xem kết quả sau.
6. Không tạo issue cho M1–M5 (cần thiết bị đo và người thật); vào báo cáo mục "Giới hạn và hướng mở rộng".

**Danh sách issue nghiên cứu ban đầu** (gộp từ danh sách dự kiến; ID cục bộ, đổi sang số issue khi tạo)

| ID | Issue nghiên cứu | Epic | Gộp những mục nào |
|---|---|---|---|
| [#4](https://github.com/vantai162/Beko/issues/4) | Clock sync và Synchronized Playout cho Client Playback | Sync Core | cơ chế Synchronized Playout trên Chrome/Edge; mục tiêu Skew (Client Playback, Media File) |
| [#19](https://github.com/vantai162/Beko/issues/19) | Đo Skew tự động trong app | Đo Skew và Lab | thời điểm frame lên màn hình, server tính theo cặp, sai số của phép đo |
| [#22](https://github.com/vantai162/Beko/issues/22) | Thời gian hồi phục: đo baseline | Đo Skew và Lab | metric chốt ở [sync-policy](../product/sync-policy.md) |
| [#5](https://github.com/vantai162/Beko/issues/5) | Synchronized Playout cho Server Stream: vòng điều khiển kín từng Viewer | Sync Core | mục tiêu Skew (Server Stream, Media File) |
| [#6](https://github.com/vantai162/Beko/issues/6) | Ngưỡng ba vùng, ngưỡng Degrade then Skip và 11 điểm cần đo | Sync Core | 11 điểm từ research Drift; ngưỡng In sync/Correcting/Lagging; hạ/lên/nhảy |
| [#7](https://github.com/vantai162/Beko/issues/7) | Hành vi tab ẩn trên Chrome/Edge (Away) | Sync Core | occlusion, tắt video track, thời gian hiện hình lại |
| [#28](https://github.com/vantai162/Beko/issues/28) | Giải phẫu SFU: LiveKit, Neko, Pion interceptors | Kiến trúc | → bảng must/should/won't |
| [#29](https://github.com/vantai162/Beko/issues/29) | Ranh giới service C# / Go / web | Kiến trúc | playhead, clock, signaling, contract API/SignalR |
| [#30](https://github.com/vantai162/Beko/issues/30) | State và persistence | Kiến trúc | DB/Redis có cần không, chứng minh |
| [#51](https://github.com/vantai162/Beko/issues/51) | Playback Method và ma trận codec theo từng Viewer | Media Pipeline | Direct Play/Remux/Transcode, codec, âm thanh Blu-ray |
| [#52](https://github.com/vantai162/Beko/issues/52) | Transcode và Variant: tạo trước hay khi cần, GPU trong Docker, HDR | Media Pipeline | dung lượng, thời gian, độ trễ khởi động encoder; tone-map trình duyệt so với server |
| [#53](https://github.com/vantai162/Beko/issues/53) | Media Analysis: fps thật, VFR, telecine | Media Pipeline | |
| [#54](https://github.com/vantai162/Beko/issues/54) | Đổi Variant giữa chừng mượt | Media Pipeline | phát song song hay qua Joining |
| [#68](https://github.com/vantai162/Beko/issues/68) | Ngưỡng tỉ lệ rớt frame để Auto hạ hoặc đề xuất hạ | Chất lượng | [frame-drop-threshold](../research/frame-drop-threshold.md) |
| [#70](https://github.com/vantai162/Beko/issues/70) | Prototype Pion fan-out tới 5 tab, đo Skew | Media Server | |
| [#71](https://github.com/vantai162/Beko/issues/71) | Các mức Opus stereo của Server Stream | Media Server | M2/M3 của [audio-quality-model](../research/audio-quality-model.md); [opus-stereo-levels](../research/opus-stereo-levels.md) |
| [#76](https://github.com/vantai162/Beko/issues/76) | Mạng khi self-host: NAT, TURN, upload của server | Self-host | tự đo upload làm ngân sách Client Playback |
| [#79](https://github.com/vantai162/Beko/issues/79) | Tài liệu định hướng multi-tenant SaaS | Self-host | chỉ tài liệu, không code ; [multi-tenant-saas](../research/multi-tenant-saas.md) |
| [#81](https://github.com/vantai162/Beko/issues/81) | YouTube IFrame API cho External URL | External URL | còn cho chọn chất lượng không; mục tiêu Skew (Client Playback, External URL) |
| [#84](https://github.com/vantai162/Beko/issues/84) | Virtual Browser kiểu Neko | Virtual Browser | |
| [#85](https://github.com/vantai162/Beko/issues/85) | Playout Priority: chuyển Synchronized ↔ Interactive | Virtual Browser | dùng chung cho Host Screen |

Phần chưa chốt → `needs-proposal`: [#44](https://github.com/vantai162/Beko/issues/44) phân quyền chi tiết; [#88](https://github.com/vantai162/Beko/issues/88) quyền điều khiển Virtual Browser; [#90](https://github.com/vantai162/Beko/issues/90) che lợi thế đi trước của Host (Host Screen); [#58](https://github.com/vantai162/Beko/issues/58) library Media File và import; [#23](https://github.com/vantai162/Beko/issues/23) Observability; [#59](https://github.com/vantai162/Beko/issues/59) track và phụ đề chi tiết; [#74](https://github.com/vantai162/Beko/issues/74) surround cho Server Stream (chờ [#71](https://github.com/vantai162/Beko/issues/71)); thêm [#45](https://github.com/vantai162/Beko/issues/45) hàng chờ / tập tiếp theo (từ [user-journey](../product/user-journey.md)).

"Mục tiêu Skew riêng cho từng cặp (Delivery Mode, Source)" không thành issue riêng: là AC của từng issue cơ chế ([#4](https://github.com/vantai162/Beko/issues/4), [#5](https://github.com/vantai162/Beko/issues/5), [#81](https://github.com/vantai162/Beko/issues/81), [#84](https://github.com/vantai162/Beko/issues/84), story Host Screen) và được gom ở `docs/scenarios.md`.

## Gợi ý cho team (không khoá)

- Timebox: team tự đặt khi nhận issue, ghi vào issue; quá timebox thì nộp phần đã có cộng câu hỏi còn mở, không im lặng kéo dài.
- Một issue nghiên cứu = một PR chứa `docs/research/<slug>.md` (+ script đo, + ADR nếu có).
- Khung tài liệu: Câu hỏi · Tóm tắt kết luận · Phương án (pros/cons, nguồn) · Số đo (cách tái hiện) · Tuỳ chọn đưa vào app · Đề xuất · Câu hỏi còn mở · Story tiếp theo.

## Câu hỏi ban đầu

Chốt khung **issue nghiên cứu** (label `research`; không dùng từ "Spike" vì khó hiểu với team) để giao nghiên cứu kỹ thuật cho team mà vẫn kiểm chứng được kết quả, và danh sách issue nghiên cứu ban đầu.

Khung đề xuất: câu hỏi + quyết định/epic nó mở khoá; timebox; deliverable `docs/research/<slug>.md` với nguồn gốc (docs chính thức, RFC, link dòng code), ≥ 2 phương án có pros/cons và một đề xuất, mọi con số đo được và tái hiện được; acceptance criteria: domain expert review và (nếu khó đảo ngược) có ADR; tạo story tiếp theo. Có dùng research AI làm đáp án đối chiếu cho các issue nghiên cứu quan trọng không.

Danh sách dự kiến: cơ chế Synchronized Playout trên Chrome/Edge (vòng điều khiển kín cho từng Viewer); giải phẫu SFU (LiveKit, Neko, Pion interceptors) → chức năng must/should/won't; ranh giới service C#/Go/web (ai giữ playhead, clock, signaling, API/SignalR contract); state và persistence (DB/Redis có cần không, chứng minh); media pipeline (Direct Play/Remux/Transcode, codec, GPU trong Docker, HDR, âm thanh Blu-ray); YouTube IFrame API; Virtual Browser kiểu Neko; mạng khi self-host (NAT, TURN); tài liệu định hướng multi-tenant SaaS; prototype Pion fan-out tới 5 tab đo Skew; đo Skew tự động trong app (thời điểm frame lên màn hình từng Viewer, server tính theo cặp); mục tiêu Skew riêng cho từng cặp (Delivery Mode, Source), nằm dưới trần spoil chung; Playout Priority (chuyển Synchronized ↔ Interactive cho Virtual Browser/Host Screen); 11 điểm cần đo (từ research Drift); hành vi tab ẩn trên Chrome/Edge (Away: occlusion, tắt video track, thời gian hiện hình lại); ngưỡng ba vùng In sync / Correcting / Lagging và ngưỡng của Degrade then Skip; đo thời gian hồi phục (metric chốt ở [sync-policy](../product/sync-policy.md)); từ [quality](../product/quality.md), gộp vào media pipeline: tạo Variant trước hay khi cần (dung lượng, thời gian, độ trễ khởi động encoder), dò fps thật / VFR / telecine cho Media Analysis, tone-map HDR của trình duyệt so với server, đổi Variant giữa chừng mượt (phát song song hay qua Joining); gộp vào mạng khi self-host: tự đo upload của server làm ngân sách cho Client Playback; gộp vào YouTube IFrame API: còn cho chọn chất lượng không; các mức Opus stereo của Server Stream (gộp với phép đo M2/M3 của [audio-quality-model](../research/audio-quality-model.md)); ngưỡng tỉ lệ rớt frame để Auto hạ hoặc đề xuất hạ.

Không tạo issue cho M1–M5 (từ research Ngân sách Skew): cần thiết bị đo và người thật, chỉ ghi vào báo cáo thành mục "Giới hạn và hướng mở rộng" (xem [skew-targets](../product/skew-targets.md)).
