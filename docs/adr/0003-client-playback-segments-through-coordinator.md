# 0003. Remux và Transcode đi qua coordinator, mỗi Room có EncodeRun chạy theo playhead

- Trạng thái: Chấp nhận
- Ngày: 2026-12-26
- Issue: [#47](https://github.com/vantai162/Beko/issues/47)
- Phân tích đầy đủ: [media-delivery](../research/media-delivery.md)

## Bối cảnh

Direct Play chỉ phủ MP4/WebM mà trình duyệt giải mã được cả hình lẫn tiếng. Phần lớn phim là MKV, tiếng DTS hoặc TrueHD:
phải đổi vỏ (Remux) hoặc mã hoá lại tiếng. Cần chốt: byte đi đường nào tới trình duyệt, ai quyết định ffmpeg chạy từ đâu
tới đâu, và khi Room seek, media server restart hay Viewer tụt lại thì chuyện gì xảy ra.

Ràng buộc: trình duyệt chỉ nói với coordinator và media server không giữ state
([ADR 0001](0001-coordinator-owns-room-state.md)); file có thể trên 50 GB; lệch hình mà không ai biết là lỗi tệ nhất.
Bộ cờ ffmpeg đã qua cổng đo PTS 304/304 (media-delivery mục 9).

## Quyết định

1. **Byte đi qua coordinator.** Trình duyệt tải `init` và các đoạn fMP4 ở `/api/playback/{ticket}/...`; coordinator kiểm
   ticket rồi chuyển tiếp từ media server, không ghi ra đĩa. Đo được: thêm khoảng 2 ms mỗi đoạn 10 MB và 17 % một nhân cho
   5 Viewer × 80 Mbit/s.
2. **EncodeRun**: một tiến trình ffmpeg tạo một track (hình hoặc tiếng) cho **một Room**, từ một vị trí. Một Room, một
   track, tối đa một EncodeRun. Hình và tiếng là hai run riêng, nên hai Viewer khác track tiếng vẫn chung một bản hình.
3. **Run chạy theo playhead của Room, không theo Viewer.** Media server giữ đoạn trong khoảng `playhead − 30 s` tới
   `playhead + 60 s`, ngừng đọc pipe khi đã đủ xa. Playhead ra ngoài khoảng đang có thì run cũ dừng trước, run mới mở tại
   `đích − 1 s`. Việc giữ hay mở lại là hàm thuần nhận `now()`.
4. **Trạng thái mong muốn qua `PUT /v1/playback/{roomId}`**, idempotent: `revision`, `seq` của lệnh, file, mốc playhead,
   các track cần có. Coordinator suy ra danh sách track từ các playback ticket còn hiệu lực. Nó gửi ở nền, chỉ gửi trạng
   thái mới nhất; **lệnh phát không bao giờ chờ media server**.
5. **Hồi phục bằng gửi lại.** Coordinator hỏi `bootId` mỗi 2 s; đổi thì gửi lại mọi trạng thái. Trình duyệt phát tiếp bằng
   buffer (nhắm 30 s) rồi xin lại đoạn.
6. **Đoạn tìm theo thời gian media, không có playlist.** Vào hoặc seek: `segment?atMs=&seq=`; phát tiếp: `{runId}/{n}`.
   `seq` là lệnh mới nhất trình duyệt biết: media server giữ yêu cầu tới khi trạng thái có lệnh đó đã tới, nên một Viewer
   nhanh không nhận nhầm đoạn của vị trí cũ.
7. **Không phục vụ khi không chắc về thời gian.** Đoạn đầu mỗi run được so với file gốc; không khớp thì run hỏng với mã
   `timeline_mismatch`.
8. **Player MSE và Direct Play chung một giao diện** (`attach`, `prepare`, `detach`). Sync vẫn chỉ ở `playback.hooks.ts`;
   player không tự chỉnh tốc độ hay nhảy theo Room.

### Pattern

Tên theo [java-design-patterns](https://github.com/iluwatar/java-design-patterns):

| Pattern | Ở đâu | Vì sao |
|---|---|---|
| Gateway | Coordinator trước media server | Một chỗ kiểm quyền, media server không lộ ra ngoài |
| Backpressure | Media server ngừng đọc pipe khi đủ xa | Không chép hết file 50 GB ra đĩa; không cần điều khiển ffmpeg |
| Guarded Suspension | Media server giữ yêu cầu tới khi có `seq` hoặc có đoạn | Không polling, không trả nhầm đoạn cũ |
| Strategy | `MediaPlayer` ở web | Phần sync không cần biết đang phát bằng `<video src>` hay MSE |

## Hệ quả

- Remux và Transcode tiếng không tốn Encode Slot: hình được chép nguyên.
- Thêm volume `media-cache`. Bản copy 80 Mbit/s giữ 90 s chiếm khoảng 900 MB mỗi Room. Cache dọn sạch khi khởi động.
- Đoạn đầu ra trong 0,1 s nên nằm gọn trong lead 500 ms của lệnh seek. Transcode hình (bước 4) thì không.
- Viewer tụt quá 30 s sau Room không còn đoạn để tải, phải nhảy tới vị trí Room. Kể cả ở policy Free.
- Media server restart: đang phát thì không ai thấy gì nếu nó sống lại trước khi buffer cạn. Direct Play không bị ảnh hưởng.
- Hai Room xem cùng file có hai run: playhead khác nhau. Chấp nhận với quy mô 4–5 người.
- Coordinator thành đường đi của mọi byte hình; restart nó thì mọi Viewer mất luồng, như đã đúng với state của Room.

### Khác với #56 và bản phác thảo ở media-delivery

- Không có đếm tham chiếu Acquire/Release và không có grace 15 s riêng: track còn cần khi còn ticket trỏ tới nó, mà ticket
  sống thêm 2 phút sau khi Viewer rời. Gửi lại `PUT` vẫn đúng, restart không làm lệch số đếm.
- `PUT` gửi danh sách track đã gộp thay cho danh sách Viewer: media server không cần biết ai đang xem.
- Hỏi `bootId` bằng `GET /v1/health` sẵn có. Số liệu từng run (tốc độ, slot) để bước 4, khi có thứ cần tới.
- `VariantRegistry` đã được thay ở bước 4, xem [ADR 0004](0004-encode-slots-from-playback-tickets.md). Ticket giữ Encode Slot sống
  thêm 15 s thay vì 2 phút.

## Phương án đã loại

- **Media server mở HTTP ra ngoài**: bớt một chặng, nhưng thêm cổng, CORS và kiểm quyền ở hai nơi; trái ADR 0001.
- **Coordinator đọc đoạn từ volume chung**: hai service phụ thuộc cách đặt tên file và phải tự báo "đoạn đã xong".
- **HLS với playlist**: bản copy phải biết trước mọi keyframe, tức có thể phải đọc hết file; ffmpeg cũng không tự hãm.
- **Mỗi Viewer một ffmpeg**: 5 Viewer là 5 lần đọc đĩa và 5 lần mã hoá cho cùng một nội dung.
- **ffmpeg chạy theo yêu cầu của Viewer**: hai Viewer lệch vài giây sẽ giằng nhau vị trí của một run.
