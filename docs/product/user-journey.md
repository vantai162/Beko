# Hành trình người dùng

> Đã chốt với domain expert ngày 2026-12-12. Phần **Quyết định nghiệp vụ** là ràng buộc; phần **Gợi ý cho team** là điểm xuất phát, đổi được nếu có lý do. Thuật ngữ: [`CONTEXT.md`](../../CONTEXT.md).

## Quyết định nghiệp vụ

**Nguyên tắc chung**

1. **Không có tài khoản.** Danh tính của Viewer là token lưu trong trình duyệt cộng tên hiển thị; quyền duy nhất ngoài vai trò trong Room là **admin password** của instance (đặt qua env).
2. **Không ai bị bất ngờ.** Mọi sự kiện ảnh hưởng cả phòng (play/pause/seek, đổi Source, đổi Room Settings, chuyển quyền Host, có người vào/ra/bị Skip/bị hạ vì server, Break Request) được báo cho cả phòng, kèm **ai** gây ra.
3. **Mọi chờ đợi có ghi chú từng giai đoạn** (đang chờ keyframe, đang nạp buffer, đang chờ Viewer X...), kiểu các bước "thinking" của app chat AI; không có loading câm.
4. **Mọi thao tác dùng được bằng bàn phím**: phím tắt cho thao tác thường dùng và một command palette truy cập mọi thao tác người đó được phép làm.
5. Thao tác người dùng không có quyền: hiện, khoá, kèm lý do (cùng nguyên tắc với tuỳ chọn chất lượng ở [quality](quality.md)), không ẩn.

**Hành trình**

