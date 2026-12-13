# Tab bị ẩn trên Chrome/Edge và thiết kế Away cho Beko

## Câu hỏi

Khi tab Beko bị ẩn (chuyển tab, thu nhỏ, hoặc cửa sổ khác che kín), Chrome và Edge hiện tại làm gì với trạng thái
hiển thị (`Page Visibility`), thẻ `<video>` (Client Playback và Server Stream qua WebRTC), và JS timer (ảnh hưởng
tới Drift Correction và lệnh hẹn giờ)? Từ đó, Beko làm được gì để đáp ứng đúng quy tắc `Away` trong
[sync-policy.md](../product/sync-policy.md#L30-L33) (mục 11–14) và tuỳ chọn tiết kiệm tài nguyên trong
[quality.md](../product/quality.md#L52-L54) (mục 23)?

Câu hỏi cụ thể cần chứng minh bằng nguồn gốc chính thức và thử nghiệm tự động:

1. Cửa sổ bị che kín trên desktop Windows (`Native Window Occlusion`) có tính là ẩn (`visibilityState === "hidden"`)
   không; mất focus hoặc bị che một phần có tính không?
2. Chrome/Edge có tự tắt video track hay tự `pause()` `<video>` khi tab ẩn không (từng trường hợp: có tiếng, tắt
   tiếng từ đầu, tắt tiếng sau khi phát, không có track tiếng, MSE, thời lượng ngắn vs > 10 s, GOP ≤ 5.5 s vs > 5.5 s,
   và khi bật Picture-in-Picture)?
3. `<video>` WebRTC (`srcObject`) có tiếp tục render khi tab ẩn hoặc cửa sổ bị che kín không (`rVFC` so với `framesDecoded`
   và `droppedVideoFrames`)?
4. JS timer (`setInterval` / `setTimeout`) có bị throttle khi tab ẩn không (`1 Hz` vs `1/phút`, ảnh hưởng của WebRTC
   DataChannel, audio đang phát, WebSocket im lặng, Dedicated Web Worker, và Edge Sleeping Tabs) — tác động tới
   Drift Correction là gì?
5. Thời gian hiện hình lại khi Viewer quay về tab là bao lâu cho từng Delivery Mode (Client Playback và Server Stream,
   gồm cả khi chủ động hạ chất lượng hoặc chỉ giữ âm thanh lúc Away)?

## Tóm tắt kết luận

| Câu hỏi | Hành vi Chrome 158 & Edge 159 (đã xác minh nguồn + đo) | Ý nghĩa với Beko |
|---|---|---|
| Cửa sổ che kín có là ẩn? | **Có**, sau `16–100 ms` (đo thực tế `30.9–38.2 ms`) nếu che kín 100% vùng cửa sổ. **Mất focus cạnh bên** và **che một phần** giữ `visibilityState === "visible"` (`hasFocus = false`). | Dò `Away` bằng `visibilitychange` (không dùng `blur`/`hasFocus`), lọc rung bằng debounce ngắn (`1000 ms`) và kiểm tra thoát PiP. |
| Tự tắt video track / pause ở Client Playback? | **Unmuted:** không pause; nếu có cả video+audio và **GOP trung bình < 5.5 s** (hoặc `<video src>` không live / finite MSE), sau **`10 s`** Chromium **tự tắt video track** (`totalFramesDeltaAfter10s = 0`), âm thanh giữ. Nếu **GOP > 5.5 s** (`8 s` trong lab), **không tắt track**. **Muted từ đầu** hoặc **không có track âm thanh:** **tự `pause()` ngay khi ẩn** (trễ playhead ~`4.2 s` sau `4 s` ẩn). **Mute sau khi phát** (`WasAlwaysMuted() === false`): không pause. **PiP:** miễn cả pause lẫn tắt track. | Client Playback tuyệt đối **không set `muted` trước khi `play()`** (nếu người dùng muốn tắt tiếng trong Beko, cần mute qua `AudioContext` `GainNode` / sau khi đã phát unmuted hoặc tránh dùng video mute trước phát). File GOP > 5.5 s không tự tắt video track nên cần ghi chú rõ hoặc chủ động mitigation nếu chọn tiết kiệm GPU/CPU. |
| `<video>` WebRTC có render khi ẩn? | **Không render ra compositor** (`rVFC = 0 fps`, `droppedVideoFrames` tăng `~29.4 fps`), **không pause** dù `muted`, nhưng **vẫn giải mã video đầy đủ ở ~29.3–29.6 fps** vì Server vẫn đẩy gói RTP! **PiP** vẫn render đầy đủ ~`29.4–29.5 fps`, drop = `0`. | Để thật sự tiết kiệm mạng và CPU decode ở **Server Stream** khi Viewer `Away`, **SFU phải chủ động pause track video hoặc chuyển `Variant` thấp hơn** (giữ track âm thanh). Nếu không can thiệp, trình duyệt vẫn decode ~30 fps rồi vứt đi. |
| JS timer bị throttle? | Tab ẩn giữ WebSocket im lặng: **`1 Hz` trong 60 s đầu**, sau grace period **`60 s`** rơi vào **intensive throttling ~`1/phút`** (đo thực tế khoảng cách `58,992.9 ms` trên Chrome, `60,007.3 ms` trên Edge). Mở **`RTCDataChannel`** miễn `1/phút` nhưng vẫn kẹp **`1 Hz`**. Tab **đang phát audio** không bị throttle (`~100 ms`, hiệu lực kéo dài thêm **`30 s`** sau khi tắt tiếng). **Dedicated Web Worker giữ `100.0 ms` mean (max `111.5 ms`) trong mọi tình huống**, kể cả tab im lặng hoàn toàn > 60 s. Edge **Sleeping Tabs** mặc định chờ `900 s` (15 phút, tối thiểu `30 s`) và miễn cho tab đang phát audio/stream video. | **Không chạy vòng lặp Drift Correction hay bộ đếm timeout chuyển bước trên timer main thread** (vì nếu âm thanh tắt/im lặng hoặc room ở WebSocket thuần, timer tụt xuống `1 Hz` rồi `1/phút`). Đặt clock tick Drift Correction vào **Dedicated Web Worker**. |
| Thời gian hiện hình lại khi về tab? | **Client Playback** (không pause): `0.1–10.1 ms` với GOP 1 s; **`0.8–65.0 ms` (p50 `62.3–64.8 ms`) với 720p GOP 4 s** (chờ keyframe). **Server Stream** (không can thiệp): `0.1–58.5 ms`. **Server Stream hạ 160×90@10 fps rồi về 360p:** frame đầu bất kỳ `20.8–111.5 ms`, **frame full-res 360p đầu tiên `399.9–424.1 ms`**. **Server Stream pause video giữ audio rồi resume:** **`375.8–407.5 ms`**. | Phù hợp với quy tắc *quay lại không tính `Lagging Viewer`*: mở cửa sổ ổn định `AWAY_RETURN_*_SETTLE_MS` (`200 ms` Client Playback, `800 ms` Server Stream) chờ frame đầu ổn định trước khi bật lại phán xét Skew/Drift Correction. |

## Phạm vi

- **Áp dụng:** Trình duyệt desktop **Google Chrome** và **Microsoft Edge** trên Windows (dùng `NativeWindowOcclusionTrackerWin` của Aura/DWM, cùng nhân Chromium/Blink).
- **Ngoài phạm vi:** Safari, Firefox, trình duyệt di động, Document Picture-in-Picture tuỳ biến nội dung HTML, và kiểm thử phần cứng tiêu thụ điện năng / giải mã phần cứng ở quy mô hàng chục người xem.

## Số đo

### Môi trường và cách tái hiện

- **Máy đo:** Windows 11 desktop (`1536×864` logical DIP), thực hiện song song trên hai trình duyệt thật (cửa sổ thường, không headless, không gắn DevTools vào tab đo để tránh làm sai lệch heuristic của Edge Sleeping Tabs hay timer throttling):
  - **Google Chrome:** `158.0.8127.108` (`x86_64`)
  - **Microsoft Edge:** `159.0.4402.55` (`x86_64`)
- **Lệnh tái hiện chính thức (`[R0]`):**
  - Chạy đầy đủ cả hai trình duyệt (`3` lần lặp mỗi kịch bản động, chế độ `--full` để kiểm chứng vượt ngưỡng `60 s` grace period, `--verify` kiểm tra assertion tự động):

```bash
cd web && npm ci && cd ..
docs/research/scripts/hidden-tab-lab.sh docs/research/scripts/out-hidden-tab both all 3 --full --verify
```

- **Kiến trúc script đo ([hidden-tab-lab.mjs](scripts/hidden-tab-lab.mjs)):**
  - `web/lab/webmMuxer.ts` sinh 5 fixture WebM (VP8 + Opus 24 fps, dùng WebCodecs ngay trong browser): `sample-gop1s.webm` (360p GOP 1 s), `sample-gop1s-mse.webm` (MSE clusters, 360p GOP 1 s), `sample-720p-gop4s.webm` (720p GOP 4 s), `sample-gop8s.webm` (360p GOP 8 s > 5.5 s), và `sample-video-only.webm` (360p GOP 1 s không track audio).
  - [win-window.ps1](scripts/win-window.ps1) điều khiển cửa sổ Win32 thật (`ShowWindow`, `SetWindowPos`, WinForms cover window `BekoOcclusionCover`, gửi phím `Ctrl+2`/`Ctrl+Tab`/`Ctrl+1`).
  - Mỗi phép đo Client Playback và WebRTC ghi đồng thời: `visibilitychange`/`focus`/`blur`, `HTMLVideoElement.requestVideoFrameCallback` (`rVFC`, kèm `width`/`height` từng frame), `getVideoPlaybackQuality()` mỗi `500 ms`, `RTCPeerConnection.getStats()` mỗi `500 ms`, và timer sampling ở `mainInterval` (`100 ms`), `mainChained` (`setTimeout` nối đuôi), `scheduled` (`setTimeout` độ sâu 0), và `Dedicated Worker` (`web/lab/hiddenTabWorker.ts`).

### Kết quả 1 — Page Visibility & Native Window Occlusion (`3` lần lặp)

| Tình huống cửa sổ | Chrome `158.0.8127.108` (`3/3`) | Edge `159.0.4402.55` (`3/3`) | Cơ chế Chromium `[C1]` `[C2]` |
|---|---|---|---|
| Mất focus cạnh bên (`UNFOCUS_BESIDE`) | `visible`, `hasFocus = false` (`3/3`) | `visible`, `hasFocus = false` (`3/3`) | Không thuộc occlusion; chỉ đổi focus |
| Che một phần, chừa 200 px mép phải (`COVER_PARTIAL`) | `visible`, `hasFocus = false` (`3/3`) | `visible`, `hasFocus = false` (`3/3`) | `unoccluded_desktop_region_` vẫn khác rỗng → `VISIBLE` |
| Che kín 100% (`COVER_FULL`) | `hidden` trong **`31.4` / `32.0` / `32.5 ms`** | `hidden` trong **`32.7` / `33.4` / `32.5 ms`** | `kUpdateOcclusionDelayMin = 16 ms`, `Max = 100 ms` → `OCCLUDED` → `visibilityState = "hidden"` |
| Thu nhỏ cửa sổ (`MINIMIZE`) | `hidden` (`3/3`) | `hidden` (`3/3`) | `Window::OcclusionState::HIDDEN` |
| Chuyển sang tab khác (`Ctrl+2`) | `hidden` (`3/3`, `~158–176 ms` tính cả phím Win32) | `hidden` (`3/3`, `~158–180 ms` tính cả phím Win32) | `WebContentsImpl::WasHidden()` |

### Kết quả 2 — Client Playback (`<video>` HTTP Range & MediaSource, 24 fps)

| Kịch bản | Chrome 158 (đo `hidden-tab-chrome.json`) | Edge 159 (đo `hidden-tab-edge.json`) | Giải thích từ nguồn Chromium |
|---|---|---|---|
| Có tiếng, GOP 1 s, ẩn ngắn `3 s` (`3` lần) | Không pause (`0/3`); `rVFC` khi ẩn `0`; playhead tiến `3.002–3.012 s`; recovery **`1.0 / 3.0 / 3.8 ms`** (mean `2.60 ms`) | Không pause (`0/3`); `rVFC` khi ẩn `0`; playhead tiến `2.998–3.008 s`; recovery **`2.3 / 9.4 / 10.1 ms`** (mean `7.27 ms`) | Audio giữ pipeline không pause (`ShouldPausePlaybackWhenHidden() == false`); dưới `10 s` video track chưa bị tắt `[C3]`. |
| Có tiếng, 360p GOP 1 s, ẩn dài `12.5 s` (`3` lần) | Không pause; 0–10 s `237` frame, **sau 10 s `totalFramesDeltaAfter10s = 0` (`3/3`)**; recovery **`0.8 / 2.0 / 5.1 ms`** (mean `2.63 ms`) | Không pause; 0–10 s `237–238` frame, **sau 10 s `0` frame (`3/3`)**; recovery **`0.2 / 0.3 / 7.3 ms`** (mean `2.60 ms`) | Timer **`base::Seconds(10)`** trong `UpdateBackgroundVideoOptimizationState()` tắt video track (`video_keyframe_distance_average < 5500 ms`) `[C3]`. |
| Có tiếng, 720p GOP 4 s, ẩn dài `12.5 s` (`3` lần) | Không pause; **sau 10 s `0` frame (`3/3`)**; recovery **`0.8 / 62.3 / 63.8 ms`** (p50 `62.3 ms`, mean `42.30 ms`) | Không pause; **sau 10 s `0` frame (`3/3`)**; recovery **`63.6 / 64.8 / 65.0 ms`** (p50 `64.8 ms`, mean `64.47 ms`) | Khi bật lại track (`SelectedVideoTrackChanged`), bộ giải mã seek keyframe gần nhất trước `currentTime` nên GOP dài 4 s tốn ~62–65 ms giải mã bù `[C3]`. |
| Có tiếng, GOP 1 s, **che kín cửa sổ** `12.5 s` (`2` lần) | Ẩn sau `32.5 / 34.7 ms`; **sau 10 s `0` frame (`2/2`)**; recovery `5.4 / 6.9 ms` | Ẩn sau `32.1 / 32.5 ms`; **sau 10 s `0` frame (`2/2`)**; recovery `4.5 / 7.6 ms` | Native occlusion kích hoạt đúng chuỗi optimization như chuyển tab `[C1]`. |
| Có tiếng, 360p **GOP 8 s** (> 5.5 s), ẩn `12.5 s` (`3` lần) | Không pause; **sau 10 s vẫn giải mã `31 / 32 / 37` frame (`3/3`)**; recovery `0 / 1.8 / 4.5 ms` | Không pause; **sau 10 s vẫn giải mã `38 / 37 / 38` frame (`3/3`)**; recovery `2.1 / 2.7 / 3.6 ms` | Vượt ngưỡng `kMaxKeyframeDistanceToDisableBackgroundVideo = 5500 ms`, tránh chậm resume quá lâu nên **giữ decode ngầm** `[C3]`. |
| **`muted=true` từ đầu**, ẩn `4 s` (`3` lần) | **Tự `pause()` ngay khi ẩn (`3/3`)**; playhead chỉ nhích `0.264–0.283 s` → **tụt `4237.3–4253.6 ms`**; tự resume khi quay về (`0.6–28.4 ms`) | **Tự `pause()` (`3/3`)**; playhead nhích `0.269–0.291 s` → **tụt `4223.2–4252.4 ms`**; tự resume (`3.7–28.4 ms`) | `HasUnmutedAudio()` trả `false` vì `WasAlwaysMuted() == true` → Chromium pause hoàn toàn `[C3]`. |
| Phát có tiếng `800 ms` rồi **mute sau**, ẩn `4 s` (`3` lần) | **KHÔNG pause (`0/3`)**; playhead tiến `3.999–4.001 s`; recovery `2.5 / 5.3 / 8.3 ms` | **KHÔNG pause (`0/3`)**; playhead tiến `4.000 s`; recovery `2.5 / 5.5 / 9.0 ms` | Do từng unmuted (`WasAlwaysMuted() == false`), `preserve_audio` vẫn `true` dù hiện tại đang mute `[C3]`. |
| Video **không có audio track**, ẩn `4 s` (`3` lần) | **Tự `pause()` (`3/3`)**; playhead **tụt `4234.2–4256.0 ms`**; tự resume (`9.4–26.7 ms`) | **Tự `pause()` (`3/3`)**; playhead **tụt `4233.2–4252.9 ms`**; tự resume (`11.1–12.9 ms`) | `HasAudio() == false` → `ShouldPausePlaybackWhenHidden()` trả `true` `[C3]`. |
| **MSE** finite duration, có tiếng, GOP 1 s, `12.5 s` (`2` lần) | Không pause; **sau 10 s `0` frame (`2/2`)**; recovery `0.1 / 1.5 ms` | Không pause; **sau 10 s `0` frame (`2/2`)**; recovery `0.6 / 1.1 ms` | MSE finite (`!IsStreaming()`) chịu cùng logic tắt track sau `10 s` như file tĩnh `[C3]`. |
| **Picture-in-Picture** (`PiP`), có tiếng, `12.5 s` (`1` lần) | `rVFC` giữ **`24.02 fps`** (`296` frame); sau 10 s vẫn chạy `48` frame; playhead lag `6.9 ms` | `rVFC` giữ **`24.04 fps`** (`296` frame); sau 10 s vẫn chạy `48` frame; playhead lag `20.1 ms` | `IsInVideoPictureInPicture()` miễn hoàn toàn cả pause và tắt video track `[C3]`. |

### Kết quả 3 — Server Stream (`<video srcObject>` WebRTC 640×360@30 fps + Opus)

| Kịch bản | Chrome 158 (`hidden-tab-chrome.json`) | Edge 159 (`hidden-tab-edge.json`) | Cơ chế Chromium `[C4]` `[C5]` `[C6]` |
|---|---|---|---|
| Ẩn tab `8 s` (`3` lần) | Không pause (`0/3`); **`rVFC = 0`**; track vẫn `enabled=true, live`; **vẫn decode `29.33–29.47 fps`**; drop `233–236` frame; recovery **`2.5 / 3.9 / 5.3 ms`** | Không pause (`0/3`); **`rVFC = 0`**; **vẫn decode `29.32–29.47 fps`**; drop `234–236` frame; recovery **`0.1 / 20.6 / 44.3 ms`** | `OnPageHidden()` gọi `SetRenderFrameSuspended(true)` và `SetIsPageVisible(false)`, `VideoFrameSubmitter::ShouldSubmit()` ngừng đẩy compositor nên `rVFC` dừng, nhưng pipeline WebRTC desktop vẫn decode và `WebMediaPlayerMSCompositor` bỏ frame quá hạn `>50 ms`. |
| **Che kín cửa sổ** `8 s` (`2` lần) | Ẩn sau `32.0 / 30.9 ms`; `rVFC = 0`; decode `29.43 / 29.28 fps`; drop `224`; recovery `12.8 / 20.9 ms` | Ẩn sau `31.9 / 32.7 ms`; `rVFC = 0`; decode `29.33 / 29.29 fps`; drop `224`; recovery `33.1 / 58.5 ms` | Native occlusion tác động y hệt ẩn tab lên `VideoFrameSubmitter`. |
| `<video muted>` WebRTC, ẩn `6 s` (`3` lần) | **Không pause (`0/3`)**; `rVFC = 0`; decode `29.45–29.59 fps`; recovery `12.1 / 13.1 / 19.5 ms` | **Không pause (`0/3`)**; `rVFC = 0`; decode `29.43–29.60 fps`; recovery `19.4 / 28.7 / 39.3 ms` | WebMediaPlayerMS trên desktop **không auto-pause** khi hidden (`#if BUILDFLAG(IS_ANDROID)` chỉ bật trên Android) `[C4]`. |
| **PiP** WebRTC, ẩn `6 s` (`1` lần) | `rVFC` giữ **`29.40 fps`** (`171` frame); drop **`0`**; recovery `7.9 ms` | `rVFC` giữ **`29.53 fps`** (`172` frame); drop **`0`**; recovery `12.8 ms` | `in_picture_in_picture` giữ `SetIsPageVisible(true)` và không suspend render `[C4]`. |
| Away **hạ `Variant` `160×90@10 fps`** `6 s` rồi khôi phục `640×360@30 fps` (`3` lần) | Lúc ẩn decode còn **`10.73–10.91 fps`** (`59–60` frame vs `220`); về tab: frame đầu **`106.1 / 108.9 / 111.5 ms`**; **frame full-res 360p đầu tiên `415.4 / 420.2 / 424.1 ms`** (mean `419.90 ms`) | Lúc ẩn decode **`10.55–10.72 fps`** (`58–59` frame); về tab: frame đầu **`20.8 / 24.8 / 85.3 ms`**; **frame full-res 360p đầu tiên `399.9 / 418.7 / 420.9 ms`** (mean `413.17 ms`) | Tiết kiệm cả băng thông & CPU decode phía client nhờ SFU hạ nguồn, đánh đổi ~`400–424 ms` đợi frame full-res đầu tiên sau khi nâng cấp trở lại. |
| Away **dừng video giữ audio** `6 s` rồi mở lại (`3` lần) | Lúc ẩn chỉ `7` frame sót lúc chuyển tiếp, **audio giữ `275–276` gói** (lag `-2.4..20.7 ms`); về tab hiện hình lại **`377.1 / 403.2 / 407.5 ms`** (mean `395.93 ms`) | Lúc ẩn `7–8` frame sót lúc chuyển tiếp, **audio giữ `275` gói** (lag `8.0..31.0 ms`); về tab hiện hình lại **`375.8 / 378.1 / 399.9 ms`** (mean `377.60 ms`) | Cắt tối đa CPU giải mã & bitrate video khi Away; khi quay lại mất ~`376–408 ms` đợi khôi phục frame đầu. |

### Kết quả 4 — JS Timer Throttling (`100 ms` target & hẹn giờ `2500`/`5000 ms`, chế độ `--full`)

| Điều kiện tab | Main `setInterval` (60 s đầu / sau 60 s) | Main `setTimeout` chuỗi | Lệch hẹn giờ (độ sâu 0) | Dedicated Web Worker | Cơ chế Chromium `[C7]`–`[C12]` |
|---|---|---|---|---|---|
| Hiển thị (`visible_baseline`, `4 s`) | Chrome p50 `99.2` (mean `100.28`); Edge p50 `105.3` (mean `100.28`) ms | Chrome p50 `108.5`; Edge p50 `107.1` ms | — | Chrome mean `100.27`; Edge mean `100.26` ms | Không throttle |
| Ẩn + **WebSocket im lặng** (`155 s`) | 60 s đầu: Chrome p50 **`997.5`** (max `1013.5`); Edge p50 **`1000.1`** (max `1013.8`) ms. Sau 60 s: Chrome **`58,992.9 ms`**, Edge **`15,996.3–60,007.3 ms`** | Trùng chu kỳ **`~59–60 s`** sau mốc 60 s | `5000 ms` trễ `+273.9..+840.2 ms`; `2500 ms` trễ `+796.5 ms` (Chrome), `+410.0 ms` (Edge) | **Không bị throttle:** sau 60 s (`956` ticks): Chrome p50 **`94.5 ms` (mean `100.00`, max `111.5 ms`)**, Edge p50 **`104.9 ms` (mean `100.00`, max `110.6 ms`)** | `WebSocketChannelImpl` chỉ chặn BFCache `[C12]`. Main thread vào intensive `1/phút` sau `60 s` `[C8]`; `kDedicatedWorkerThrottling` tắt mặc định `[C8]` `[C9]`. |
| Ẩn + **WebRTC `RTCDataChannel` mở** (`72 s`) | Cả trước & sau 60 s giữ **`1 Hz`**: sau 60 s Chrome p50 `998.0` (max `1011.8 ms`), Edge p50 `1000.1` (max `1008.8 ms`) | Giữ **`1 Hz`** (`~1000 ms`) | `5000 ms` trễ `+947.3 ms` (Chrome) / `+657.9 ms` (Edge); `2500 ms` trễ `+907.6` / `+641.8 ms` | Không bị throttle: sau 60 s Chrome **`100.06 ms`**, Edge **`100.01 ms`** mean | `RTCDataChannel` đăng ký `DisableAggressiveThrottling` (`[C11]`), miễn `1/phút` nhưng vẫn bị kẹp `1 Hz`. |
| Ẩn + **phát audio** (`12 s`) | Chrome p50 **`94.7`** (mean `100.12 ms`); Edge p50 **`102.2`** (mean `100.03 ms`) | Chrome p50 `108.8`; Edge p50 `107.7 ms` | `5000 ms` trễ `+8.9 ms` (Chrome), `+9.6 ms` (Edge) | Chrome **`100.11 ms`**, Edge **`100.03 ms`** mean | Âm thanh tắt throttling hoàn toàn và giữ thêm `kRecentAudioDelay = 30 s` sau khi dừng `[C7]`. |

**Tác động trực tiếp lên Drift Correction & hẹn giờ trong Beko:**

- Ở chế độ `drift-and-resync.md` (cập nhật định kỳ mỗi ~200–500 ms hoặc 1 s, đồng bộ lúc audio bị tắt tiếng / media đang tạm dừng / Server chỉ bật WebSocket SignalR), nếu chạy `setInterval` trên main thread thì:
  - Khi còn kết nối WebRTC (`RTCDataChannel` hoặc live `MediaStreamTrack`), chu kỳ bị ép tối thiểu **`1000 ms`** nếu không có audio (đủ chậm nếu cần chỉnh từng 200 ms lúc audio mute, hoặc lệch `~600–950 ms` với một lệnh `setTimeout`).
  - Khi ở Client Playback đang im lặng (vd chờ seek / audio tạm tắt > 30 s + hết grace period `60 s`) chỉ có WebSocket SignalR, main-thread Drift Correction **đóng băng tới `60,000 ms` giữa các lần chạy**.
- Ngược lại, **Dedicated Web Worker hoàn toàn giữ nhịp `100 ms` (`max ≤ 111.5 ms`) trong suốt > 155 s tab ẩn không audio**, nên là nơi an toàn duy nhất để giữ ticker Drift Correction và timeout hẹn giờ độc lập với trạng thái media hay occlusion.

### Sai số của phép đo và giới hạn lab

- **Bước poll `getVideoPlaybackQuality()` (`500 ms`):** cột `playheadLagMs` ở kịch bản Client Playback phản ánh độ lệch giữa hai mốc lấy mẫu `qBefore` (trước `hiddenStartMs` tối đa `500 ms`) và `qEndHidden` (lúc `hiddenEndMs - 200 ms`), do đó tồn tại sai số cố định `~500–540 ms` với các file không bị pause (`3.00–3.01 s` tiến thực tế trong `3.0 s` ẩn). Kết luận "không pause" dựa trên `paused === false` và `currentTimeAdvanceS ≈ hiddenMs / 1000`, phân biệt tách bạch với kịch bản tự pause (`currentTimeAdvanceS ≈ 0.27 s`, lag `> 4220 ms`).
- **Độ trễ điều khiển cửa sổ Win32 (`CTRL_KEY`):** chuyển tab qua phím tắt mất `156–189 ms` (từ mốc gửi lệnh tới event `visibilitychange`), còn che cửa sổ `COVER_FULL` mất `30.9–38.2 ms`. Mọi mốc `recoveryFirstFrameMs` và `fullResRecoveryMs` đều tính từ timestamp thực tế khi `visibilitychange` chuyển về `"visible"`, không cộng nhầm thời gian phím tắt; sai số tối đa tương ứng 1 chu kỳ VSync hiển thị (`~16.7 ms` tại màn hình 60 Hz).
- **WebRTC trong một tiến trình Sender nội bộ:** Sender và Viewer chạy trên cùng máy qua ICE loopback (RTT < 1 ms), và lệnh hạ/tăng `Variant` là giả lập phía Sender sau `400 ms` khi Away và ngay khi về tab. Trên mạng thực + SFU Go/Pion, thời gian phục hồi full-res (`399.9–424.1 ms` trong lab) sẽ cộng thêm RTT tín hiệu yêu cầu PLI/FIR và thời gian chờ keyframe đầu của encoder/SFU.
- **Thử nghiệm tính năng Edge Sleeping Tabs:** chính sách chính thức của Microsoft Edge (`SleepingTabsEnabled` bật mặc định, `SleepingTabsTimeout` mặc định `900 s` = 15 phút, tối thiểu `30 s`, kèm heuristic bỏ qua tab đang phát audio hoặc stream video `[S6]` `[S7]`). Lab đo tới `155 s` nên chưa chạm mốc mặc định `15 phút` của tab im lặng hoàn toàn.

## Phương án

Chia làm 4 quyết định thiết kế ghép lại thành luồng `Away` trọn vẹn:

### 1. Phát hiện `Away` và quy tắc miễn Picture-in-Picture

| Phương án | Cách làm | Ưu điểm | Nhược điểm |
|---|---|---|---|
| **A1 — `visibilitychange` + debounce + lọc PiP (Đề xuất)** | Xem Viewer có khả năng Away khi `document.visibilityState === "hidden"` và `document.pictureInPictureElement === null` duy trì liên tục quá `AWAY_DEBOUNCE_MS` (`1000 ms`). Nếu mở PiP trước hoặc trong lúc tab ẩn (`enterpictureinpicture`), huỷ/hoãn trạng thái Away; nếu thoát PiP (`leavepictureinpicture`) khi tab vẫn đang `hidden`, bắt đầu tính Away lại. Không dùng `window.onblur` / `hasFocus`. | Khớp 100% `sync-policy.md` mục 11–12; tránh chuyển nhầm khi mất focus cạnh bên hay che một phần; lọc các cú Alt+Tab lướt nhanh `< 1 s` tránh spam Coordinator/SFU; xử lý đồng nhất cả chuyển tab, thu nhỏ, lẫn che kín cửa sổ Windows (`~32 ms`). | Nếu người dùng cố tình bật app khác che kín 100% cửa sổ Beko thì sau `1 s` cũng tính là Away (đúng ngữ nghĩa "không còn nhìn thấy video"). |
| **A2 — Không debounce tại `visibilitychange`** | Gửi `Away` ngay tại event `visibilitychange -> hidden`. | Không trễ 1 s khi chuyển tab. | Người dùng Alt+Tab xem tin nhắn ~0.5 s cũng kích hoạt SFU hạ/tắt video rồi bật lại (`~400 ms` chờ keyframe khi về), gây nhấp nháy chất lượng và tăng tải PLI trên Coordinator/SFU. |

### 2. Xử lý media theo Delivery Mode và ngăn trình duyệt tự `pause()` sai ý đồ

| Phương án | Cách làm | Ưu điểm | Nhược điểm |
|---|---|---|---|
| **B1 — Thả mặc định trình duyệt** | Không can thiệp gì khi ẩn; để Chrome/Edge tự giữ audio ở Client Playback (hoặc tự tắt video sau 10 s nếu GOP ≤ 5.5 s) và vẫn gửi/decode 30 fps ở Server Stream. | Code tối giản, không cần giao tiếp SFU khi Away. | 1) **Vi phạm `sync-policy.md` / `quality.md` ở Server Stream:** Viewer bật mức tiết kiệm hoặc máy yếu vẫn tải & decode `29.4 fps` vô ích rồi vứt frame. 2) **Lỗi ẩn ở Client Playback:** nếu Viewer bấm mute trước khi video chạy (`muted=true` từ đầu), Chrome/Edge **tự `pause()` ngay khi ẩn tab**, tụt playhead `4.2 s` sau `4 s` ẩn, sai yêu cầu "âm thanh vẫn chạy" và làm người dùng phải resync khi về tab! |
| **B2 — Chủ động theo `(Delivery Mode, mức tiết kiệm)` + bảo toàn playhead Client (Đề xuất)** | 1) **Client Playback:** luôn phát dưới trạng thái unmuted ở tầng `<video>` khi tab có tương tác, thực hiện mute UI bằng Web Audio `GainNode = 0` (hoặc giữ track audio không bị `WasAlwaysMuted()`), chỉ dùng `element.muted` nếu autoplay ban đầu bị chặn rồi gỡ ngay khi có user gesture. Không tự gọi `video.pause()` và **không ép transcode** khi Away (`sync-policy.md` mục 13, `quality.md` mục 23): lựa chọn `Mức thấp nhất hiện có` bị khoá kèm lý do `"chỉ có bản gốc; trình duyệt sẽ tự tiết kiệm khi tab ẩn"`, còn trình duyệt sẽ tự dừng `rVFC` ngay và tắt video track sau `10 s` nếu GOP ≤ 5.5 s. 2) **Server Stream:** gửi sự kiện `Away` kèm mức tiết kiệm Viewer chọn (`Chỉ âm thanh` / `Mức thấp nhất hiện có` / `Giữ nguyên`) lên Coordinator; với **"Mức thấp nhất hiện có"**, SFU chuyển track video sang `Variant` / layer và fps thấp nhất (vd 180p/90p@10fps); với **"Chỉ âm thanh"**, SFU tạm dừng forward video RTP (giữ audio RTP). | Khớp hoàn toàn `sync-policy.md` 13–14 và `quality.md` 23; không bao giờ bị browser auto-pause tụt playhead; cắt ~67% frame hoặc ~100% băng thông video ở Server Stream tùy chọn của Viewer. | Cần Worker giữ nhịp sync và khoảng ổn định `~400 ms` khi quay lại ở Server Stream để khôi phục full-res / bật lại video track. |

