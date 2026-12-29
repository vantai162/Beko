# #68 — Ngưỡng tỉ lệ rớt frame để Auto hạ hoặc đề xuất hạ

## Câu hỏi

Khi nào coi là máy Viewer giải mã không kịp để Auto hạ chất lượng (khi Viewer bật "Cho phép tạm hạ khi lag"), hoặc đề xuất hạ một lần (khi Viewer chọn cố định)? Lấy tín hiệu nào, tránh hạ nhầm máy tốt thế nào?

## Tóm tắt kết luận

Đo `HTMLVideoElement.getVideoPlaybackQuality()` mỗi 500 ms, tính tỉ lệ `droppedVideoFrames / totalVideoFrames` trên cửa sổ trượt 5 s (tối thiểu 60 frame), bỏ qua 1 s đầu sau đổi mức/seek/resume. Ngưỡng:

| Hành vi | Ngưỡng | Ghi chú |
| --- | --- | --- |
| Auto hạ | ≥ **5%** | Viewer bật công tắc tạm hạ |
| Đề xuất hạ một lần | ≥ **10%** | Viewer chọn cố định; không ép hạ |
| Cooldown sau hành động | **10 s** | Không hạ dây chuyền |
| Lên lại | ≤ **1%** liên tục **30 s** | Hysteresis, tránh lên xuống liên tục |

Mọi con số nằm ở `web/src/lib/playback/frameDrop.ts` (`FRAME_DROP_WINDOWS_MS`, `FRAME_DROP_THRESHOLDS`).

## Phương án và nguồn

- **Tín hiệu**: `getVideoPlaybackQuality()` (`totalVideoFrames`, `droppedVideoFrames`) — Chromium [S15] `media/renderers/video_renderer_impl.cc`: renderer chủ động drop frame khi decode/render trễ deadline để bám audio clock. Với WebRTC (`Server Stream`), libwebrtc có `framesDropped` trong `getStats()` [S13]; cùng ý nghĩa nhưng cần đối chiếu mẫu riêng khi có lab #70.
- **Vì sao không dùng `decodingInfo`**: `docs/research/playback-method.md` §2.3 đo trên máy dev: `hevc-4k`, `hevc-8k`, `av1-8k`, `h264-120fps` đều trả `supported+smooth` dù tài nguyên máy có thể không kham nổi. API trả lời "có decoder", không trả lời "máy phát mượt".
- **Vì sao không dùng riêng `SyncZone = Lagging`**: `docs/research/sync-zones.md` mục 4 ghi rõ lag mãn tính do CPU chưa giả lập; lab hiện chỉ tạo lag do mạng. Rớt frame là lý do **máy**, không phải lý do **mạng**, nên cần tín hiệu riêng để phân biệt (`docs/research/service-boundary.md` mục 84).
- **Ngưỡng 5% / 10% là lựa chọn UX**, không phải số đo lab: [S15] xác nhận cơ chế drop có chủ đích; 5% (~3 frame/60 fps mỗi giây ở 5% → ~2 frame/15 mỗi 500 ms) là mức mắt dễ nhận đứng hình nhẹ mà vẫn cao hơn nhiễu khởi tạo; 10% dành cho lời đề xuất khi Viewer đã chủ động khoá mức. Cần hiệu chỉnh bằng số đo trên máy Viewer yếu thật (xem "Câu hỏi còn mở").

## Số đo và cách tái hiện

Chưa có số đo trên máy Viewer yếu thật (không giả lập được độ yếu bằng headless trên máy dev). Hành vi được kiểm bằng test giả lập mẫu `getVideoPlaybackQuality()` 500 ms trong `web/src/lib/playback/frameDrop.test.ts`:

- rớt ≥ 5% trong 5 s → `autoDegrade`;
- tắt tự hạ → `suggestDegrade`, không ép;
- rớt lẻ tẻ / mẫu thưa / trong 1 s warmup sau đổi mức → `none`;
- cooldown 10 s → không hạ dây chuyền; 30 s ≤ 1% → `safeToUpgrade`.

Để đo thật: mở Source 2160p trên máy yếu, ghi `getVideoPlaybackQuality()` mỗi 500 ms cùng nhãn Variant đang phát và `SyncZone`; đối chiếu thời điểm hạ với cảm nhận đứng hình.

## Tuỳ chọn đưa vào app

`web/src/lib/playback/frameDrop.ts` là hàm thuần nhận mẫu và `now`-tương đương (`sample.atMs`), chưa nối vào `DegradeHandle` của `playback.hooks.ts` để tránh đổi hành vi sync trước khi có số đo thật. Công tắc "Cho phép tạm hạ khi lag" đã có sẵn (`degradeSettings.ts`, #65).

## Đề xuất

Nối `evaluateFrameDrop` vào vòng theo dõi chất lượng của `playback.hooks.ts` khi làm #65/#61: dùng `autoDegrade` để đi một bước `degradeSteps`, dùng `suggestDegrade` để hiện breadcrumb một lần theo đúng luật "chọn cố định thì đề xuất một lần" của `quality.md`; `notePlaybackSwitch` được gọi cùng lúc đổi Variant/seek.

## Câu hỏi còn mở

- Trên máy Viewer yếu thật (GPU older / decode phần mềm 4K HDR), tỉ lệ rớt nền khi vẫn mượt là bao nhiêu? Có cần nâng 5% lên 8–10% không?
- Với `Server Stream`, `framesDropped` của WebRTC có tương đương `droppedVideoFrames` không (khác nhau về nơi drop: jitter buffer vs renderer)? Đo khi #70 xong.

## Story tiếp theo

#65 (thông báo, lý do, bật/tắt cho phép hạ) và #61 (Auto chọn mức theo năng lực máy).