6. *Admin dựng instance*: `docker compose`, admin password qua env, chỉ định nơi chứa Media File; instance tự chạy Media Analysis cho file mới. Trải nghiệm library và import → fog [#58](https://github.com/vantai162/Beko/issues/58) (`needs-proposal`).
7. *Tạo Room*: cần admin password (nhớ trong trình duyệt để không gõ lại). Người tạo thành Host. Một instance chạy được nhiều Room cùng lúc; chúng dùng chung Quality Ceiling của instance và upload của server.
8. *Chọn Source và Delivery Mode*: Source theo thứ tự ưu tiên trong [overview](overview.md); chỉ Media File cho chọn Delivery Mode, kèm thẻ pros/cons ([quality](quality.md), mục 31) lấy nội dung từ `docs/scenarios.md`. Host chỉnh Room Settings lúc tạo và giữa chừng (Sync Policy theo mặc định [sync-policy](sync-policy.md); Playback Control; Playout Priority cho Source live; Quality Ceiling). Host đổi Source giữa chừng được: cả phòng đi qua Joining.
9. *Mời*: bằng link. Link là bí mật không đoán được và là thứ duy nhất cần để vào; Host đổi link được (link cũ hết hiệu lực, người đang ở trong không bị đá).
10. *Vào Room*: nhập tên hiển thị (nhớ trong trình duyệt). Beko dò khả năng phát của máy đó trước khi phát ([quality](quality.md)) rồi đi qua Joining nếu phòng đang phát.
11. *Trước khi phát*: Host thấy dự báo theo từng Viewer đang có mặt ([quality](quality.md), mục 13). Bắt đầu phát là một lệnh hẹn giờ cho cả phòng.
12. *Trong lúc xem*: điều khiển theo Playback Control; trạng thái của mọi người, màn chờ, Away, Break Request theo [sync-policy](sync-policy.md); chất lượng, bị hạ, đổi Viewer Settings theo [quality](quality.md); giảm Perceived Skew (chỉnh lệch thủ công, cảnh báo Bluetooth) theo [skew-targets](skew-targets.md).
13. *Source live*: Playout Priority auto/thủ công, nhảy cóc có ghi chú giai đoạn ([skew-targets](skew-targets.md)).
14. *Host mời một Viewer ra khỏi Room* được; người đó vào lại được bằng link trừ khi Host đổi link. Không có danh sách cấm.
15. *Rời và sự cố*: Viewer rời; Host thoát (grace rồi chuyển quyền); mất mạng rồi vào lại ([sync-policy](sync-policy.md)).
16. *Room trống*: khi không còn ai, Room tự pause tại vị trí hiện tại; ai vào lại thì thấy đúng chỗ đó. Room không ai vào trong một khoảng thời gian (admin chỉnh) thì hết hạn và bị xoá; link chết, báo rõ "Room đã hết hạn".
17. *Restart server*: Room đang dở **sống qua restart**: vào lại link cũ vẫn đúng Source, vị trí (pause), Host và Room Settings. Đây là yêu cầu đầu vào cho issue nghiên cứu "State và persistence".
18. *Hết phim*: phòng dừng ở cuối; Host chọn Source tiếp theo. Hàng chờ / tập tiếp theo: không có ở bản đầu, thành issue `needs-proposal`.

## Gợi ý cho team (không khoá)

- **Playback Control mặc định**: Everyone (nhóm bạn, giống Teleparty/Discord); Host đổi lúc tạo Room.
- **Thời gian hết hạn Room**: 24 h không ai vào; grace khi Host thoát: 60 s. Cả hai là lựa chọn UX, ghi vào docs như vậy.
- **Tên trùng**: tự thêm hậu tố ("Lan (2)").
- **Link mời**: một nút copy; token đủ dài để không đoán được; "Đổi link" nằm trong Room Settings.
- **Thông báo**: breadcrumb/toast có tên người gây ra ("Minh đã tua tới 1:02:10"); sự kiện quan trọng (đổi Source, chuyển Host) đứng lâu hơn sự kiện nhỏ.
- **Phím tắt**: `Space` play/pause, `←/→` tua, `F` toàn màn hình, `Ctrl+K` command palette (như Claude); command palette chỉ liệt kê thao tác người đó có quyền, thao tác bị khoá hiện kèm lý do.
- **Lobby** trước khi phát: danh sách Viewer, dự báo từng người, nút "Bắt đầu" (đếm ngược).
- **Hết phim**: màn "Đã hết" với nút chọn Source tiếp cho Host.

## Câu hỏi ban đầu

Người dùng thao tác những gì, theo thứ tự nào, và thấy gì ở mỗi bước? Đây là nguyên liệu cho user story của Web Client và Coordinator (C#).

- Tạo Room (admin password), mời người khác (link), vào Room (tên hiển thị), Room rỗng / hết hạn.
- Chọn Source và Delivery Mode, xem thẻ pros/cons, chỉnh cài đặt Room (Sync Policy, Playback Control, chất lượng).
- Trong lúc xem: điều khiển playback, thấy trạng thái đồng bộ của mình và của người khác, khi mình là Lagging Viewer.
- Rời Room, Host thoát giữa chừng, chuyển quyền Host, mất mạng rồi vào lại.
- Playout Priority: nút auto (tự sang Interactive khi có người thao tác) và Host tự chuyển; nhảy cóc khi chuyển chế độ.
- Thông báo và trạng thái giàu thông tin: breadcrumb/toast thông báo sự kiện; dưới mỗi loading indicator có ghi chú từng giai đoạn (đang chờ keyframe, đang nạp buffer, đang chờ Viewer X...), kiểu các bước "thinking" của app chat AI.
- Phím tắt và command palette (`Ctrl+K` như Claude) để truy cập nhanh mọi thao tác.
- Quản trị instance self-host: thêm Media File vào library, xem trạng thái import/transcode.
- Từ [sync-policy](sync-policy.md) (hành vi đã chốt, còn bố cục): chip trạng thái từng Viewer (In sync / Correcting / Lagging / Joining / Away); màn chờ "Đang chờ X, còn N s" với nút ép chạy và "Đừng chờ tôi"; breadcrumb Away khi quay lại tab; Break Request (thông báo, phiếu "dừng ở đoạn lắng", "Tôi quay lại rồi" với đếm ngược, "Đi luôn"); chuyển quyền Host khi Host thoát.
- Từ [quality](quality.md): hành vi nghiệp vụ nằm ở phần "Quyết định nghiệp vụ" của tài liệu đó; bố cục và câu chữ ở phần "Gợi ý cho team" là điểm xuất phát, không khoá (chọn chất lượng và âm thanh, tuỳ chọn khoá kèm lý do, bảng "Nguồn và đang phát", thông báo khi bị hạ, track/phụ đề, Media Analysis, dự báo trước khi phát, Quality Ceiling, tải server).
