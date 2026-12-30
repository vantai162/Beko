# YouTube IFrame Player API cho External URL

> Issue: [#81](https://github.com/vantai162/Beko/issues/81). Mở khoá [#82](https://github.com/vantai162/Beko/issues/82) (`External URL`) và chốt mục tiêu `Skew` cho cặp `(Client Playback, External URL)` trong [`docs/scenarios.md`](../scenarios.md).
> Thuật ngữ tuân theo [`CONTEXT.md`](../../CONTEXT.md). Nền tảng: phương pháp đo `Skew` không có `rVFC` ([skew-measurement](skew-measurement.md), `#19`) và kiến trúc `Client Playback` ([client-playback-sync](client-playback-sync.md), `#4`).

Code liên quan: logic thuần và named constant có unit test ở [`web/src/lib/sync/youtubeSync.ts`](../../web/src/lib/sync/youtubeSync.ts); prototype 2–5 cửa sổ ở [`web/lab/youtube.html`](../../web/lab/youtube.html) + [`youtubeLab.ts`](../../web/lab/youtubeLab.ts); script tái hiện toàn bộ số đo trên Chrome và Edge thật ở [`scripts/youtube-lab.sh`](scripts/youtube-lab.sh).

---

## Câu hỏi

YouTube IFrame Player API cho đồng bộ `External URL` ở `Client Playback` tới đâu? Cụ thể:

1. `seekTo(seconds, allowSeekAhead)` chính xác bao nhiêu ms, trễ nạp lại mất bao lâu, và khác gì giữa buffer sẵn vs nhảy xa chưa buffer?
2. `setPlaybackRate(suggestedRate)` có những bước tốc độ nào thực sự chạy trên trình duyệt hiện nay?
3. `getCurrentTime()` có độ phân giải và chu kỳ cập nhật bao nhiêu? Khi không có `requestVideoFrameCallback` (`rVFC`), đo `Skew` qua `getCurrentTime()` theo phương án C của `#19` sai số bao nhiêu?
4. Các hàm chọn chất lượng (`setPlaybackQuality`, `getPlaybackQuality`, `getAvailableQualityLevels`, `suggestedQuality`) còn hoạt động không?
5. Ràng buộc của YouTube API Services Terms of Service / Developer Policies, giới hạn kỹ thuật (quảng cáo, video tắt nhúng, thiếu `Referer`, ẩn tab), mục tiêu `Skew` cho `(Client Playback, External URL)` và các site nên hỗ trợ sau.

---

## Tóm tắt kết luận

Kết luận đo thực nghiệm trực tiếp trên **Chrome `159.0.8154.113`** và **Edge `159.0.4402.78`** (Windows 11, `[R0]`):

- **Chọn chất lượng đã bị vô hiệu hoá thật**: các method `setPlaybackQuality`, `getPlaybackQuality`, `getAvailableQualityLevels` vẫn tồn tại (`typeof === "function"`), nhưng gọi `setPlaybackQuality("small"/"tiny"/"hd720")` lẫn `loadVideoById({ suggestedQuality: "small" })` đều là **no-op** (`getPlaybackQuality()` giữ nguyên `"large"`, phát `0` sự kiện `onPlaybackQualityChange`), khớp changelog ngày `24/10/2019` của Google `[S1]`. Xác nhận giả định trong [quality.md](../product/quality.md) §22: dưới `Degrade then Skip`, YouTube chỉ còn bước `Skip`.
- **`setPlaybackRate` thực tế chạy được bước `0.05` (`5%`), dù API danh sách vẫn trả `0.25`**: `getAvailablePlaybackRates()` trả về `[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]` `[S1]`, nhưng thực nghiệm chứng minh player thực thi các bội **`0.05`** (`0.95`, `1.05`, `1.10`, ...) trong `1.2–3.4 ms` với độ dốc thực tế đo qua `4.5 s` là **`1.04996–1.05038`** (`1.05×`) và **`0.94981–0.95016`** (`0.95×`). Giá trị lệch bội `0.05` làm tròn xuống (`1.04 → 1`, `1.09 → 1.05`, `0.99 → 0.95`). Trái với docs `[S1]`, `cueVideoById` **không** tự reset `playbackRate` về `1` (`rateAfterCueVideo = 1.5` trên cả Chrome lẫn Edge), nên Beko phải tự gọi `setPlaybackRate(1)` khi đổi video hoặc nhận lệnh mới.
- **`getCurrentTime()` cập nhật `infoDelivery` mỗi `~267 ms` và được nội suy mượt mỗi `rAF` (`~6.06 ms`)**: host page nhận `0` thẻ `<video>` trong DOM (mọi media nằm trong cross-origin `<iframe>`), không dùng được `rVFC`. Iframe đẩy `postMessage` `infoDelivery.currentTime` định kỳ `250.6–276.4 ms` (`p50 271.1 ms` Chrome, `269.5 ms` Edge), còn `www-widgetapi.js` nội suy tuyến tính số thực 15 chữ số thập phân mỗi khung hình (`~6.06 ms` tại `165 Hz`), sai số dư so với đồng hồ đơn điệu lúc phát ổn định chỉ **`1.47–1.78 ms` p99 (`max 2.08 ms`)**. Vì không có `rVFC`, phép đo vẫn thiếu độ trễ compositor của từng máy (`1–2 vsync ≈ 6.9–33.3 ms` đã đo ở `#19`) và có thể trễ tới một chu kỳ `~270 ms` ngay khoảnh khắc vừa đứng hình/chuyển trạng thái.
- **`seekTo()` chính xác `0.0 ms` khi pause và cần lead `~70–233 ms` khi đang phát**: ở trạng thái `PAUSED`, `seekTo(537.734, true)` dừng đúng `537.734 s` (`0.0 ms` lệch). Khi đang `PLAYING`, chu kỳ `BUFFERING(3) → PLAYING(1)` mất **`298–454 ms`**, trong đó phần bù lead cần đặt trước (`effectiveLeadNeededMs`) là **`66.9–142.7 ms`** (đoạn đã buffer) và **`86.7–233.2 ms`** (nhảy xa chưa buffer). Ngoài ra, `seekTo(..., false)` tới vị trí `82%` chưa tải (`loadedFraction = 0.156`) trên bản player hiện tại vẫn nhảy tới đúng điểm đích sau `~770 ms` thay vì bị chặn.
- **Mục tiêu `Skew` cho `(Client Playback, External URL)` & prototype 2–5 cửa sổ**: trên prototype hỗn hợp Chrome + Edge với mạng `loopback → slow4g` bất đối xứng, `lateJoin`, `stall 700 ms`, `seek 95 s` và `pause/resume`, phương án **`rateSeek` (`0.95 / 1.00 / 1.05` từ `35 ms`, nhả `≤ 15 ms`, `seek ≥ 250 ms` có lead học `[40, 260] ms`)** đạt trung vị trên 5 Viewer là **`p50 = 24.4 ms`, `p99 = 78.7 ms`** (`2/3` lượt dưới `100 ms`, lượt xấu nhất `110.3 ms`; trên 2 Viewer đạt `13.1 ms p50 / 29.3 ms p99`), vượt xa nhóm đối chứng `Free` (`176.8 ms p50 / 1 060.2 ms p99`). Đề xuất mục tiêu đo thô qua `getCurrentTime()` cho YouTube khi không quảng cáo là **`p50 ≤ 40 ms`, `p99 ≤ 100 ms`**, **nhưng ghi rõ là KHÔNG bảo đảm giữ dưới trần spoil chung `~100 ms p99` ở mức render thật** vì thiếu `rVFC`, bước tốc độ tối thiểu `±5%` và rủi ro quảng cáo/CDN lệch giữa các Viewer.
- **Chưa cần ADR mới**: điều phối `External URL` thuần phía `Client Playback` không đụng contract `media/` hay `SQLite`; adapter theo từng provider (`youtubeSync.ts`) nằm trong `web/src/lib/`.

---

## Phương án

### 1. Điều khiển đồng bộ (`Drift Correction`) cho YouTube IFrame

So sánh bốn phương án đều dựng trên đồng hồ chung `CLOCK_FILTER_SIZE = 16` (min-RTT của `#4`) và lệnh hẹn giờ `{ positionMs, atServerMs, playing }` có preroll từ [ADR 0001](../adr/0001-coordinator-owns-room-state.md):

| Phương án | Cơ chế | Ưu điểm | Nhược điểm |
|---|---|---|---|
| **A. `Free` (đối chứng)** | Chỉ chạy lệnh Play/Pause/Seek; tắt sửa lệch và chỉnh tốc độ. | Không chạm tốc độ hay seek ngoài ý muốn. | Stall `700 ms`, khác biệt buffer CDN và độ trễ khởi động nguội cộng dồn mãi (`1 060.2 ms` p99 trên 5 Viewer `[R0]`). |
| **B. `Seek`-only (`≥ 250 ms`)** | Luôn giữ `playbackRate = 1`; nhảy cóc kèm lead học `[40, 260] ms` khi `|medErr| ≥ 250 ms` (cooldown `3.5 s`). | Âm thanh luôn ở tốc độ gốc `1.0×`. | Sai số trong khoảng `[-249, +249] ms` nằm im mãi, khiến cặp hai đầu đối diện chênh tới **`366.5 ms`** p99 trên 5 Viewer `[R0]`; hạ ngưỡng xuống `100 ms` lại dễ gây bão seek vì mỗi cú `seekTo` bản thân nó đã lệch biến thiên `70–233 ms`. |
| **C. `Coarse rate ±25% + Seek` (fallback `0.75× / 1.25×`)** | Dùng tốc độ `0.75 / 1.25` (mảng `getAvailablePlaybackRates()` cũ `[S1]`) từ ngưỡng `300 ms` và seek từ `1000 ms`. | Chạy được ngay cả khi trình duyệt/video khóa bước `0.05`. | Vùng chết rộng tới `±300 ms` làm Skew steady lên `323.5 ms p50 / 325.9 ms p99`; tốc độ nhảy `±25%` gây méo tiếng rõ rệt. |
| **D. `Rate ±5% + Seek` (Đề xuất — `rateSeek`)** | Dùng bước `0.05` thực tế (`0.95 / 1.00 / 1.05`, trùng `DRIFT_MAX_RATE_DELTA = 0.05` của `#4`) với ngưỡng vào `35 ms`, nhả một chiều khi `|err| ≤ 15 ms` hoặc đi qua `0`, và seek có lead khi `≥ 250 ms` (không học lead từ lần khởi động nguội `CUED`). | Giữ âm thanh trong ngưỡng `±5%` quen thuộc như `Media File`; kéo các cặp Viewer về **`24.4 ms` p50 / `78.7 ms` p99** trên 5 Viewer và **`13.1 ms` p50 / `29.3 ms` p99** trên 2 Viewer, không giật tìm frame ở vùng lệch `< 250 ms`. | Chỉ chỉnh theo một nấc bang-bang `±5%` thay vì chia bước `0.5%` mịn như `<video>`; nếu YouTube khóa bước `0.05` trên một video đặc biệt nào đó phải tự phát hiện và fallback sang B hoặc C. |

**Lý do chọn D**: đây là phương án duy nhất vừa giữ chất lượng âm thanh không méo quá `±5%` (ngang chuẩn `MediaSync` và `#4`), vừa kéo Skew cặp xấu nhất về sát hoặc dưới trần `100 ms` mà không phải nhảy frame liên tục. Nếu `player.getPlaybackRate()` sau khi gọi `setPlaybackRate(1.05)` không đổi thành `1.05`, client tự fallback an toàn sang phương án **B (`Seek`-only)**.

### 2. Đo `Skew` khi không có `requestVideoFrameCallback` (`#19`)

Theo [skew-measurement.md](skew-measurement.md) (`#19`, phương án C), hai phương án lấy mẫu khả dĩ trên host page:

| Phương án | Cách làm | Sai số & chi phí | Lựa chọn |
|---|---|---|---|
| **M1. Poll `getCurrentTime()` ở `rAF` (`60–165 Hz`)** | Gửi mọi mẫu khung hình lên Coordinator. | Lượng tin nhắn cao gấp `6–16×`, mà `postMessage` gốc từ iframe cũng chỉ làm mới mỗi `~267 ms`. | Dùng trong lab nội bộ để kiểm chuẩn độ trễ nội suy (`[R0]`). |
| **M2. Poll `getCurrentTime()` ở `10 Hz` (`SKEW_SAMPLE_INTERVAL_MS = 100 ms`) + nội suy (Đề xuất)** | Đọc `player.getCurrentTime()` mỗi `100 ms`, gửi batch `1 Hz` như `#19/#20`, gắn cờ telemetry là `"coarse"`. | Sai số nội suy thực nghiệm `p99 = 1.51–1.87 ms` (`max 2.04 ms`) lúc ổn định — gần như trùng khít bản `rAF` (`1.47–1.78 ms` p99); lưu lượng cố định `10 mẫu/s/Viewer`, khớp hoàn toàn hạ tầng telemetry sẵn có (`SkewWindowMs = 500 ms`). | **Chọn M2** cho app `#82`. |

**Phân tích tổng sai số phép đo phương án M2 (khi không có `rVFC`)**:

1. **Thiếu mốc render compositor (`expectedDisplayTime`)**: `getCurrentTime()` phản ánh đồng hồ media bên trong iframe trước bước giải mã-compositor-vsync. Trên máy khác nhau (60 Hz vs 144/165 Hz, `1–2 vsync`), độ lệch render không đo được vào khoảng **`~6.9–33.3 ms`** (`[B2]`, `skew-measurement.md`).
2. **Chu kỳ `infoDelivery` và nội suy `www-widgetapi.js`**: iframe chỉ gửi snapshot mới qua `postMessage` mỗi **`250.6–276.4 ms`**, phần giữa do wrapper JS nội suy theo đồng hồ cục bộ (`p99 = 1.51–1.87 ms`, `max = 2.04 ms` lúc ổn định `[R0]`). Ngay khoảnh khắc video bị khựng hoặc vừa seek xong mà iframe chưa kịp gửi `infoDelivery` kế tiếp, sai số tức thời có thể tới **`~270 ms`** (*suy ra* từ chu kỳ delivery).
3. **Sai số đồng hồ chung (`ClockSync`)**: p99 `≤ 1.4 ms` (LAN), `2.4 ms` (WAN), `10.9 ms` (Slow 4G), hoặc bằng nửa độ lệch bất đối xứng đi/về (`+14.6 ms` trên profile `40/10 ms` `[B3]`).
4. **Lệch giữa `performance` và `Date.now()`**: `≤ 1.1 ms` (`[B2]`).

---

## Ràng buộc YouTube API Services ToS & Giới hạn

Bảng dưới tổng hợp các ràng buộc bắt buộc từ **YouTube API Services Terms of Service**, **Developer Policies**, **Required Minimum Functionality** (`[S2]`) và hành vi thực tế ảnh hưởng trực tiếp tới thiết kế Beko `#82`:

| Ràng buộc / Giới hạn | Nguồn & Bằng chứng | Hệ quả thiết kế cho Beko (`#82`) |
|---|---|---|
| **Kích thước player tối thiểu `200 × 200 px`** | YouTube RMF `[S2]` (`480 × 270 px` khuyến nghị cho 16:9). | Cấm co player nhỏ hơn `200 × 200 px` hoặc ẩn bằng `display: none` (`YOUTUBE_MIN_VIEWPORT_* = 200`). Nên mặc định khung `≥ 480 × 270 px`. |
| **Cấm phát ngầm (`Background Play`)** | Developer Policies `[S2]`: cấm ứng dụng chủ động phát âm thanh/video từ player đang đóng/ẩn. | Khi người dùng tự chuyển tab (`Away`), Beko giữ `Sync Policy` (phòng không chờ Viewer `Away`), nhưng **không** được tạo player ẩn, `1×1 px`, hoặc tự bẻ giao diện YouTube để ép chạy ngầm. |
| **`player.mute()` khi tab ẩn làm YouTube tự `pause()`** | Đo thực nghiệm Chrome `159` & Edge `159` `[R0]`: tab giữ `player.mute()` tụt **`~3.56 s` trong `3.74 s`** ẩn (`state: 1 → 2`); khi `unMute()` vẫn phát đủ `3.69–3.70 s` (`state = 1`). Khớp quy tắc `WasAlwaysMuted()` ở `#7`. | Khác với `<video>` local (tự host giữ `GainNode = 0`), iframe cross-origin không cho bọc `Web Audio`. Nếu Viewer bị chặn autoplay có tiếng và bấm "Tham gia", **phải gọi `unMute()` ngay sau user gesture đầu**; nếu người dùng chủ ý tắt tiếng toàn trang khi vẫn muốn ẩn tab nghe tiếp hoặc giữ nhịp, cảnh báo trình duyệt sẽ tự pause player ẩn (giống case thiếu âm thanh ở `#7`). |
| **Cấm overlay che / chặn thao tác UI YouTube** | Developer Policies `[S2]`: cấm đặt `div` trong suốt hoặc `pointer-events` che nút/logo/link/quảng cáo của iframe. | Với `Playback Control = Host Only`, **không được phủ kính chặn click lên trên iframe**. Thay vào đó, mọi lệnh đồng bộ đi qua Coordinator; nếu một Viewer lỡ tay bấm pause ngay trong iframe, `onStateChange(PAUSED)` báo rõ *"Bạn đang tạm dừng lệch khỏi phòng — [Đồng bộ lại với phòng]"* và đánh trạng thái theo Room. |
| **Cấm chặn hoặc chỉnh sửa quảng cáo** | Developer Policies `[S2]`: không chặn/bỏ qua pre-roll hoặc mid-roll ads. | Mỗi Viewer tự nạp từ YouTube nên **một người có thể dính quảng cáo `5–30 s` trong khi người khác phát phim ngay**. Trong lúc quảng cáo chạy (`onStateChange` chuyển `UNSTARTED/BUFFERING/PLAYING` hoặc `getDuration()` đổi bất thường, vị trí nhảy khác timeline phim), không tính làm `Lagging Viewer` cho phòng chờ mà xếp vào trạng thái chờ quảng cáo cá nhân (phòng không chờ, kết thúc quảng cáo thì qua `Joining` nhập lại). |
| **Bắt buộc HTTP `Referer` hợp lệ (Lỗi `153`)** | Reference `[S1]`, RMF `[S2]`, tái hiện thực nghiệm Chrome/Edge `[R0]` (`no-referrer` → `onError: 153`). | Frontend phải giữ `Referrer-Policy` ở `strict-origin-when-cross-origin` (`YOUTUBE_REFERRER_POLICY`) và truyền `origin: location.origin` vào `playerVars`; nếu gặp mã `153`, hiện lỗi cấu hình rõ ràng (`classifyYouTubeError`). |
| **Chủ kênh tắt nhúng / chặn bản quyền (Lỗi `101 / 150`)** | Reference `[S1]`, Data API v3 `status.embeddable` `[S3]`, tái hiện `[R0]` trên video `kJQP7kiw5Fk` → `onError: 150`. | Bắt `101`/`150` trong `onError`, hiện thông báo kèm hướng dẫn **Host chuyển sang `Virtual Browser`** — đúng nguyên tắc *"Không ai bị bất ngờ"* (và tôn trọng luật **cấm tải về bằng `yt-dlp`/tách audio-video** của `[S2]`). |

---

## Số đo

### Môi trường & Cách tái hiện

- **Máy đo**: Windows 11 desktop (`1536 × 864` DIP, tần số quét hiển thị thực nghiệm `rAF` `~165 Hz` / `6.06 ms`), Node `v24.9.0`.
- **Trình duyệt thật** (cửa sổ nổi không che nhau, mỗi Viewer một `--user-data-dir` độc lập, `--autoplay-policy=no-user-gesture-required`, `--mute-audio` ở mức process để OS không phát tiếng ra loa trong khi audio clock vẫn chạy):
  - **Google Chrome**: `159.0.8154.113`
  - **Microsoft Edge**: `159.0.4402.78`
- **Video thử nghiệm chính**: `M7lc1UVf-VE` (video mẫu chính thức của Google Developers IFrame API, `1343.661 s`, không quảng cáo); video thử nghiệm chặn nhúng: `kJQP7kiw5Fk` (trả `onError 150`).
- **Mạng giả lập trong hub Node**: 5 profile đồng bộ theo `netem-proxy.mjs` của `#4`: `loopback` (`0/0 ms`), `lan` (`1/1 ms ± 1`), `wan` (`20/20 ms ± 5`), `wan-asym` (`40/10 ms ± 5`), `slow4g` (`75/75 ms ± 30`), kèm offset đồng hồ giả `injectMs` (`0`, `+12 345.6`, `-52 000.3`, `+7 777.7`, `-1 000` ms).

Lệnh tái hiện chính thức (`[R0]`):

```bash
cd web && npm ci && cd ..
# 1. Probe toàn bộ API trên Chrome 159 & Edge 159 (~3.5 phút):
docs/research/scripts/youtube-lab.sh docs/research/scripts/out-youtube both probe 1 --verify
# 2. Prototype 5 cửa sổ (3 Chrome + 2 Edge) × 4 phương án × 3 lượt (~11 phút):
docs/research/scripts/youtube-lab.sh docs/research/scripts/out-youtube-5v mixed sync 3 --viewers 5 --verify
# 3. Prototype 2 cửa sổ (1 Chrome + 1 Edge) × 4 phương án × 2 lượt (~7 phút):
docs/research/scripts/youtube-lab.sh docs/research/scripts/out-youtube-2v mixed sync 2 --viewers 2 --verify
```

### 1. Probe API: chất lượng, phân giải `getCurrentTime()`, `setPlaybackRate`, `seekTo`, lỗi và ẩn tab

| Hạng mục đo | Chrome `159.0.8154.113` | Edge `159.0.4402.78` | Nhận xét |
|---|---|---|---|
| **Quality API** (`setPlaybackQuality`, `suggestedQuality`) | Hàm tồn tại (`function`); gọi `"small"`, `"tiny"`, `"hd720"` giữ nguyên `"large"`, **`0`** `onPlaybackQualityChange`; `loadVideoById(suggestedQuality: "small")` → `"large"` | Giống hệt Chrome (`"large"`, **`0`** event khi set, `loadVideoById` → `"large"`) | Vô hiệu hoá hoàn toàn từ `24/10/2019` `[S1]`. |
| **`getCurrentTime()` qua `rAF`** (`12 s`) | `1 982` mẫu (`1 981` đổi); chu kỳ `mean 6.06 ms` (`p50 6.1`, `p99 7.9`, `max 9.1`); sai số tuyến tính p50 `0.48 ms`, **p99 `1.47 ms`**, `max 1.66 ms`; ở **`10 Hz`**: p99 **`1.51 ms`** (`max 1.60`) | `1 977` mẫu (`1 976` đổi); chu kỳ `mean 6.08 ms` (`p50 6.1`, `p99 7.8`, `max 38.1`); sai số tuyến tính p50 `0.40 ms`, **p99 `1.78 ms`**, `max 2.08 ms`; ở **`10 Hz`**: p99 **`1.87 ms`** (`max 2.04`) | `www-widgetapi.js` nội suy 15 chữ số thập phân ở nhịp `rAF`. |
| **`infoDelivery.currentTime` gốc (`postMessage`)** | `45` gói / `12 s`: `min 250.6`, `p50 271.1`, **`mean 267.21`**, `max 276.2 ms` | `45` gói / `12 s`: `min 252.7`, `p50 269.5`, **`mean 267.60`**, `max 276.4 ms` | Snapshot thật từ iframe cách nhau **`~267 ms`**. |
| **`setPlaybackRate` (`getAvailablePlaybackRates`)** | Mảng báo: `[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]` (bước `0.25`); thực tế chạy bội **`0.05`** (`1.04 → 1`, `1.049/1.05/1.09 → 1.05`, `0.99/0.98/0.96/0.95 → 0.95`); event trễ `1.2–3.0 ms` | Mảng báo & quy tắc làm tròn y hệt Chrome; event trễ `1.4–5.6 ms` | Hỗ trợ tinh chỉnh `0.95× / 1.05×` mà không cần nhảy `0.75 / 1.25`. |
| **Độ dốc phát thật (`4.5 s`)** | `1 → 1.00010`, `1.05 → 1.04996`, `1.12 (1.10) → 1.09977`, `1.25 → 1.24992`, `0.95 → 0.95016`, `0.75 → 0.74989` | `1 → 1.00008`, `1.05 → 1.05017`, `1.12 (1.10) → 1.09969`, `1.25 → 1.25022`, `0.95 → 0.94981`, `0.75 → 0.74999` | Tốc độ thực khớp sát mức `0.05` đã chọn (sai số độ dốc `< 0.04%`). |
| **`cueVideoById` reset rate?** | Không: giữ **`1.5`** | Không: giữ **`1.5`** | App phải gọi `setPlaybackRate(1)` tường minh. |
| **`seekTo` đang `PAUSED`** (`537.734 s`) | `state = 2`, `537.734 s` (**`0.0 ms`**) | `state = 2`, `537.734 s` (**`0.0 ms`**) | Giữ `PAUSED` đúng như docs. |
| **`seekTo` đang `PLAYING` (buffered)** (`+0.5 / -0.5 / +2.37 s`) | `BUFFERING → PLAYING` mất `303.8 / 324.8 / 372.9 ms`; lead cần bù **`71.5 / 100.6 / 142.7 ms`** | `298.2 / 320.3 / 313.3 ms`; lead cần bù **`66.9 / 89.1 / 83.1 ms`** | Khớp dải bù preroll/seek của Chrome `<video>`. |
| **`seekTo` đang `PLAYING` (xa chưa buffer)** (`+314 / +403 / -553 s`) | Mất `323.1 / 448.9 / 312.3 ms`; lead cần bù **`101.1 / 233.2 / 86.7 ms`** | Mất `310.2 / 454.2 / 349.0 ms`; lead cần bù **`69.0 / 226.6 / 121.9 ms`** | Học lead chặn tối đa ở **`260 ms`**. |
| **`seekTo(..., false)` ngoài buffer** (`loaded = 0.156 → 82%`) | Vẫn nhảy tới `1 101.995 s` (`latency 771 ms`, lead cần `768 ms`) | Vẫn nhảy tới `1 101.994 s` (`latency 770.3 ms`, lead cần `768.3 ms`) | `allowSeekAhead=false` không chặn bước seek đơn lẻ. |
| **Lỗi `Referrer` & `Embed Disabled`** | `no-referrer` → **`153`**; `kJQP7kiw5Fk` → **`150`** | `no-referrer` → **`153`**; `kJQP7kiw5Fk` → **`150`** | Bắt được đầy đủ qua `onError`. |
| **Tab ẩn (`~3.74 s`, `rate = 1`)** | `mute()`: `state → 2`, chỉ chạy **`168.2 ms`**; `unMute()`: giữ `state = 1`, chạy **`3 686.8 ms`** | `mute()`: `state → 2`, chỉ chạy **`197.6 ms`**; `unMute()`: giữ `state = 1`, chạy **`3 696.4 ms`** | Cấm giữ `player.mute()` khi ẩn tab nếu muốn âm thanh chạy tiếp. |

### 2. Prototype đồng bộ nhiều tab/cửa sổ (Chrome `159` + Edge `159`)

Kịch bản mỗi lượt (`~48 s`): hẹn `Play` tại `10 s` → `v4` vào giữa chừng lúc `+8 s` (`lateJoin`, chỉ có ở bài 5 Viewer) → làm khựng `stall 700 ms` trên `v1` lúc `+15 s` → `Seek` cả phòng tới `95 s` lúc `+24 s` → `Pause` lúc `+33 s` → `Resume` lúc `+36 s`. "Ổn định" = các cửa sổ `500 ms` cách mọi mốc lệnh/stall/join ít nhất `5 s`. Đơn vị `Skew`: ms, cặp xấu nhất trong từng cửa sổ `500 ms`.

**Nhóm 5 cửa sổ (`3 Chrome + 2 Edge`, `3` lượt mỗi phương án, mạng `loopback` → `slow4g` bất đối xứng):**

| Phương án | Steady `p50` (từng lượt / **trung vị**) | Steady `p99` (từng lượt / **trung vị**) | Hồi phục `< 150 ms` (`play / stall / seek / resume / lateJoin`, giây) | Can thiệp (`seek / rate`) |
|---|---|---|---|---|
| **`free` (đối chứng)** | `189.0 / 172.4 / 176.8` → **`176.8 ms`** | `860.2 / 1 265.8 / 1 060.2` → **`1 060.2 ms`** | `— / — (hoặc 11.3) / 12.5 (hoặc 0.4) / 0.2–0.4 / —` | `0 / 0` |
| **`seek` (chỉ nhảy `≥ 250 ms`)** | `43.3 / 97.1 / 204.7` → **`97.1 ms`** | `60.5 / 106.1 / 366.5` → **`106.1 ms`** | `2.2–2.3 / 0.2–1.3 / 0.4–12.4 / 0.2–0.3 / 0.2–2.0` | `5–10 / 0` |
| **`coarse_rate_seek` (`0.75/1.25` ở `300 ms`, seek `1 s`)** | `295.4 / 334.9 / 323.5` → **`323.5 ms`** | `320.5 / 338.7 / 325.9` → **`325.9 ms`** | `— / — / 5.4–12.6 / 0.2–0.4 / —` | `0–1 / 10–18` |
| **`rate_seek` (Đề xuất: `0.95/1.05` từ `35 ms`, seek `250 ms`)** | `25.0 / 11.7 / 24.4` → **`24.4 ms`** | **`110.3 / 78.7 / 65.1` → `78.7 ms`** (`97.4 / 41.4 / 34.0` ở cửa sổ `1 s`) | **`2.1–4.6 / 0.1–1.4 / 0.6–4.8 / 0.1–0.4 / 0.03–0.4`** | `4–7 / 24–32` |

**Nhóm 2 cửa sổ (`1 Chrome + 1 Edge`, `2` lượt mỗi phương án):**

| Phương án | Steady `p50` (trung vị) | Steady `p99` (từng lượt / trung vị) | Hồi phục `< 150 ms` (`play / stall / seek / resume`, giây) | Can thiệp (`seek / rate`) |
|---|---|---|---|---|
| **`free` (đối chứng)** | **`52.6 ms`** | `677.3 / 753.9` → **`715.6 ms`** | `0.6 / 11.1 / 0.3 / 0.1–0.6` | `0 / 0` |
| **`seek`** | **`13.7 ms`** | `24.8 / 16.0` → **`20.4 ms`** | `0.5–0.8 / 1.5–1.8 / 0.2–0.5 / 0.3–0.5` | `3 / 0` |
| **`coarse_rate_seek`** | **`163.1 ms`** | `337.7 / 324.2` → **`331.0 ms`** | `0.5 / 5.0–11.5 / 0.2–0.6 / 0.4–0.5` | `0 / 4` |
| **`rate_seek` (Đề xuất)** | **`13.1 ms`** | `30.4 / 28.3` → **`29.3 ms`** | **`0.4–0.5 / 1.5–1.9 / 0.2–0.6 / 0.4–0.5`** | `3 / 8` |

> **Đọc kết quả**: trên cặp nhỏ 2 Viewer (`loopback` + `lan`), cả `seek` lẫn `rate_seek` đều giữ tốt dưới `31 ms`; nhưng khi lên 5 Viewer mạng hỗn hợp (`wan-asym`, `slow4g`, `lateJoin`), lệch dư dưới `250 ms` không được kéo lại ở `seek`-only làm p99 nhảy tới `366.5 ms`, còn **`rate_seek` giữ trung vị ổn định ở `24.4 ms` p50 và `78.7 ms` p99** (vẫn có `1/3` lượt chạm `110.3 ms` do lệch clock bất đối xứng `+14.6 ms` cộng nhịp hồi phục ngay sau seek).

---

## Tuỳ chọn đưa vào app (`Research → Configurable`)

| Tuỳ chọn | Mặc định | Ai đặt | Trade-off | Mitigation khi máy / mạng yếu |
|---|---|---|---|---|
| **Cơ chế Drift Correction YouTube** | `rateSeek` (`0.95 / 1.00 / 1.05` + `seek`) | Room (`Sync Policy`) + Viewer tự rơi fallback nếu bị khoá bước `0.05` | `rateSeek` mượt và thấp Skew nhất (`78.7 ms` p99); `seek`-only giữ đúng cao độ/tốc độ gốc `1.0×` nhưng p99 vọt tới `366.5 ms`. `Free` chỉ để đối chứng. | Máy/Viewer không thích đổi tốc độ có thể chọn chỉ dùng `seek`; nếu player không đổi được `1.05`, tự rơi sang `seek`-only (hoặc `coarseRateSeek`). |
| **Ngưỡng vào rate / dead zone** | `35 ms` / `15 ms` | Code (`youtubeSync.ts`) | Ngưỡng chặt giảm p50/p99 xuống `~24 / 79 ms`, nhưng tăng số lần đổi tốc độ (`24–32` lần/`48 s` qua 5 người lúc có nhiều biến cố). | Với Viewer có jitter mạng nặng (WAN bất đối xứng), có thể nới lên `60 ms` để tránh đảo tốc độ liên tục. |
| **Chính sách khi gặp quảng cáo YouTube** | Phòng không chờ; hết quảng cáo tự `Joining` về nhịp | Hệ thống (`#82`) | Phải cho phép người dính quảng cáo tự xem hết theo ToS `[S2]` thay vì chặn hay tắt quảng cáo. | Báo chip trạng thái rõ cho cả phòng (*"đang chờ quảng cáo cá nhân"*), không đánh `Lagging` khiến `Wait for All` dừng phòng. |
| **Thanh điều khiển của YouTube** | Ẩn (`controls=0`, `disablekb=1`, `fs=0`) | Hệ thống | Tua hay dừng trên thanh của YouTube chỉ đổi máy của một người, dễ nhầm với lệnh của cả phòng. Đổi lại mất nút phụ đề và chọn chất lượng của YouTube. | Beko có thanh vị trí, âm lượng, toàn màn hình riêng, đặt ngoài iframe để không che trình phát. |
| **Fallback khi lỗi `101 / 150` (chặn nhúng)** | Khoá phát trực tiếp & gợi ý `Virtual Browser` | Host chọn chuyển Source | Giữ tuân thủ ToS (không tải file/yt-dlp), nhưng `Virtual Browser` tốn CPU/RAM server. | Hiện nút chuyển nhanh sang `Virtual Browser` (nếu server bật) kèm lý do rõ ràng. |
| **Site nguồn `External URL`** | Tự nhận diện URL (YouTube hoặc Direct MP4/WebM) | Host | Direct `<video>` giữ được `rVFC` (`≤ 90 ms` p99), trong khi YouTube IFrame thiếu `rVFC` và không chọn được chất lượng. | Hướng dẫn Host ưu tiên tải file về `Media File` hoặc dùng Direct URL khi cần Skew chặt nhất. |

---

## Các site ngoài YouTube có thể hỗ trợ sau (`External URL`)

| Nền tảng / Loại URL | API điều khiển (tốc độ, seek, chất lượng) | So với YouTube IFrame API | Ràng buộc / Giới hạn | Ưu tiên gợi ý |
|---|---|---|---|---|
| **Direct HTTP(S) Video (`.mp4`, `.webm`, HLS/DASH có CORS)** | Dùng thẳng `<video>` / MSE chuẩn WHATWG `[S7]`: chỉnh `playbackRate` mịn từng `0.5%`, seek theo frame, có **`rVFC`**. | Tốt hơn YouTube ở mọi mặt sync (`p99 ≤ 90 ms` giống `Media File`). | Cần server nguồn bật `CORS` nếu đọc metadata/MSE; link token ngắn hạn có thể hết hạn giữa phim. | **Ưu tiên #1** (làm song song với YouTube ở `#82`). |
| **Vimeo (`@vimeo/player` SDK)** | Đầy đủ `setCurrentTime(s)`, `setPlaybackRate(r)` (`0.5–2`), **`setQuality(q)`** / `getQualities()` (`1080p`, `720p`, ...), event `seeked`, `timeupdate` `[S4]`. | Còn cho chọn chất lượng (hơn YouTube), nhưng vẫn là cross-origin iframe nên không có `rVFC`. | Một số video ẩn/tắt nhúng theo domain hoặc không bật chỉnh tốc độ tuỳ gói creator. | **Ưu tiên #2**. |
| **Dailymotion Web SDK** | Có `seek(t)`, `setPlaybackSpeed(s)` (`0.25–2` bước `0.25`), `setQuality(q)` (`240..2160`) `[S5]`. | Hơn YouTube ở `setQuality`; kém hơn ở bước tốc độ chỉ `0.25` và vẫn phát quảng cáo độc lập giữa các Viewer. | Quảng cáo nhiều và chính sách SDK thay đổi theo vùng. | **Ưu tiên #3** (tùy nhu cầu). |
| **Twitch Embed (`player.twitch.tv`)** | Có `seek(t)` cho VOD (không live), `setQuality(q)`, bắt buộc tham số `parent=<domain>` `[S6]`. | **Không có `setPlaybackSpeed` công khai**; live stream không seek và mỗi Viewer có buffer trễ khác nhau + quảng cáo riêng. | Điều khoản nghiêm ngặt với xem chung ngoài Twitch; không sync được stream live bằng `Client Playback`. | **Không khuyến nghị** cho `Client Playback`; dùng `Virtual Browser` nếu muốn xem live Twitch. |

---

## Đề xuất & Named Constants

1. **Giữ `External URL` ở `Client Playback` qua adapter theo loại link**: link video trực tiếp (`.mp4`/`.webm`) dùng pipeline `<video>` + `rVFC` giống `Media File`; link YouTube dùng `YouTube IFrame API` với bộ tham số **`rateSeek` (`0.95 / 1.00 / 1.05` + `seekTo`)**, kiểm tra fallback `seek`-only nếu `setPlaybackRate(1.05)` bị player bỏ qua, và tự gọi `setPlaybackRate(1)` tường minh mỗi khi đổi video/Anchor.
2. **Đo Skew cho YouTube bằng phương án M2 (`10 Hz getCurrentTime()`)** gắn nhãn telemetry là **thô (`coarse`)**, ghi nhận rằng phép đo thiếu độ trễ compositor (`~6.9–33.3 ms`) so với `rVFC`.
3. **Tuân thủ chặt ToS & khắc phục tự động**: khung tối thiểu `≥ 200 × 200 px` (mặc định `480 × 270 px`), giữ `Referrer-Policy: strict-origin-when-cross-origin`, không đặt overlay che iframe, không giữ `player.mute()` sau tương tác đầu của người dùng, và bắt mã lỗi `101 / 150 / 153` để chuyển hướng sang `Virtual Browser` khi cần.
4. **Mục tiêu `Skew` đề xuất cho `(Client Playback, External URL)`** (tham khảo, không phải SLO; cập nhật [`docs/scenarios.md`](../scenarios.md)):
   - **YouTube IFrame (`getCurrentTime()` thô, video không quảng cáo)**: **`p50 ≤ 40 ms`**, **`p99 ≤ 100 ms`** trên cửa sổ `500 ms` (đạt trung vị `24.4 / 78.7 ms` ở 5 Viewer và `13.1 / 29.3 ms` ở 2 Viewer; **nhưng KHÔNG bảo đảm giữ dưới trần spoil chung `~100 ms p99` ở mức render thật** vì `1/3` lượt 5 Viewer chạm `110.3 ms`, thiếu `rVFC` và có rủi ro quảng cáo/CDN lệch giữa các Viewer).
   - **Direct Video URL (`.mp4` / `.webm` qua `<video>`)**: giữ mục tiêu như `(Client Playback, Media File)` (`p50 ≤ 30 ms`, `p99 ≤ 90 ms` qua `rVFC`).

### Named Constants (trong [`web/src/lib/sync/youtubeSync.ts`](../../web/src/lib/sync/youtubeSync.ts))

| Constant | Giá trị | Nguồn / Cơ sở |
|---|---|---|
| `YOUTUBE_MIN_VIEWPORT_WIDTH_PX` / `_HEIGHT_PX` | `200 px` | YouTube API Services RMF `[S2]` |
| `YOUTUBE_RECOMMENDED_WIDTH_PX` / `_HEIGHT_PX` | `480 × 270 px` | Khuyến nghị tỉ lệ 16:9 của YouTube RMF `[S2]` |
| `YOUTUBE_REFERRER_POLICY` | `"strict-origin-when-cross-origin"` | Reference `[S1]` & test tái hiện Error `153` `[R0]` |
| `YOUTUBE_RAW_INFODELIVERY_INTERVAL_MS` | `270 ms` | `[R0]` (`250.6–276.4 ms`, `mean 267.2–267.6 ms`) |
| `YOUTUBE_GET_CURRENT_TIME_RESIDUAL_P99_MS` | `2 ms` | `[R0]` (`1.47 ms` Chrome, `1.78 ms` Edge, `max 2.08 ms`) |
| `YOUTUBE_RATE_FINE_STEP` | `0.05` | `[R0]` (bước nhỏ nhất thực tế của `setPlaybackRate`) |
| `YOUTUBE_RATE_LEGACY_STEP` | `0.25` | Reference `[S1]` & `getAvailablePlaybackRates()` `[R0]` |
| `YOUTUBE_DEFAULT_RATE_DELTA` | `0.05` | `0.95 / 1.05`, trùng `DRIFT_MAX_RATE_DELTA` (`#4`) |
| `YOUTUBE_ERROR_WINDOW_MS` | `500 ms` | Cùng `DRIFT_ERROR_WINDOW_MS` (`#4`) và `SkewWindowMs` (`#20`) |
| `YOUTUBE_DEAD_ZONE_MS` | `15 ms` | Cùng `DRIFT_DEAD_ZONE_MS` (`#4`); đo không ping-pong `[R0]` |
| `YOUTUBE_RATE_ENTER_MS` | `35 ms` | `[R0]` (giảm steady p50 `105 → 24.4 ms`, p99 `412 → 78.7 ms` so với `75 ms`) |
| `YOUTUBE_SEEK_THRESHOLD_MS` | `250 ms` | Cùng `DRIFT_SEEK_THRESHOLD_MS` (`#4`) |
| `YOUTUBE_SEEK_COOLDOWN_MS` | `3 500 ms` | *Lựa chọn*: tránh bão seek vì mỗi `seekTo` mất `300–455 ms` `[R0]` |
| `YOUTUBE_INITIAL_SEEK_LEAD_MS` | `110 ms` | `[R0]` (trung vị `effectiveLeadNeededMs` `67–143 ms`) |
| `YOUTUBE_MIN_SEEK_LEAD_MS` / `_MAX_` | `40 ms` / `260 ms` | `[R0]` (bao trùm dải `66.9–233.2 ms` và chặn overshoot khởi động nguội) |
| `YOUTUBE_SEEK_LEAD_GAIN` | `0.6` | *Lựa chọn*: học lead bù sau seek thật (không học từ `CUED`) |
| `YOUTUBE_POST_SEEK_SETTLE_MS` | `1 400 ms` | *Lựa chọn*: vượt thời gian `BUFFERING → PLAYING` (`≤ 455 ms`) + một cửa sổ `500 ms` |
| `YOUTUBE_TARGET_SKEW_P50_MS` / `_P99_MS` | `40 ms` / `100 ms` | Đề xuất mục tiêu đo thô qua `getCurrentTime()` (`24.4 / 78.7 ms` đạt ở lab 5 tab) |

---

## Câu hỏi còn mở & Giới hạn mở rộng

1. **Hành vi khi một Viewer dính quảng cáo pre-roll / mid-roll thật**: video mẫu `M7lc1UVf-VE` không bật quảng cáo; chưa tái hiện kịch bản 1/5 Viewer bị chèn quảng cáo `15 s` và đồng bộ lại qua `Joining` — triển khai và kiểm e2e ở story `#82`. Mặc định đề xuất: coi thời gian quảng cáo là cá nhân như `Joining` (phòng không chờ, Viewer quay lại qua `Joining`).
2. **Chất lượng bị thay đổi tự động bởi ABR YouTube trên mạng yếu**: `setPlaybackQuality` đã chết từ 2019; khi một Viewer bị mạng yếu hạ xuống `144p` tự động hoặc đứng hình, chỉ có `Skip` ở `Degrade then Skip` (`quality.md` §22).
3. **Đo `Perceived Skew` và lệch render thật (`expectedDisplayTime` vs photon) trên cross-origin iframe**: do không có `rVFC` lẫn DOM `<video>`, sai số giữa các màn hình khác nhau chỉ đo được bằng thiết bị phần cứng (photodiode / audio interface — thuộc mục "Giới hạn và hướng mở rộng" của [`docs/report.md`](../report.md)).
4. **Đo thực tế trên nhiều máy qua Internet thật & hai nền tảng khác (Vimeo, Direct `.mp4`/HLS)**: lab chạy 2–5 tiến trình Chrome/Edge độc lập trên cùng máy Windows 11 với độ trễ WebSocket giả lập từ `#4`.

---

## Story tiếp theo

- **[#82](https://github.com/vantai162/Beko/issues/82) — `External URL` (YouTube & Direct Video URL)**:
  - Nhúng adapter dùng [`web/src/lib/sync/youtubeSync.ts`](../../web/src/lib/sync/youtubeSync.ts) với khung `≥ 480 × 270 px`, `strict-origin-when-cross-origin`, tự đặt lại `playbackRate = 1` khi đổi Anchor/video, tự `unMute()` sau user gesture.
  - Gửi telemetry đo thô `getCurrentTime()` `10 Hz` gắn nhãn `"coarse"` và xử lý trạng thái Pause cục bộ / Quảng cáo / Lỗi `101 / 150 / 153` kèm gợi ý chuyển `Virtual Browser`.
  - Hỗ trợ song song Direct Video URL (`.mp4`/`.webm` qua `<video>`) giữ `rVFC` đầy đủ; đề xuất bổ sung Vimeo (`@vimeo/player`) sau YouTube.

---

## Nguồn

- **`[R0]` Lab & unit test tái hiện trong repo**: [`scripts/youtube-lab.sh`](scripts/youtube-lab.sh), [`youtube-lab.mjs`](scripts/youtube-lab.mjs), [`web/lab/youtube.html`](../../web/lab/youtube.html), [`youtubeLab.ts`](../../web/lab/youtubeLab.ts), [`youtubeSync.ts`](../../web/src/lib/sync/youtubeSync.ts), [`youtubeSync.test.ts`](../../web/src/lib/sync/youtubeSync.test.ts).
- **`[S1]`** Google — *YouTube IFrame Player API Reference* (`seekTo`, `getCurrentTime`, `setPlaybackRate`, `getAvailablePlaybackRates`, `onError` `101`/`150`/`153`, Revision History `2019-10-24`): https://developers.google.com/youtube/iframe_api_reference
- **`[S2]`** Google — *YouTube API Services Terms of Service*, *Developer Policies* (cấm tải/tách track, cấm chặn quảng cáo, cấm phát ngầm & overlay che UI) & *Required Minimum Functionality* (khung tối thiểu `200×200 px`, khuyến nghị `480×270 px`, `HTTP Referer`): https://developers.google.com/youtube/terms/api-services-terms-of-service · https://developers.google.com/youtube/terms/developer-policies · https://developers.google.com/youtube/terms/required-minimum-functionality
- **`[S3]`** Google — *YouTube Data API v3: Videos resource (`status.embeddable`)*: https://developers.google.com/youtube/v3/docs/videos
- **`[S4]`** Vimeo — *Player JavaScript SDK Reference* (`setCurrentTime`, `setPlaybackRate`, `setQuality`): https://developer.vimeo.com/player/sdk/reference
- **`[S5]`** Dailymotion — *Player Web SDK* (`seek`, `setPlaybackSpeed`, `setQuality`): https://developers.dailymotion.com/
- **`[S6]`** Twitch — *Embedded Video & Clips Guide* (`parent`, VOD `seek`, `setQuality`): https://dev.twitch.tv/docs/embed/
- **`[S7]`** WHATWG HTML & WICG `requestVideoFrameCallback`: https://html.spec.whatwg.org/multipage/media.html · https://wicg.github.io/video-rvfc/
- **`[B1]`** [`docs/product/quality.md`](../product/quality.md), [`docs/product/skew-targets.md`](../product/skew-targets.md), [`docs/scenarios.md`](../scenarios.md).
- **`[B2]`** [`docs/research/skew-measurement.md`](skew-measurement.md) (`#19`), [`docs/research/hidden-tab-away.md`](hidden-tab-away.md) (`#7`).
- **`[B3]`** [`docs/research/client-playback-sync.md`](client-playback-sync.md) (`#4`).
