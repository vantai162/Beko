# Research: Drift và resync

Glossary: [`CONTEXT.md`](../../CONTEXT.md) · Ngày: 2026-12-12

Phạm vi: vì sao các Viewer đã khớp lúc đầu lại có Skew tăng dần (Drift), và cách đưa họ về cùng một frame, cho cả hai
Delivery Mode (Client Playback, Server Stream), chỉ trên Chrome/Edge desktop.

Quy ước trong file:

- Mỗi khẳng định có nguồn `[Sx]` (danh sách ở cuối). Nguồn ưu tiên: spec W3C/WHATWG/IETF, mã nguồn (Chromium,
  libwebrtc, Pion, LiveKit, Neko, Jellyfin, Syncplay, timingsrc).
- **Con số của hệ thống khác là con số của hệ thống đó**, không phải con số cho Beko. Con số nào do mình tự suy ra
  (phép tính) được ghi rõ là *suy ra*.
- Những gì chưa có nguồn hoặc phụ thuộc máy/mạng thật nằm ở mục 7 "Chưa chắc / cần tự đo".

---

## TL;DR

1. **Drift không đến từ một chỗ.** Trong Chrome, `currentTime` của `<video>` chạy theo **audio clock** (đồng hồ của
   thiết bị âm thanh), không theo đồng hồ hệ thống [S1][S2]; đồng hồ hệ thống của mỗi máy cũng lệch tần số [S3]; tab ẩn
   bị throttle timer [S4] và Chrome có thể **pause** hoặc **tắt video track** của media element khi tab ẩn [S5]; WebRTC
   tính thời điểm render từ **thời điểm nhận gói tại chính máy đó** cộng một delay mục tiêu [S6], nên mỗi Viewer có độ
   trễ đầu-cuối khác nhau. Vì vậy một lần căn chỉnh lúc bắt đầu không đủ: cần **vòng điều khiển liên tục**.
2. **Đồng bộ đồng hồ** kiểu NTP (4 timestamp, lấy mẫu có delay nhỏ nhất trong N mẫu gần nhất) là cách mọi hệ thống
   nghiêm túc đang làm: RFC 5905 [S7], Jellyfin SyncPlay (8 mẫu, ping 1 s × 3 lần rồi 60 s/lần) [S8], Timing Object
   [S9]. Dùng `performance.now()` (monotonic, không bị chỉnh giờ) cộng offset, không dùng `Date.now()` cho phép đo [S10][S11].
3. **Sửa lệch theo bậc** là mẫu chung: lệch nhỏ → bỏ qua (dead zone); lệch vừa → nhích `playbackRate`; lệch lớn → seek.
   Syncplay, Jellyfin và MediaSync đều theo mẫu này nhưng với ngưỡng rất khác nhau (bảng ở mục 3.5).
4. **Server Stream không tự cho Skew nhỏ**: `jitterBufferTarget` chỉ là gợi ý *tối thiểu* cho jitter buffer [S12], và
   render time của libwebrtc neo vào thời điểm nhận cục bộ [S6]. Đặt cùng một giá trị cho mọi Viewer **không** khử được
   chênh lệch one-way delay giữa họ. Cần đo thời điểm phát thực tế (`estimatedPlayoutTimestamp`, `requestVideoFrameCallback`)
   so với đồng hồ đã sync rồi điều chỉnh từng Viewer (vòng kín) [S13][S14].
5. **Lệnh lên lịch** ("pause tại T") nên được thiết kế để **kết quả không phụ thuộc độ chính xác timer**: Jellyfin pause
   rồi seek về đúng position được chỉ định [S8], nên dù `setTimeout` trễ (tab ẩn: timer chỉ chạy mỗi giây [S4]) mọi người
   vẫn dừng ở cùng một frame.

---

## 1. Nguyên nhân Drift

### 1.1 Đồng hồ hệ thống của mỗi máy chạy lệch nhau

- NTP giả định sai số tần số (frequency tolerance, `PHI`) của đồng hồ hệ thống đã được discipline là "typically 15 ppm"
  [S7, §4, §7.2]. Đây là giả định trường hợp xấu của NTP, không phải số đo của máy Viewer.
  - *Suy ra*: nếu hai máy lệch nhau 15 ppm và không sync lại, sau 1 giờ chênh 3600 s × 15e-6 = 54 ms. Đủ để thấy **phải
    re-sync định kỳ**, không chỉ một lần lúc vào Room.
- `Date.now()` theo wall clock, "may have been impacted by system and user clock adjustments, clock skew" [S11]; còn
  `performance.now()` dựa trên monotonic clock "never decreases, so it can't be changed by system clock adjustments"
  [S10, §2.1]. Hệ quả: nếu Windows/NTP của máy Viewer chỉnh giờ giữa phim, phép đo dựa trên `Date.now()` sẽ nhảy.
- Ngủ máy (sleep): spec yêu cầu `performance.now()` tiếp tục chạy khi OS sleep, nhưng MDN ghi "only browsers on
  Windows keep ticking during sleep" [S11]. Beko chỉ nhắm desktop; Windows là trường hợp đúng spec, macOS/Linux có thể
  không — cần xử lý "máy vừa thức dậy" như một lần vào lại Room (re-sync đồng hồ + seek).

### 1.2 Media clock của Chrome là audio clock, không phải đồng hồ hệ thống

- Trong Chromium, khi media có audio, time source của pipeline là audio renderer:
  `time_source_ = audio_renderer_->GetTimeSource();`; chỉ khi không có audio mới dùng `WallClockTimeSource` [S1].
- web.dev (Chrome team) xác nhận: "Chromium's implementation uses the audio clock as the time source that backs
  `video.currentTime`" [S2].
- Video renderer chọn frame theo time source đó và **drop frame** khi trễ (`algorithm_->Render(deadline_min,
  deadline_max, &frames_dropped)`, `stats_.video_frames_dropped += frames_dropped`) [S15].
