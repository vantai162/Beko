# 0004. Encode Slot và upload suy ra từ playback ticket, hết chỗ thì xem tạm và tự chọn

- Trạng thái: Chấp nhận
- Ngày: 2026-12-26
- Issue: [#47](https://github.com/vantai162/Beko/issues/47)
- Nối tiếp [ADR 0003](0003-client-playback-segments-through-coordinator.md); phân tích ở
  [media-delivery](../research/media-delivery.md) mục 6, 8, 10 và [transcode-variants](../research/transcode-variants.md) mục 6

## Bối cảnh

Transcode hình là cách phát duy nhất tốn nhiều CPU, nên phải giới hạn số bản mã hoá cùng lúc (Encode Slot) và không được
để ai kẹt khi hết chỗ ([quality](../product/quality.md) mục 18, 21, 24). Trước đó repo có hai cơ chế chưa ai dùng:
`VariantRegistry` ở media server (đếm tham chiếu) và `AllocateRoomResources` ở coordinator (cộng trừ số). Cả hai sai ngay
khi mất một lần nhả: Viewer rớt mạng, service restart.

## Quyết định

1. **Không đếm; tính lại từ playback ticket.** Mỗi ticket ghi thứ nó cho phép tải và số Mbit/s của nó. Encode Slot đang
   dùng là số cặp (Room, bản Transcode hình) khác nhau trong các ticket còn sống. Mỗi lần ticket đổi, Room đẩy số vừa tính sang
   `InstanceCoordinatorService`. Đẩy lại bao nhiêu lần cũng đúng, quên nhả là không thể.
2. **Kiểm chỗ và cấp ticket trong cùng một khoá**, nên hai Viewer không cùng lấy được slot cuối. Phần quyết định là hàm thuần
   (`PlaybackAdmissionPolicy`). Slot và upload của chính người đang xin được tính là trống: đổi mức không bao giờ bị chính
   mình chặn. Bản họ đang xem không bị lấy lại chỉ vì họ hỏi lại, xin mức khác không được, hay ngân sách vừa giảm.
   Ngoại lệ: thứ đang xem vượt trần mới của Room, hoặc là bản gốc mà trình duyệt vừa báo không giải mã được.
3. **Cùng mức là cùng một ffmpeg.** Hai Viewer trong một Room xin cùng chiều cao thì trỏ vào cùng một track, tức cùng một
   EncodeRun, và chỉ tốn một slot. Hai Room thì hai slot, vì playhead khác nhau.
4. **Hết chỗ là một câu trả lời, không phải lỗi.** `slot_exhausted` hoặc `upload_exhausted` kèm lý do, mọi mức (mức khoá có
   lý do riêng), và URL của bản đang chạy cao nhất không vượt mức họ xin. Web phát bản đó làm nền mờ, để Viewer chọn, và hỏi lại
   mỗi 5 s. Không có bản nào để xem tạm thì Viewer vẫn ở Joining, Room không chờ. "Chỉ âm thanh" luôn chọn được nếu file có tiếng, kể cả khi
   upload đã hết.
5. **Người rời đi thì Encode Slot và upload được giữ 15 s**: đủ cho một lần rớt mạng hay tải lại trang, không bắt người khác chờ
   chỗ của người vắng mặt. Quá hạn thì ticket Transcode hình mất hẳn; ticket khác vẫn sống 2 phút như ADR 0003, chỉ thôi giữ upload.
6. **File vượt Quality Ceiling thì coordinator tự nâng thành Transcode hình** xuống đúng trần, kèm lý do. Trình duyệt không tự
   quyết việc này được, vì trần là của Host.
7. **Các mức suy từ Original**: bằng gốc (tối đa 1080p) rồi 720, 480, 360, cuối cùng là mức thấp nhất với một nửa số frame (chỉ khi còn ≥ 24000/1001 fps); không upscale. H.264 8-bit. Trần 1080p là
   lựa chọn: đó là mức cao nhất đã đo trên CPU (media-delivery mục 9).
8. **HDR không Transcode hình được**: đổi sang SDR bằng CPU chỉ đạt 0,53–0,57 lần thời gian thực. Khoá kèm lý do, còn "Chỉ âm
   thanh".
9. **Trình duyệt không giải mã được thì đổi sang Transcode hình đúng một lần**, kèm lý do. Bản đã mã hoá lại mà vẫn lỗi thì
   dừng và báo, không lặp.
10. **Media server báo chậm trên chính đoạn nó trả** (`Beko-Encode-Slow`) khi trong 10 s mã hoá gần nhất nó tạo ra
    ít hơn 10 s phim; thời gian ffmpeg mở file và thời gian bị hãm không tính. Web báo Viewer và cả Room. Không có API số liệu riêng.
11. **Coordinator khởi động thì xoá mọi Room cũ trên media server** (`DELETE /v1/playback`). Room của lần chạy trước không còn ai
    nhận, mà ffmpeg của chúng thì vẫn mã hoá tới hết phim.
12. **Yêu cầu tự động không bao giờ mở hộp thoại chọn** ([#11](https://github.com/vantai162/Beko/issues/11)). Degrade then Skip xin
    `automatic`: hết chỗ thì `ready` với mức cao nhất còn cấp được không vượt mức đang xin, không có thì giữ thứ đang phát; `code`
    và `reason` nói thiếu gì. Viewer không bấm gì nên không được mất hình vì một lần Beko tự thử.

### Pattern

Tên theo [java-design-patterns](https://github.com/iluwatar/java-design-patterns):

| Pattern | Ở đâu | Vì sao |
|---|---|---|
| Throttling | `PlaybackAdmissionPolicy` với số slot và upload của instance | Từ chối ở cửa, trước khi có ffmpeg nào chạy |
| Flyweight | Track khoá theo mức, dùng chung giữa Viewer trong Room | Một ffmpeg cho nhiều người; không cần đếm tham chiếu |

`PlaybackAdmissionPolicy.Decide` chạy O(v) với v là số mức (≤ 6); tính lại số đang dùng là O(t) với t là số ticket, tối đa một
ticket mỗi Viewer.

## Hệ quả

- Xoá `VariantRegistry`, `AllocateRoomResources`, `ReleaseRoomResources`, `EncodeSlotSharingPolicy`.
- Bản tạo trước (hàng đợi mã hoá của Library) **chưa** tính vào Encode Slot, và chưa được dùng làm nguồn phát.
- Upload của bản gốc là `dung lượng × 8 / thời lượng`; của Transcode hình là trần bitrate của mức. Đây là số giữ chỗ, không
  phải số đo.
- Transcode hình ra đoạn đầu chậm hơn lead của lệnh khi file có GOP dài; Viewer đó đứng hình lâu hơn người khác một chút sau
  seek rồi tự về nhịp. Số đo ở media-delivery mục 9.
- Phần "đếm tham chiếu ở media server" trong transcode-variants mục 6 không còn đúng; hành vi Viewer thấy thì giữ nguyên.

## Phương án đã loại

- **Media server tự quyết slot**: nó không biết Viewer nào, Room nào, và mất hết khi restart; trái ADR 0001.
- **Xếp hàng chờ slot**: trái quality mục 24 (không bắt Viewer chờ vì server bận).
- **Tự đưa Viewer vào bản đang chạy, không hỏi**: họ thấy hình xấu mà không biết vì sao, và không tự về mức tốt được.
- **Hạ bản đang chạy của người khác để nhường slot**: ép người khác xuống, trái quality mục 2.