### 3. Giữ nhịp Drift Correction & hẹn giờ bất chấp timer throttling

| Phương án | Cách làm | Ưu điểm | Nhược điểm |
|---|---|---|---|
| **C1 — Timer trên Main Thread (kèm silent Web Audio hoặc RTCDataChannel)** | Chạy `setInterval` Drift Correction trên main thread; chấp nhận bị throttle `1 Hz` (nếu có `RTCDataChannel`) hoặc chạy một `AudioBufferSourceNode` im lặng để lách throttle. | Không cần thêm file Worker. | `RTCDataChannel` vẫn kẹp **`1 Hz`**; chạy audio ngầm giả mạo ("silent audio hack") bật biểu tượng loa trên tab gây hiểu lầm cho người dùng và trái nguyên tắc *"Không ai bị bất ngờ"*, đồng thời không áp dụng sạch cho Client Playback khi người dùng thật sự tắt audio. |
| **C2 — Ticker trong Dedicated Web Worker (Đề xuất)** | Đưa bộ đếm nhịp định kỳ cho Drift Correction và timer kiểm tra ngưỡng vào **Dedicated Web Worker** (`100–250 ms` ổn định), giao tiếp sang main thread qua `postMessage`; main thread khi tab `hidden` chỉ cập nhật offset/drift mỗi tick đến hạn (hoặc đánh dấu khi cần can thiệp âm thanh/rate) thay vì tự đặt `setInterval`/`setTimeout`. | Đo thực tế trên **Chrome 158 và Edge 159** xác nhận Worker giữ đúng **`100.0 ms` mean (`max 111.5 ms`)** sau `>155 s` ngay cả khi tab hoàn toàn im lặng không audio, không hiện icon loa giả, cô lập khỏi DOM và dễ test thuần. | Tốn 1 Web Worker gọn (~10–20 KB); khi `page` gọi `requestVideoFrameCallback` ở main thread lúc `hidden`, `rVFC` vẫn ngừng nên logic Drift Correction lúc Away dùng audio clock (`currentTime`) + server clock offset thay vì dựa vào `rVFC` (đúng với [skew-measurement.md](skew-measurement.md)). |