- Hệ quả cho Client Playback: mỗi Viewer phát theo tinh thể (crystal) của **card âm thanh / tai nghe** của họ. Hai Viewer
  bắt đầu cùng frame sẽ trôi dần theo chênh lệch tần số audio clock giữa hai thiết bị, cộng thêm chênh lệch với đồng hồ
  server. Độ lớn: **không tìm được nguồn sơ cấp** → mục 7.
- Hệ quả phụ: `currentTime` là đại lượng thô. Tác giả MediaSync viết "`currentTime` is only a coarse representation of
  the media offset, and it fluctuates considerably when compared to the system clock", và họ phải gom backlog mẫu để
  ước lượng, "it may take more than a second for estimates to stabilize" [S16, motion.tex]. Sự kiện `timeupdate` chỉ
  được bắn nếu chưa bắn trong "15 to 250ms" vừa qua [S17] — không đủ mịn để đo Skew; dùng
  `requestVideoFrameCallback` (Chrome 83+ [S18]) lấy `mediaTime` (PTS của frame được trình chiếu) và
  `expectedDisplayTime` [S14].

### 1.3 Buffer mạng

- **Client Playback**: khi hết dữ liệu, media element dừng chờ (`waiting`) trong khi các Viewer khác vẫn chạy → Skew nhảy
  bậc (không phải trôi từ từ) bằng đúng thời gian stall. Hệ thống phải phát hiện và xử lý theo Sync Policy (Wait for All
  hay Degrade then Skip). Jellyfin xử lý bằng trạng thái "buffering" của cả group (scheduleSeek đợi `ready` rồi gửi
  "buffering-complete request") [S8].
- **Server Stream (WebRTC)**: libwebrtc tính
  `render_time = local_time(rtp_timestamp) + clamp(current_delay, min_playout_delay, max_playout_delay)` [S6], trong đó
  `local_time` là thời điểm **nhận** ước lượng tại chính máy đó. Nghĩa là:
  - Viewer có one-way delay lớn hơn sẽ render muộn hơn đúng bằng chênh lệch one-way delay đó, dù cùng delay mục tiêu.
  - `current_delay` thích nghi theo jitter của từng Viewer, nên mỗi Viewer có delay khác nhau và thay đổi theo thời gian
    (= Drift). Audio (NetEq) cũng tăng/giảm delay bằng time-stretch; spec stats có bộ đếm
    `insertedSamplesForDeceleration` / `removedSamplesForAcceleration` cho việc này [S13].
  - Nếu `min_playout_delay` = 0 và `max_playout_delay` ≤ 500 ms, libwebrtc bật "low-latency rendering" và render "as
    soon as possible" [S6] — ngược hẳn với Synchronized Playout.

### 1.4 Tab ẩn (Chrome throttle)

Timer:

- Chrome 57: tab nền có ngân sách thời gian cho timer, sau 10 s ở nền; mỗi timer "run no more than once per second";
  tab có WebSocket/WebRTC được miễn ngân sách nhưng vẫn bị giới hạn mỗi giây [S19].
- Chrome 88: ba mức. Tab ẩn chạy timer được check "once per second"; mức "intensive" (once per minute) chỉ áp dụng khi
  ẩn > 5 phút, im lặng ≥ 30 s và **không** dùng WebRTC. Trang "made noises in the past 30 seconds" (âm thanh nghe được;
  "a silent audio track doesn't count") chỉ bị throttle tối thiểu [S4].
- Hệ quả: `setTimeout` để "pause lúc T" trong tab ẩn có thể trễ tới cỡ 1 s (mức "throttling"); một Viewer đã tắt tiếng
  trong Client Playback mà không dùng WebRTC có thể rơi vào mức "intensive" sau 5 phút ẩn.

Media element (đọc từ mã nguồn Chromium `web_media_player_impl.cc` [S5]):

- `ShouldPausePlaybackWhenHidden()`: với video, kết thúc bằng `return !preserve_audio;` — `preserve_audio` đúng khi có
  audio **không bị mute** (hoặc đang bị capture). Đọc mã: **video bị mute sẽ bị Chrome pause khi tab ẩn**. Điều này
  quan trọng vì Viewer hay mute phim để nghe Discord. (Cần xác nhận bằng đo, mục 7.)
- `ShouldDisableVideoWhenHidden()`: với media có cả audio + video, không phải streaming, keyframe distance trung bình
  < `kMaxKeyframeDistanceToDisableBackgroundVideo = 5500 ms`, Chrome **tắt video track** sau khi ẩn
  `base::Seconds(10)`; comment ghi "Resuming may take half a second" và có thể gây "AV sync issues" [S5]. Bài blog Chrome
  61 mô tả cùng tối ưu cho MSE [S20].
- Hệ quả: khi Viewer quay lại tab, cần **coi như vào lại Room**: đo lại vị trí, seek nếu cần. Không được tin rằng
  playhead vẫn khớp.
- Với WebRTC (Server Stream), media element dùng `srcObject` (MediaStream) đi qua player khác (WebMediaPlayerMS), mã
  trên không áp dụng trực tiếp; hành vi khi ẩn tab → mục 7.

### 1.5 Đổi mạng

- WebRTC có cơ chế ICE restart (`restartIce()`, "Applying the generated description will restart ICE") [S21]. Trong lúc
  mất kết nối, jitter buffer cạn; khi nối lại, delay của Viewer đó không còn giống trước → phải đo lại và căn lại.
- Client Playback qua HTTP: đổi mạng gây stall như 1.3. WebSocket điều phối cũng có thể đứt → mất cập nhật Sync và phải
  re-sync đồng hồ (RTT/đường đi mới làm offset cũ sai).
- Không tìm được số liệu sơ cấp về thời gian phục hồi trên Chrome → mục 7.

### 1.6 Decode/render

- Máy yếu decode không kịp → Chrome drop frame để bám audio clock [S15]; về vị trí thì vẫn khớp (vì bám clock), nhưng
  hình giật. Nếu không có audio, clock là wall clock và thiếu frame cũng bị drop [S1][S15].
- Đo được qua `framesDropped` (WebRTC stats: "dropped prior to decode or dropped because the frame missed its display
  deadline" [S13]) và `presentedFrames` của `requestVideoFrameCallback` để phát hiện frame bị bỏ [S2][S14].

---

## 2. Đồng bộ đồng hồ client ↔ server

### 2.1 Thuật toán

- Công thức NTP với 4 timestamp T1 (client gửi), T2 (server nhận), T3 (server gửi), T4 (client nhận) [S7, §8]:
  - offset `θ = ½·[(T2−T1) + (T3−T4)]`
  - round-trip delay `δ = (T4−T1) − (T3−T2)`
- Lọc: NTP giữ "8-stage shift register" các mẫu, sắp theo delay tăng dần và dùng mẫu có delay nhỏ nhất [S7, §10].
  Jellyfin làm y hệt: `NumberOfTrackedMeasurements = 8`, sort theo `getDelay()`, lấy phần tử đầu [S8].
- *Suy ra* từ công thức (không phải trích dẫn): offset thật nằm trong khoảng `θ ± δ/2`, vì không biết đường đi/về chia
  RTT thế nào. Mạng bất đối xứng là giới hạn cứng của mọi phương pháp chỉ dùng RTT; đó là lý do chọn mẫu có `δ` nhỏ nhất.
- Thay đổi offset nên **slew** (áp dần) thay vì **step**: Timing Object yêu cầu thay đổi skew phải áp dần để timestamp
  vẫn monotonic [S9].
- Syncplay **không sync đồng hồ**: nó gửi timestamp, đo RTT, lấy EMA (`PING_MOVING_AVERAGE_WEIGHT = 0.85`) và ước lượng
  "forward delay" ≈ RTT/2 (cộng phần bất đối xứng nếu RTT của bên kia nhỏ hơn) làm `messageAge`, rồi cộng vào position
  nhận được [S22][S23]. Đơn giản, nhưng không cho phép "thực thi tại thời điểm T".

### 2.2 Tần suất

| Hệ thống | Tần suất | Nguồn |
|---|---|---|
| Jellyfin SyncPlay | `PollingIntervalGreedy = 1000` ms trong `GreedyPingCount = 3` lần đầu, sau đó `PollingIntervalLowProfile = 60000` ms | [S8] |
| Syncplay | đo RTT trên mỗi message trạng thái; server gửi trạng thái `SERVER_STATE_INTERVAL = 1` s | [S22][S23] |
| Timing Object | "periodic exchanges" có tính RTT, gợi ý WebSocket; không nêu chu kỳ | [S9] |

Tải: một cặp message nhỏ mỗi 60 s/Viewer là không đáng kể cho Room 4–5 người (nhận định, không đo). Chu kỳ phù hợp cho
Beko phụ thuộc độ trôi đo được (mục 1.1, mục 7).

### 2.3 Độ chính xác đạt được trong trình duyệt

- Spec Timing Object (CG draft, "Work on this document has been discontinued") đặt mục tiêu "errors in time-alignment
  should be well below 10 ms" và nói cách làm tốt có thể "achieve < 10ms media synchronization across the Internet" [S9].
  Đây là mục tiêu, không phải phép đo.
- Tác giả timingsrc (Arntzen et al.) báo cáo với dịch vụ InMotion qua WebSocket: "Typically we observe 0-1 millisecond
  errors for desktop browsers, compared to a system clock synchronized by NTP" [S16, eval.tex]. Đây là số tự báo cáo của
  bên làm sản phẩm, điều kiện mạng không nêu rõ → cần tự đo trên mạng của Beko.
- Độ phân giải `performance.now()`: tối thiểu 100 µs, hoặc 5 µs nếu cross-origin isolated [S10, §4][S11] — nhỏ hơn
  nhiều so với mọi ngưỡng Skew đang bàn, nên không phải nút thắt.

### 2.4 `performance.now()` vs `Date.now()`

- Đo khoảng thời gian / tính "now" cho sync: `performance.timeOrigin + performance.now()` cộng offset server. Monotonic,
  không nhảy khi OS chỉnh giờ [S10][S11].
- `performance.timeOrigin` "may differ from the value returned by `Date.now()`" và hai đồng hồ có thể trôi khỏi nhau
  theo thời gian [S10, §4, §11.2] → không trộn hai nguồn trong cùng một phép tính.
- Jellyfin dùng `new Date()` cho `estimateCurrentTicks` [S8] — tức là phụ thuộc wall clock; Beko không nên chép điểm này.
- Gửi qua mạng vẫn là UTC epoch ms (quy ước sẵn có trong [`AGENTS.md`](../../AGENTS.md)), chỉ có nguồn "now" là monotonic + offset.

---

## 3. Kỹ thuật sửa lệch và ngưỡng

### 3.1 Nhích `playbackRate` (Client Playback)

- Chrome giới hạn `kMinPlaybackRate = 0.0625`, `kMaxPlaybackRate = 16.0` [S24]; giá trị không hỗ trợ ném
  `NotSupportedError` [S17].
- `preservesPitch` mặc định `true` ("pitch-preserving algorithm must be in effect") [S17]; Chrome hỗ trợ từ 86 [S25].
- Chrome giữ cao độ bằng **WSOLA** (Waveform Similarity Overlap-and-Add), cửa sổ `kOlaWindowSize = 20 ms`, vùng tìm
  `kWsolaSearchInterval = 30 ms`; nếu `preservesPitch = false` thì chuyển sang resampler (cao độ đổi theo tốc độ) [S26].
- Chrome có mute audio ở tốc độ quá cao/thấp không? MDN chỉ nêu ví dụ Gecko mute ngoài `0.25`–`4.0` [S27]; với Chrome
  không tìm thấy hằng số tương tự trong `audio_renderer_algorithm.cc` (chỉ `playback_rate == 0` trả im lặng) [S26] →
  mục 7.
- Mức artifact tai nghe được ở ±x% → **không có nguồn sơ cấp**. Bằng chứng gián tiếp: MediaSync tự mute khi
  `playbackRate > 1.05 || < 0.95` (option `automute`, mặc định bật) [S28]; Syncplay chỉ dùng một mức chậm
  `SLOWDOWN_RATE = 0.95` [S22].
- Tốc độ đổi playhead: lệch `d` được bù trong thời gian `d / |rate − 1|`. *Suy ra*: ở ±5% cần 20 s để bù 1 s lệch; ở
  ±1% cần 100 s. Đây là lý do rate nudging chỉ hợp với lệch nhỏ.
- Ảnh hưởng tới UX: video chạy nhanh/chậm vài % khó nhận ra hơn một cú seek; MediaSync viết "SeekTo is quite disruptive
  to the user experience, so support for variable playbackrate is currently required for high quality synchronization"
  [S16, motion.tex].

### 3.2 Seek (Client Playback)

- Gán `currentTime` là seek chính xác; `fastSeek()` là "precision tradeoff" [S29] và **Chrome không hỗ trợ**
  (`version_added: false`) [S25].
- Seek tốn thời gian không đoán trước: MediaSync nhận xét seek tới X "aims for a fixed target when it should be aiming
  for a moving target" nên họ **overshoot** và học lượng overshoot từ thống kê các lần seek [S16]; code giới hạn hiệu
  chỉnh (`if (Math.abs(adjust) > 5) adjust = 0`) và chống seek dồn dập (seek lại trong < 1500 ms bị coi là thrashing) [S28].
  Syncplay khi fast-forward thì seek tới `position + FASTFORWARD_EXTRA_TIME (0.25 s)` [S22][S23].
- web.dev cảnh báo "the video element does not guarantee frame-accurate *seeking*" và gợi ý WebCodecs cho ứng dụng cần
  chính xác tới frame [S2].

### 3.3 Bỏ / nhân đôi frame

- Với `<video>`, ứng dụng **không điều khiển trực tiếp** việc bỏ/nhân frame; Chromium tự làm trong
  `VideoRendererAlgorithm` khi bám time source [S15]. Đòn bẩy duy nhất là `playbackRate` hoặc seek.
- Muốn kiểm soát từng frame phải tự decode (WebCodecs) và tự vẽ lên canvas theo đồng hồ đã sync, tự xử lý audio
  (Web Audio). Đây là "player riêng", chi phí lớn; web.dev chỉ hướng này cho bài toán frame-accurate [S2].
- Với WebRTC, libwebrtc tự drop frame trễ deadline (`framesDropped` [S13]); NetEq tự co giãn audio [S13].

### 3.4 Điều khiển jitter buffer (Server Stream)

- `RTCRtpReceiver.jitterBufferTarget` (ms, 0–4000, ngoài khoảng ném `RangeError`): "'influences' the jitter buffer target
  of the user agent, but does not directly set it"; nếu audio và video đồng bộ với nhau thì "the larger of the two
  receivers `jitterBufferTarget` should be used for both" [S12]. Chrome: intent-to-ship ở M123, là "a rename of already
  shipped playoutDelayHint" [S30]; BCD ghi Chrome 124 [S25].
- Trong libwebrtc, giá trị này đi vào `min_playout_delay`; `TargetDelay() = max(min_playout_delay, minimum_delay +
  estimated_max_decode_time + render_delay)` [S6]. Tức là nó **chỉ nâng sàn**, không ép delay đúng bằng giá trị.
- RTP header extension `playout-delay` (`http://www.webrtc.org/experiments/rtp-hdrext/playout-delay`): sender gửi MIN/MAX,
  đơn vị 10 ms, phạm vi 0–40950 ms, "best effort" [S31]. Pion có `playoutdelayextension.go` trong `pion/rtp` [S32].
  LiveKit dùng extension này **per-subscriber**: `targetDelay = jitter * 10` (+ phần theo tỉ lệ NACK), giới hạn thay đổi
  `maxDelayChangePerSec = 80` "to make it smoother for a/v sync", kẹp trong [min, max] cấu hình (mẫu cấu hình: min 100,
  max 2000) [S33]. Mục tiêu của LiveKit là **chống giật cho từng người**, không phải **cân bằng delay giữa mọi người**.
- Neko đặt `jitterBufferTarget = 0` ("ask the browser for the smallest jitter buffer: interactive desktop, not a movie")
  [S34] — tối ưu độ trễ nhỏ nhất, ngược mục tiêu của Synchronized Playout.
- Đo phát thực tế để điều khiển vòng kín:
  - `estimatedPlayoutTimestamp`: thời điểm phát ước lượng của track, biểu diễn trong **NTP clock của sender**, suy ra từ
    RTCP Sender Report [S13]. Nếu sender (SFU Pion) dùng chính đồng hồ server làm NTP clock trong SR, thì
    `now_server − estimatedPlayoutTimestamp` chính là độ trễ đầu-cuối của Viewer đó (*suy luận thiết kế*, cần kiểm chứng,
    mục 7).
  - `requestVideoFrameCallback`: với nguồn WebRTC có `rtpTimestamp`, `receiveTime`, `expectedDisplayTime`; `mediaTime`
    "MAY have a zero value for ... WebRTC applications" [S14].
  - `getSynchronizationSources()`: `rtpTimestamp` và `timestamp` (lần gần nhất một frame được giao cho track) [S35].
  - abs-capture-time extension: NTP 64-bit capture time, đi xuyên qua mixer/SFU [S36]; Pion có
    `abscapturetimeextension.go` [S32]; LiveKit negotiate extension này [S33].
- Thay đổi delay **có artifact**: audio thay đổi delay bằng time-stretch [S13]; spec playout-delay mô tả "audio can speed up
  and slow down" khi delay thích nghi [S31]. Vì vậy nên đổi target từ từ (LiveKit: tối đa 80 ms/s [S33]).

### 3.5 Bảng ngưỡng của các hệ thống hiện có (để tham khảo, không phải ngưỡng cho Beko)

| Hệ thống | Dead zone | Nhích tốc độ | Seek | Nguồn |
|---|---|---|---|---|
| Syncplay | dưới ngưỡng slowdown | chỉ khi **đi trước** > `slowdownThreshold` (mặc định 1.5 s, tối thiểu 1.3 s) → rate 0.95; về 1.0 khi lệch < 0.1 s | đi trước > 4 s (tối thiểu 3 s) → seek lùi; đi sau > 5 s (tối thiểu 4 s) liên tục đủ lâu → seek tới + 0.25 s | [S22][S23] |
| Jellyfin SyncPlay (web) | < 60 ms | 60 ms ≤ \|lệch\| < 3000 ms: `speed = 1 + diffMillis / 1000` trong 1000 ms (sàn `MinSpeed = 0.2`) | SkipToSync khi không rơi vào nhánh SpeedToSync (\|lệch\| ≥ 3000 ms, hoặc player không hỗ trợ rate) và \|lệch\| ≥ 400 ms; mặc định `enableSyncCorrection = false` | [S8] |
| MediaSync (timingsrc v3) | \|lệch\| ≤ 25 ms: chỉ hiệu chỉnh rất nhẹ (`getRate(0.02, diff*0.07)`) | 25 ms–100 ms: ±0.30; 100–500 ms: ±0.40; 500 ms–1 s: ±0.50; tự mute ngoài 0.95–1.05 | \|lệch\| > 1 s hoặc đang đứng yên → seek (có overshoot học được) | [S28] |

Nhận xét:

- Cả ba đều theo bậc dead zone → rate → seek; khác nhau tới hai bậc độ lớn ở ngưỡng (Syncplay tính bằng giây, MediaSync
  bằng chục ms). Syncplay chỉ nhằm "xem cùng nhau" ở mức giây; MediaSync nhằm "echoless".
- Với ngưỡng Jellyfin mặc định, lệch 3000 ms cho `speed = 4.0` — xa ngoài vùng mà MediaSync coi là nghe được (0.95–1.05).
- Ngưỡng cho Beko phải suy ra từ **ngân sách Skew chống spoil** ([skew-budget](skew-budget.md)/[skew-targets](../product/skew-targets.md)), không lấy nguyên từ bảng này.

---

## 4. Lệnh lên lịch ("thực thi tại T")

### 4.1 Cách Jellyfin làm

- Server: khi unpause, `delayMillis = Math.Max(context.GetHighestPing() * 2, context.DefaultPing)`, `LastActivity =
  DateTime.UtcNow.AddMilliseconds(delayMillis)`; client bắt đầu phát tại `LastActivity` [S37].
- Client: đổi thời điểm server sang local (`remoteDateToLocal`), `setTimeout(..., playAtTimeLocal - currentTime)` [S8].
  Nếu thời điểm đã qua → chạy ngay ("SyncPlay schedulePause: now.") và với unpause thì ước lượng vị trí hiện tại
  (`estimateCurrentTicks`) để nhảy tới đúng chỗ [S8].
- **Pause**: callback pause rồi **seek về `positionTicks`** do server chỉ định [S8]. Đây là điểm mấu chốt: dù timer của
  từng Viewer trễ khác nhau, ảnh dừng cuối cùng vẫn là cùng một frame.
- **Seek**: unpause, seek, đợi `ready`, rồi pause và báo "buffering complete" cho server [S8] — tức là seek là thao tác
  cả nhóm chờ nhau.

### 4.2 Cách Timing Object làm

- Trạng thái chung là vector (position, velocity, acceleration, timestamp); mọi client tự tính vị trí tại thời điểm bất
  kỳ từ vector và đồng hồ đã sync, nên "lên lịch" là ngầm định. Cập nhật online có độ trễ cỡ một RTT [S9].

### 4.3 Hệ quả cho Beko

- Lệnh nên mang **cả** thời điểm thực thi (server time) **và** vị trí media đích. Thời điểm dùng để mọi người làm cùng lúc;
  vị trí dùng để kết quả cuối cùng giống nhau kể cả khi ai đó trễ.
- Lead time phải ≥ thời gian để lệnh tới Viewer chậm nhất (Jellyfin dùng 2 × ping cao nhất). Lead time này cộng thẳng vào
  độ trễ cảm nhận khi bấm play/pause.
- Tab ẩn: timer có thể trễ tới mức "once per second" [S4]; vì vậy pause phải luôn kết thúc bằng seek về vị trí chỉ định.
  Với play, sau khi bắt đầu phát cần một vòng hiệu chỉnh nhanh (rate/seek) vì `play()` có độ trễ khởi động — mức độ trễ
  đó không có nguồn → mục 7.
- Server Stream: pause/seek thực hiện ở server (dừng/đổi pipeline). Viewer nào cũng nhận chuỗi frame giống nhau, nên frame
  cuối cùng trước khi dừng là giống nhau; thời điểm họ *thấy* nó lệch nhau đúng bằng Skew hiện tại của playout. Không cần
  lệnh lên lịch ở client cho pause, nhưng vẫn cần Synchronized Playout để thời điểm hiển thị khớp.

---

## 5. Hệ thống hiện có

| Hệ thống | Đồng hồ | Sửa lệch | Lệnh lên lịch | Nguồn |
|---|---|---|---|---|
| **Syncplay** (syncplay.pl, desktop player mpv/VLC/MPC) | không sync đồng hồ; `messageAge` ≈ forward delay từ RTT (EMA 0.85) | slowdown 0.95 khi đi trước; seek lùi/tới theo ngưỡng giây; tránh fast-forward lặp (`FASTFORWARD_RESET_THRESHOLD = 3.0`) | không; trạng thái đẩy mỗi 1 s + sửa theo tuổi message | [S22][S23] |
| **Jellyfin SyncPlay** (chi tiết ở [jellyfin-syncplay](jellyfin-syncplay.md)) | NTP-style, 8 mẫu, min-delay, 1 s × 3 rồi 60 s | SpeedToSync / SkipToSync, mặc định tắt sửa lệch (`enableSyncCorrection = false`) | có: `When` = now + max(2×ping cao nhất, DefaultPing); pause rồi seek về vị trí | [S8][S37] |
| **timingsrc / MediaSync** (W3C Multi-device Timing CG) | Timing Object + online timing provider; slew thay vì step | rate theo bậc + seek có overshoot; auto-mute ngoài 0.95–1.05 | ngầm định qua state vector | [S9][S16][S28] |
| **Plex Watch Together** | không có tài liệu kỹ thuật công khai (trang support trả 403 khi tải) | — | — | đã ngưng trên app mới từ 2025 theo báo chí [S38] — nguồn thứ cấp |
| **Teleparty** | không tìm thấy tài liệu kỹ thuật sơ cấp | — | — | — |
| **Watch2Gether** | staff nói có cố bù lệch đồng hồ nhưng không mô tả | staff: "It's not syncing to the exact frame since that would require an enormous effort and overhead" | — | [S39] (forum, staff) |
| **Kodi** | không tìm thấy tính năng watch-together chính thức | — | — | — |
| **Neko** (local) | — | không đồng bộ giữa Viewer; `jitterBufferTarget = 0` | — | [S34] |
| **LiveKit** (local) | — | playout-delay per-subscriber theo jitter, ≤ 80 ms/s | — | [S33] |

Bài học:

- Chỉ timingsrc nhắm tới độ chính xác cỡ ms cho Client Playback và có số đo công bố (MediaSync: "Synchronization errors
  of about 7 milliseconds ... on desktops, laptops and high-end smartphones", cần "about 3 seconds to reach echoless")
  [S16, eval.tex] — số tự báo cáo.
- Không hệ thống nào ở trên giải bài Synchronized Playout cho **Server Stream**; LiveKit/Neko có đòn bẩy (playout delay,
  jitter buffer) nhưng dùng nó cho mục tiêu khác.

---

## 6. So sánh phương án theo Delivery Mode

### 6.1 Client Playback

Mọi phương án đều cần: clock sync NTP-style (mục 2), đo vị trí bằng `requestVideoFrameCallback` thay vì `timeupdate`,
xử lý "quay lại tab / thức dậy" như vào lại Room, lệnh lên lịch có vị trí đích (mục 4).

| Phương án | Ưu | Nhược |
|---|---|---|
| **A. Chỉ seek** khi vượt ngưỡng (kiểu Syncplay) | đơn giản; không đụng tới audio | mỗi lần sửa là một cú nhảy hình/tiếng; ngưỡng phải lớn để tránh seek liên tục; seek không chính xác frame [S2] và tốn thời gian [S16] |
| **B. Dead zone + nhích `playbackRate` + seek khi lệch lớn** (kiểu Jellyfin/MediaSync) | mượt; MediaSync báo đạt mức ms [S16]; chỉ dùng API công khai | phải tự lọc nhiễu `currentTime`; chỉnh rate kéo theo time-stretch audio (WSOLA [S26]); tốc độ hội tụ chậm với rate nhỏ (mục 3.1); MediaSync phải tự mute khi rate lệch > 5% [S28] |
| **C. Player riêng (WebCodecs + canvas + Web Audio)** | kiểm soát từng frame, có thể bỏ/nhân frame có chủ đích, không phụ thuộc audio clock của element | chi phí rất lớn (demux, A/V sync, subtitle, codec), mất các tối ưu của `<video>`; chưa có hệ thống tham chiếu trong danh sách trên |

### 6.2 Server Stream

| Phương án | Ưu | Nhược |
|---|---|---|
| **A. Để mặc định** (Free) | không làm gì | Skew = chênh one-way delay + chênh jitter buffer thích nghi [S6]; trôi theo mạng |
| **B. Cùng một `jitterBufferTarget` cố định cho mọi Viewer** | một dòng code; giảm giật | chỉ nâng sàn delay [S6][S12]; **không** khử chênh one-way delay; browser có thể bỏ qua gợi ý [S12] |
| **C. Vòng kín per-Viewer**: đo độ trễ đầu-cuối (`estimatedPlayoutTimestamp` hoặc `rVFC.rtpTimestamp` + ánh xạ RTP→server time) so với đồng hồ đã sync, chỉnh `jitterBufferTarget` để mọi người đạt cùng delay tổng D | dùng đòn bẩy sẵn có của Chrome; điều chỉnh từ từ được (giống LiveKit 80 ms/s [S33]) | phụ thuộc độ chính xác của số đo playout trong Chrome (chưa kiểm chứng, mục 7); target tối đa 4000 ms [S12]; thay đổi delay gây time-stretch audio [S13][S31] |
| **D. Server gửi playout-delay extension per-subscriber** (kiểu LiveKit, Pion hỗ trợ [S32]) | điều khiển từ server, không cần JS client | cùng giới hạn "best effort" [S31] và cùng cơ chế neo vào thời điểm nhận [S6]; vẫn cần số đo từ client để biết delay thực tế |
| **E. Tự render** (Encoded Transform / WebCodecs, hiển thị frame tại server time đã định) | chính xác nhất về lý thuyết; độc lập jitter buffer của Chrome | chi phí lớn nhất; tự xử lý A/V sync, mất frame, giải mã |

Nhận định (không phải kết luận): C (có thể kết hợp D) là ứng viên tự nhiên cho Spike vì dùng API có sẵn; E là phương án
dự phòng nếu số đo cho thấy C không đạt SLO. Cần Spike đo trước khi chốt.

---

## 7. Chưa chắc / cần tự đo

Kết quả từng điểm (số đo hoặc lý do chưa đo được): [sync-zones](sync-zones.md), mục "11 điểm cần đo".

1. **Độ trôi audio clock** giữa các máy Viewer (card âm thanh, tai nghe Bluetooth) so với đồng hồ server, đơn vị ms/giờ.
   Không có nguồn sơ cấp. Đo: phát cùng file trên 2–5 máy, ghi `rVFC.mediaTime` so với đồng hồ đã sync trong 1–2 giờ, tắt
   sửa lệch.
2. **Độ trôi đồng hồ hệ thống** thực tế giữa máy Viewer và server (15 ppm chỉ là giả định của NTP [S7]) → quyết định chu
   kỳ re-sync.
3. **Độ chính xác clock sync qua WebSocket/SignalR** trên mạng thật của nhóm (Wi-Fi, 4G, mạng bất đối xứng). Số 0–1 ms
   [S16] là tự báo cáo; cần đo phân bố `δ` và độ ổn định `θ`.
4. **Chrome có mute audio ở playbackRate nào** và mức méo tai nghe được của WSOLA ở ±1%, ±2%, ±5% (thử nghe có người
   thật). Không tìm thấy nguồn.
5. **Tab ẩn trên Chrome/Edge desktop hiện tại**: video bị mute có bị pause không (đọc mã [S5] nói có); video track có
   bị tắt sau 10 s không; WebRTC `<video srcObject>` có tiếp tục render khi ẩn không; Edge có khác Chrome không.
6. **`estimatedPlayoutTimestamp` trong Chrome**: có cho cả video không, đơn vị/epoch thực tế (NTP 1900 hay Unix), độ chính
   xác so với frame thật sự lên màn hình (đối chiếu bằng camera quay màn hình hoặc QR-clock burn-in).
7. **Phản ứng của Chrome khi đổi `jitterBufferTarget` giữa chừng**: bao lâu thì delay đạt target, có giật/méo không,
   video và audio có đi cùng nhau không.
8. **Độ trễ khởi động `play()` và thời gian seek** trên máy thật (để chọn lead time và overshoot).
9. **Thời gian phục hồi khi đổi mạng** (ICE restart, reconnect WebSocket, HTTP range request lại).
10. **Trang support Plex Watch Together** trả 403 khi tải tự động; Teleparty và Kodi không có tài liệu kỹ thuật sơ cấp.
    Nếu cần so sánh sâu, phải đọc thủ công hoặc dịch ngược extension (Teleparty) — giá trị thấp so với Syncplay/Jellyfin/
    timingsrc đã có mã nguồn.
11. **Ngưỡng dead zone / rate / seek cho Beko**: phải suy ra từ ngân sách Skew ([skew-budget](skew-budget.md), 04) và kết quả đo 1–8; bảng mục
    3.5 chỉ là tham khảo.

---

## 8. Nguồn

- [S1] Chromium `media/renderers/renderer_impl.cc` — chọn `time_source_` từ audio renderer, fallback `WallClockTimeSource`. https://github.com/chromium/chromium/blob/main/media/renderers/renderer_impl.cc
- [S2] web.dev, "Perform efficient per-video-frame operations on video with requestVideoFrameCallback()". https://web.dev/articles/requestvideoframecallback-rvfc
- [S3] = [S7] (giả định frequency tolerance).
- [S4] Chrome for Developers, "Heavy throttling of chained JS timers beginning in Chrome 88". https://developer.chrome.com/blog/timer-throttling-in-chrome-88
- [S5] Chromium `third_party/blink/renderer/platform/media/web_media_player_impl.cc` (`ShouldPausePlaybackWhenHidden`, `ShouldDisableVideoWhenHidden`, `UpdateBackgroundVideoOptimizationState`) và `web_media_player_impl.h` (`kMaxKeyframeDistanceToDisableBackgroundVideo = base::Milliseconds(5500)`). https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/platform/media/web_media_player_impl.cc
- [S6] libwebrtc `modules/video_coding/timing/timing.cc` (`TargetDelay`, `RenderTime`, `UseLowLatencyRendering`, `kLowLatencyStreamMaxPlayoutDelayThreshold = 500 ms`). https://webrtc.googlesource.com/src/+/refs/heads/main/modules/video_coding/timing/timing.cc
- [S7] RFC 5905, Network Time Protocol Version 4 (§4, §7.2 PHI = 15e-6; §8 offset/delay; §10 clock filter). https://www.rfc-editor.org/rfc/rfc5905
- [S8] jellyfin-web `src/plugins/syncPlay/core/timeSync/TimeSync.js` và `src/plugins/syncPlay/core/PlaybackCore.js`. https://github.com/jellyfin/jellyfin-web/tree/master/src/plugins/syncPlay/core
- [S9] W3C Multi-device Timing CG, "Timing Object" (draft, discontinued). https://webtiming.github.io/timingobject/
- [S10] W3C High Resolution Time (§2.1 monotonic clock, §4 coarsen time, §11). https://w3c.github.io/hr-time/
- [S11] MDN, `Performance.now()`. https://developer.mozilla.org/en-US/docs/Web/API/Performance/now
- [S12] MDN, `RTCRtpReceiver.jitterBufferTarget` (định nghĩa từ W3C webrtc-extensions). https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpReceiver/jitterBufferTarget
- [S13] W3C Identifiers for WebRTC's Statistics API (`estimatedPlayoutTimestamp`, `jitterBufferTargetDelay`, `jitterBufferMinimumDelay`, `framesDropped`, `insertedSamplesForDeceleration`, `removedSamplesForAcceleration`). https://w3c.github.io/webrtc-stats/
- [S14] WICG, HTMLVideoElement.requestVideoFrameCallback() (`VideoFrameCallbackMetadata`). https://wicg.github.io/video-rvfc/
- [S15] Chromium `media/renderers/video_renderer_impl.cc` (drop frame, `video_frames_dropped`). https://github.com/chromium/chromium/blob/main/media/renderers/video_renderer_impl.cc
- [S16] Arntzen et al., chương sách về MediaSync/timing object, mã TeX trong repo timingsrc: `chapter/tex/src_v3/motion.tex`, `eval.tex`. https://github.com/webtiming/timingsrc/tree/master/chapter/tex/src_v3
- [S17] WHATWG HTML, Media elements (`playbackRate`, `preservesPitch`, official playback position, `timeupdate` "15 to 250ms"). https://html.spec.whatwg.org/multipage/media.html
- [S18] = [S2] (Chrome 83) và MDN browser-compat-data `HTMLVideoElement.requestVideoFrameCallback` (chrome 83). https://github.com/mdn/browser-compat-data/blob/main/api/HTMLVideoElement.json
- [S19] Chrome for Developers, "Background tabs in Chrome 57". https://developer.chrome.com/blog/background_tabs
- [S20] Chrome for Developers, "Media updates in Chrome 61" (background video track optimizations cho MSE). https://developer.chrome.com/blog/media-updates-in-chrome-61
- [S21] W3C WebRTC 1.0 (`restartIce()`, `iceRestart`). https://w3c.github.io/webrtc-pc/
- [S22] Syncplay `syncplay/constants.py`. https://github.com/Syncplay/syncplay/blob/master/syncplay/constants.py
- [S23] Syncplay `syncplay/client.py` (`updateGlobalState`, `_slowDownToCoverTimeDifference`, `_rewindPlayerDueToTimeDifference`, `_fastforwardPlayerDueToTimeDifference`) và `syncplay/protocols.py` (`PingService`). https://github.com/Syncplay/syncplay/tree/master/syncplay
- [S24] Chromium `third_party/blink/renderer/core/html/media/html_media_element.h` (`kMinPlaybackRate = 0.0625`, `kMaxPlaybackRate = 16.0`). https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/html/media/html_media_element.h
- [S25] MDN browser-compat-data: `api/HTMLMediaElement.json` (`fastSeek` chrome `false`, `preservesPitch` chrome 86), `api/RTCRtpReceiver.json` (`jitterBufferTarget` chrome 124, `getSynchronizationSources` chrome 73). https://github.com/mdn/browser-compat-data/tree/main/api
- [S26] Chromium `media/filters/audio_renderer_algorithm.cc` (WSOLA, `kOlaWindowSize = 20 ms`, `kWsolaSearchInterval = 30 ms`, resampler khi `!preserves_pitch_`). https://github.com/chromium/chromium/blob/main/media/filters/audio_renderer_algorithm.cc
- [S27] MDN, `HTMLMediaElement.playbackRate`. https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/playbackRate
- [S28] timingsrc `v3/test/mediasync/mediasync.js` (bậc rate, automute 0.95–1.05, skip/overshoot, chạy trên sự kiện `timeupdate`) và tài liệu API `docs/doc/api_mediasync.md`. https://github.com/webtiming/timingsrc/blob/master/v3/test/mediasync/mediasync.js
- [S29] MDN, `HTMLMediaElement.fastSeek()`. https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/fastSeek
- [S30] blink-dev, "Intent to Ship: jitterBufferTarget" (Chrome 123, rename của `playoutDelayHint`). https://groups.google.com/a/chromium.org/g/blink-dev/c/bReU8otUmdk
- [S31] libwebrtc docs, RTP header extension "playout-delay". https://webrtc.googlesource.com/src/+/refs/heads/main/docs/native-code/rtp-hdrext/playout-delay/README.md
- [S32] pion/rtp: `playoutdelayextension.go`, `abscapturetimeextension.go`. https://github.com/pion/rtp
- [S33] LiveKit (bản local `livekit/`): `pkg/sfu/playoutdelay.go` (`jitterMultiToDelay = 10`, `maxDelayChangePerSec = 80`), `pkg/sfu/rtpextension/playoutdelay/playoutdelay.go`, `config-sample.yaml` (`playout_delay` min 100 / max 2000, `sync_streams`), `pkg/rtc/config.go` (abs-capture-time).
- [S34] Neko (bản local `neko/`): `client/core/src/transport/webrtc.ts`, `onTrack` đặt `jitterBufferTarget = 0`.
- [S35] MDN, `RTCRtpReceiver.getSynchronizationSources()`. https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpReceiver/getSynchronizationSources
- [S36] libwebrtc docs, RTP header extension "abs-capture-time"; W3C webrtc-extensions (`captureTimestamp`, `senderCaptureTimeOffset`). https://webrtc.googlesource.com/src/+/refs/heads/main/docs/native-code/rtp-hdrext/abs-capture-time/README.md · https://w3c.github.io/webrtc-extensions/
- [S37] jellyfin server `MediaBrowser.Controller/SyncPlay/GroupStates/PlayingGroupState.cs`. https://github.com/jellyfin/jellyfin/blob/master/MediaBrowser.Controller/SyncPlay/GroupStates/PlayingGroupState.cs
- [S38] Android Authority, bài về Jellyfin SyncPlay có nhắc Plex bỏ Watch Together khỏi app mới (nguồn thứ cấp; trang support https://support.plex.tv/articles/watch-together/ — theo kết quả tìm kiếm có ghi chú ngày 2025-02-25 về việc ngưng hỗ trợ — trả 403 khi tải tự động nên chưa đọc trực tiếp). https://www.androidauthority.com/jellyfin-syncplay-explained-3530437/
- [S39] Watch2Gether community forum, "Tighten up the sync" (trả lời của staff, 2019-08-29). https://community.w2g.tv/t/tighten-up-the-sync/58010