### 4. Phục hồi khi quay lại tab & miễn `Lagging Viewer`

| Phương án | Cách làm | Ưu điểm | Nhược điểm |
|---|---|---|---|
| **D1 — Bật kiểm tra Skew/Lagging ngay tại sự kiện `visible`** | Ngay khi `visibilityState === "visible"`, gọi SFU nâng chất lượng lại và tính Skew + phân loại `Lagging Viewer` lập tức. | Nhanh phát hiện Viewer thật sự lag sau khi quay lại. | Ở Server Stream, `fullResRecoveryMs` mất `399.9–424.1 ms` (pause video mất `375.8–407.5 ms`), Client GOP 4 s mất tới `65 ms` decode bù — tính ngay sẽ gắn nhầm nhãn `Lagging Viewer` hoặc trigger resync oan ngay khi vừa mở tab. |
| **D2 — Cửa sổ ổn định `AWAY_RETURN_*_SETTLE_MS` (Đề xuất)** | Khi quay lại `visible` (hoặc bấm vào PiP lúc rời), gửi `Back`/`Visible` cho Coordinator: nếu Server Stream có hạ/dừng video, yêu cầu SFU gửi keyframe khôi phục `Variant` gốc; giữ cờ miễn `Lagging` trong lúc chuyển về tối đa `AWAY_RETURN_WEBRTC_SETTLE_MS` (`800 ms`, kết thúc sớm ngay khi `rVFC` nhận frame đạt kích thước `Variant` đích) hoặc `AWAY_RETURN_CLIENT_SETTLE_MS` (`200 ms` với Client Playback). | Tránh tuyệt đối false-positive `Lagging`, vừa có cửa sổ chờ khớp chặt số đo (`≤ 74 ms` Client, `≤ 424 ms` Server Stream cộng biên keyframe/RTT). | Trễ đánh giá `Lagging` thêm tối đa `200–800 ms` ngay khoảnh khắc vừa chuyển tab về (không ảnh hưởng trải nghiệm vì video vừa hiển thị keyframe ổn định). |

## Tuỳ chọn đưa vào app

Theo nguyên tắc *"mọi phương án tìm được bày thành tuỳ chọn kèm trade-off; máy/trình duyệt không kham nổi thì cho mitigation"*, đề xuất bảng tuỳ chọn (chỉ áp cho bản thân Viewer, không ảnh hưởng phòng khác):

| Tuỳ chọn (Settings / Player) | Giá trị | Trade-off | Mitigation khi máy/mạng yếu |
|---|---|---|---|
| **Tiết kiệm khi Away — Server Stream** ([quality.md](../product/quality.md#L52-L54)) | `Chỉ âm thanh` / `Mức thấp nhất hiện có` (mặc định theo `sync-policy.md` mục 13) / `Giữ nguyên` | `Giữ nguyên`: quay lại nhanh nhất (`0.1–58.5 ms`), nhưng lúc ẩn vẫn tốn băng thông + CPU decode ~`29.4 fps`. `Mức thấp nhất hiện có`: giảm mạnh bitrate/decode (~`10.7 fps` ở `160×90@10 fps` trong lab), quay lại full-res mất ~`400–424 ms` + RTT. `Chỉ âm thanh`: tiết kiệm ~100% video, quay lại hiện hình mất ~`376–408 ms`. | Máy CPU yếu hoặc mạng chậm chọn `Chỉ âm thanh` để ưu tiên không rớt tiếng phòng. |
| **Tiết kiệm khi Away — Client Playback** ([quality.md](../product/quality.md#L52-L54)) | `Chỉ âm thanh` / `Giữ nguyên` (`Mức thấp nhất hiện có` khoá: *"chỉ có bản gốc; trình duyệt sẽ tự tiết kiệm khi tab ẩn"*) | Không ép transcode (`sync-policy.md` mục 13): trình duyệt tự dừng `rVFC` ngay và tự tắt video track sau `10 s` nếu GOP ≤ 5.5 s, quay lại `0.1–10.1 ms` (GOP 1 s) hoặc `62–65 ms` (720p GOP 4 s). Nếu file **GOP > 5.5 s** (`8 s` trong lab), trình duyệt tự giữ decode video ngầm suốt thời gian ẩn. | Không `pause()` `<video>` để không tụt playhead; nếu file GOP > 5.5 s trên máy quá yếu, gợi ý Viewer chuyển sang `Server Stream` (`Chỉ âm thanh` khi Away) hoặc dùng `Variant` đã transcode GOP ngắn (theo [transcode-variants.md](transcode-variants.md)). |
| **Ngưỡng vào Away (`AWAY_DEBOUNCE_MS`)** | `0 ms` / `1000 ms` (mặc định UX) / `3000 ms` | `0 ms`: chuyển tab là áp dụng tiết kiệm ngay; `1000–3000 ms`: tránh nhấp nháy khi Alt+Tab lướt nhanh kiểm tra tin nhắn. | Máy nóng/pin yếu có thể hạ về `0 ms` hoặc `500 ms`. |
| **Chú thích UX bắt buộc ("Không ai bị bất ngờ")** | Breadcrumb khi quay lại (`sync-policy.md` mục 14, dòng 62) & ghi chú khi khoá/mute | Mỗi lần quay lại sau khi hình bị giảm, hiện breadcrumb không tự biến mất: *"Lúc bạn ở tab khác, hình đã được giảm chất lượng · [Tắt tính năng này] [Cài đặt] [Đừng nhắc lại]"*, cùng ghi chú giai đoạn khi hình đang hồi lại (`~400 ms` ở Server Stream). Nếu Viewer mute trước lúc phát, UI giữ audio pipeline qua `GainNode = 0` thay vì DOM `muted` để tránh Chrome/Edge tự `pause()`. | — |

## Đề xuất & Named Constants

Tóm tắt kiến trúc đề xuất cho câu chuyện `#14`:

1. **Dò Away bằng `visibilityState === "hidden"`** + kiểm tra không ở PiP (`document.pictureInPictureElement === null`) + debounce `AWAY_DEBOUNCE_MS = 1_000`. Tuyệt đối không dùng `blur`/`hasFocus`.
2. **Bảo vệ Client Playback khỏi auto-pause:** không để `<video>` ở trạng thái `WasAlwaysMuted() === true` hay thiếu audio track bị tự pause âm thầm; nếu là file `video-only`, nhận diện sớm khả năng tự pause của trình duyệt để cảnh báo hoặc đặt Worker clock chủ động gọi `play()`/seek bù khi quay lại tab.
3. **Bật mitigation Server Stream tại SFU theo lựa chọn Viewer** (`Mức thấp nhất hiện có` = chuyển `Variant`/layer thấp nhất và fps thấp nhất; `Chỉ âm thanh` = tạm dừng forward video RTP giữ audio; Client Playback khoá `Mức thấp nhất hiện có` kèm lý do không ép transcode).
4. **Đặt Drift Correction ticker trong Dedicated Web Worker** để tránh rơi vào 1 Hz hay 60 s intensive throttling.
5. **Miễn `Lagging Viewer` khi đang Away và trong cửa sổ phục hồi về tab** (`AWAY_RETURN_CLIENT_SETTLE_MS`, `AWAY_RETURN_WEBRTC_SETTLE_MS`), kết thúc sớm khi nhận frame `rVFC` đúng độ phân giải đích.

**Named constants đề xuất (đặt ở một file cấu hình trong `web/src/lib/`):**

| Constant | Giá trị | Phân loại & Nguồn |
|---|---|---|
| `CHROMIUM_BG_DISABLE_VIDEO_DELAY_MS` | `10_000` | Hằng số Chromium: `UpdateBackgroundVideoOptimizationState()` (`base::Seconds(10)`) `[C3]` |
| `CHROMIUM_MAX_KEYFRAME_DISTANCE_MS` | `5_500` | Hằng số Chromium: `kMaxKeyframeDistanceToDisableBackgroundVideo` (`5500 ms`) `[C3]` |
| `CHROMIUM_DEFAULT_THROTTLED_INTERVAL_MS` | `1_000` | Hằng số Chromium: `kDefaultThrottledWakeUpInterval` (`1 s`) `[C7]` |
| `CHROMIUM_INTENSIVE_THROTTLED_INTERVAL_MS` | `60_000` | Hằng số Chromium: `kIntensiveThrottledWakeUpInterval` (`1 min`) `[C7]` |
| `CHROMIUM_INTENSIVE_GRACE_LOADED_MS` | `60_000` | Hằng số Chromium: `kIntensiveWakeUpThrottling_GracePeriodSecondsLoaded_Default` (`60 s`) `[C8]` |
| `CHROMIUM_RECENT_AUDIO_DELAY_MS` | `30_000` | Hằng số Chromium: `kRecentAudioDelay` (`30 s`) `[C7]` |
| `CHROMIUM_OCCLUSION_POLL_MAX_MS` | `100` | Hằng số Chromium: `kUpdateOcclusionDelayMax` (`100 ms`; đo `30.9–38.2 ms`) `[C1]` |
| `AWAY_DEBOUNCE_MS` | `1_000` | **Lựa chọn UX** (lớn hơn hẳn độ trễ occlusion `~35 ms` và đủ lọc lướt Alt+Tab `< 1 s`) |
| `AWAY_RETURN_CLIENT_SETTLE_MS` | `200` | **Từ số đo + biên an toàn:** max Client recovery đo được `65.0 ms` (720p GOP 4 s Edge), gấp ~3x phòng biến thiên decode |
| `AWAY_RETURN_WEBRTC_SETTLE_MS` | `800` | **Từ số đo + biên an toàn:** max full-res recovery đo được `424.1 ms` (Chrome) / `420.9 ms` (Edge) và video-resume `407.5 ms` ở loopback, cộng biên cho RTT & PLI/FIR trên mạng LAN/WAN |

### Đánh giá ADR và `docs/scenarios.md`

- **Có cần ADR không?** **Chưa cần ADR mới.** Theo [ADR 0001](../adr/0001-coordinator-owns-room-state.md), Coordinator giữ toàn bộ state của Room; việc trình duyệt phát hiện `visibilityState`, chạy Drift Correction trong Dedicated Worker, và gửi trạng thái `Away` lên Coordinator qua SignalR hoàn toàn nằm trong kiến trúc hiện tại. Nếu `#14` hoặc story media-server bổ sung endpoint/field REST `/v1` cho phép Coordinator yêu cầu SFU Go/Pion pause/chuyển `Variant` theo từng Viewer, đội sẽ cập nhật [service-boundary.md](service-boundary.md) khi thiết kế contract đó.
- **`docs/scenarios.md`:** Repo hiện **chưa có file `docs/scenarios.md`** (việc dựng kịch bản chuẩn thuộc backlog `#24`). Ghi chú mục tiêu Skew để đưa vào `docs/scenarios.md` sau này: dưới trần tham khảo chung `~100 ms p99` ở trạng thái xem bình thường, **Viewer ở trạng thái `Away` hoặc đang trong cửa sổ phục hồi (`AWAY_RETURN_*_SETTLE_MS`) không áp trần Skew video và không bị đánh dấu `Lagging Viewer`**; riêng đường âm thanh trong Client Playback và Server Stream vẫn bám đồng bộ (`playheadLag` đo được ở Client khi không pause là ổn định liên tục, và ở Server Stream audio RTP vẫn giữ liên tục trong ngưỡng lệch `-2.4..31.0 ms` qua chu kỳ 6 s).

## Câu hỏi còn mở

1. **Xử lý file `video-only` ở Client Playback khi tab ẩn:** Chrome và Edge bắt buộc `pause()` bất kỳ `<video>` nào không có track âm thanh khi tab ẩn (`video_only_4s` tụt playhead `4.23–4.26 s`). Đề xuất mặc định theo nguyên tắc *Chất lượng tốt nhất và Skew thấp nhất là ưu tiên*: khi phát `Client Playback` cho file không có track audio, bọc phát hoặc ghép một `AudioContext` silent stream / thông báo rõ nếu tab ẩn sẽ tự seek bù playhead ngay khi quay về tab (thay vì làm phòng chờ); cần xác nhận lại hành vi seek bù khi làm `#14`.
2. **Tương tác giữa `Sleeping Tabs` (Edge) khi tab hoàn toàn im lặng lâu (`> 15 phút`) và `Break Request`:** Nếu phòng đang tạm dừng (`Break Request` / Host pause) lâu quá 15 phút và Viewer bật sẵn mức tiết kiệm hoặc không phát âm thanh, Edge có thể đưa tab vào trạng thái ngủ (ngắt SignalR/WebRTC sau `900 s` hoặc `30 s` nếu chính sách doanh nghiệp cấu hình). Đề xuất mặc định: xem sự kiện mất kết nối rồi nối lại sau sleep tương tự reconnect ngắn theo chính sách `Joining` / không đánh `Lagging` và giữ audio/Web Lock hợp lệ chỉ khi đang xem; ghi nhận để kiểm nghiệm khi làm lifecycle reconnect.

## Giới hạn và hướng mở rộng

- Chưa đo được trên **Linux (Wayland/X11)** vì script sử dụng Win32 API qua [win-window.ps1](scripts/win-window.ps1) để mô phỏng native window occlusion trên Windows; cơ chế occlusion trên Wayland có thể khác tùy compositor.
- Chưa đo dài hạn **vượt ngưỡng 15 phút (`900 s`)** kích hoạt Edge Sleeping Tabs hay chế độ **Memory Saver** dưới áp lực thiếu RAM hệ thống; hiện mới xác thực qua tài liệu policy chính thức của Microsoft `[S6]` `[S7]` và đo thực tế tới `155 s` cho intensive throttling.
- Chưa đo mức tiêu thụ điện (Watts) bằng phần cứng ngoài hay mạng WAN có packet loss khi chuyển đổi `Variant` WebRTC (`recovery` thực tế trên mạng kém sẽ phụ thuộc RTT + jitter buffer + tốc độ ra keyframe của SFU).

## Story tiếp theo

Mở khoá **[#14](https://github.com/vantai162/Beko/issues/14) — Away khi ẩn tab & miễn PiP**:

- **Tín hiệu Away phía Web (`web/src/lib/away/` + hook trong module player):** theo dõi `visibilitychange` + `enterpictureinpicture` / `leavepictureinpicture`, áp dụng `AWAY_DEBOUNCE_MS = 1_000`, phân biệt cửa sổ ổn định `AWAY_RETURN_CLIENT_SETTLE_MS` / `AWAY_RETURN_WEBRTC_SETTLE_MS`, gửi trạng thái `Away` qua SignalR lên Coordinator (không dùng `blur`/`hasFocus`).
- **Drift Correction Worker (`web/src/lib/`):** chạy ticker trên Dedicated Web Worker (`100–250 ms`), chỉ dùng main thread để áp rate/seek, bảo đảm không rơi vào `1 Hz` / `60 s` throttling khi tab ẩn.
- **Bảo vệ Client Playback & tuỳ chọn mitigation:** tránh đặt `element.muted = true` trước `play()` (giữ `WasAlwaysMuted() === false` hoặc mute qua Web Audio `GainNode`); kết nối tuỳ chọn Viewer (`Chỉ âm thanh` / `Mức thấp nhất hiện có` / `Giữ nguyên`) và khoá `Mức thấp nhất hiện có` ở Client Playback kèm lý do *"chỉ có bản gốc; trình duyệt sẽ tự tiết kiệm khi tab ẩn"*, cùng breadcrumb *"Lúc bạn ở tab khác, hình đã được giảm chất lượng"* và ghi chú giai đoạn hồi phục.
- **Coordinator (`server/`):** cập nhật trạng thái Viewer `Away`, miễn đếm `Lagging Viewer` khi `Away` và trong cửa sổ phục hồi, không để `Wait for All` chờ Viewer `Away`.

## Nguồn

- **`[R0]` Lab tái hiện tự động trong repo:** [hidden-tab-lab.sh](scripts/hidden-tab-lab.sh), [hidden-tab-lab.mjs](scripts/hidden-tab-lab.mjs), [win-window.ps1](scripts/win-window.ps1), [hiddenTabLab.ts](../../web/lab/hiddenTabLab.ts), [hiddenTabWorker.ts](../../web/lab/hiddenTabWorker.ts), [webmMuxer.ts](../../web/lab/webmMuxer.ts).
- **`[S1]`** WHATWG HTML Standard — Page Visibility (`visibilityState`): https://html.spec.whatwg.org/multipage/interaction.html
- **`[S2]`** W3C Picture-in-Picture Specification: https://w3c.github.io/picture-in-picture/
- **`[S3]`** Chrome Developers — *Timer throttling in Chrome 88* (1 Hz, intensive throttling 1/phút, WebRTC/audio exceptions): https://developer.chrome.com/blog/timer-throttling-in-chrome-88
- **`[S4]`** Chrome Developers — *Background tabs* & Chrome 61 media background optimization (*Media updates in Chrome 61*): https://developer.chrome.com/blog/background_tabs và https://developer.chrome.com/blog/media-updates-in-chrome-61
- **`[S5]`** Chromium Blog — *Reducing carbon emissions through native window occlusion on Windows*: https://blog.chromium.org/2020/10/reducing-carbon-emissions-through.html
- **`[S6]`** Microsoft Learn — Edge Policy `SleepingTabsEnabled` (mặc định bật, heuristics miễn tab phát sound / stream video): https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/sleepingtabsenabled
- **`[S7]`** Microsoft Learn — Edge Policy `SleepingTabsTimeout` (mặc định `900 s` = 15 phút, tối thiểu `30 s`, Energy Saver `5/15/30` phút): https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/sleepingtabstimeout
- **`[C1]`** Chromium `ui/aura/native_window_occlusion_tracker_win.cc` (`kUpdateOcclusionDelayMin = 16 ms`, `Max = 100 ms`, `OCCLUDED` vs `VISIBLE`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/ui/aura/native_window_occlusion_tracker_win.cc#35
- **`[C2]`** Chromium `third_party/blink/renderer/core/page/page.cc` (ánh xạ `kHidden*` → `"hidden"`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/core/page/page.cc#856
- **`[C3]`** Chromium `third_party/blink/renderer/platform/media/web_media_player_impl.h` (`L384`: `kMaxKeyframeDistanceToDisableBackgroundVideo = 5500 ms`) và `web_media_player_impl.cc` (`L3713-3853`, `L4108-4116`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/platform/media/web_media_player_impl.cc#3713
- **`[C4]`** Chromium `third_party/blink/renderer/modules/mediastream/web_media_player_ms.cc` (`L1230-1266`: `OnPageHidden`, Android-only pause): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/modules/mediastream/web_media_player_ms.cc#1230
- **`[C5]`** Chromium `third_party/blink/renderer/modules/mediastream/web_media_player_ms_compositor.cc` (`L213-214`, `L625-654`: `kMaximumVsyncDelayForLowLatencyRenderer = 50 ms`, `dropped_frame_count_`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/modules/mediastream/web_media_player_ms_compositor.cc#625
- **`[C6]`** Chromium `third_party/blink/renderer/platform/graphics/video_frame_submitter.cc` (`L916-918`: `ShouldSubmit`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/platform/graphics/video_frame_submitter.cc#916
- **`[C7]`** Chromium `third_party/blink/renderer/platform/scheduler/main_thread/page_scheduler_impl.h` (`L51-56, L172`: `1 s`, `1 min`, `kRecentAudioDelay = 30 s`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/platform/scheduler/main_thread/page_scheduler_impl.h#51
- **`[C8]`** Chromium `third_party/blink/renderer/platform/scheduler/common/features.h` (`L16-18`: `BlinkSchedulerWorkerThrottling` disabled by default; `L40-41`: grace period `60 s` loaded): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/platform/scheduler/common/features.h#16
- **`[C9]`** Chromium `third_party/blink/renderer/platform/scheduler/worker/worker_scheduler_impl.cc` (`L277`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/platform/scheduler/worker/worker_scheduler_impl.cc#277
- **`[C10]`** Chromium `third_party/blink/renderer/modules/peerconnection/rtc_peer_connection.cc` (`L3361-3367`) và `media_stream_track_impl.cc` (`L1233-1237`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/modules/mediastream/media_stream_track_impl.cc#1233
- **`[C11]`** Chromium `third_party/blink/renderer/modules/peerconnection/rtc_data_channel.cc` (`L918-921`: `DisableAggressiveThrottling`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/modules/peerconnection/rtc_data_channel.cc#918
- **`[C12]`** Chromium `third_party/blink/renderer/modules/websockets/websocket_channel_impl.cc` (`L309-315`: chỉ `DisableBackForwardCache`): https://chromium.googlesource.com/chromium/src/+/ad67ba37d62c1b888fdce2295b85a691a3001386/third_party/blink/renderer/modules/websockets/websocket_channel_impl.cc#309
- **`[B1]`** Tài liệu nội bộ Beko: [sync-policy.md](../product/sync-policy.md), [quality.md](../product/quality.md), [skew-measurement.md](skew-measurement.md), [drift-and-resync.md](drift-and-resync.md).
