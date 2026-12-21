# Prototype Pion fan-out tới 5 tab và phân tích Skew tự nhiên

Issue: [#70](https://github.com/vantai162/Beko/issues/70). Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Nền tảng:
[sfu-anatomy](sfu-anatomy.md) (`#28`), [skew-measurement](skew-measurement.md) (`#19`),
[drift-and-resync](drift-and-resync.md) và [skew-budget](skew-budget.md).

Code prototype (công cụ nghiên cứu, sẽ được viết lại khi triển khai `#72`):
[`media/cmd/pion-fanout/`](../../media/cmd/pion-fanout/) (`main.go`, `broadcaster.go`, `interceptors.go`, `netem.go`,
`media_source.go`, `index.html`, `prototype_test.go`). Script tái hiện toàn bộ số đo:
[`docs/research/scripts/pion-fanout-lab.sh`](scripts/pion-fanout-lab.sh) +
[`pion-fanout-lab.mjs`](scripts/pion-fanout-lab.mjs).

## Câu hỏi

Một prototype Go + `pion/webrtc` tối giản phát một luồng video + âm thanh tới **5 tab Chrome/Edge** thì **Skew tự
nhiên (chưa điều khiển)** là bao nhiêu trên LAN và trên mạng có throttling/mất gói, đâu là nguồn gây lệch (fan-out,
mạng, jitter buffer, decode, render)? Đồng thời kiểm chứng các câu hỏi còn mở từ
[#28](https://github.com/vantai162/Beko/issues/28): sai số ánh xạ của RTCP Sender Report mặc định Pion so với SR theo
PTS, Chrome có đưa `abs-capture-time` ra JS không, hiệu quả NACK khi mất gói, nhu cầu pacing ở bitrate cao và khả năng
đàm phán `flexfec-03`.

Mở khoá: [#5](https://github.com/vantai162/Beko/issues/5) (vòng điều khiển kín cho Server Stream),
[#71](https://github.com/vantai162/Beko/issues/71) (các mức Opus stereo) và
[#72](https://github.com/vantai162/Beko/issues/72) (media server production: ingest, mã hoá một lần, fan-out).

## Tóm tắt kết luận

- **Fan-out của Pion không gây lệch**: trên 5 `PeerConnection` dùng chung một `TrackLocalStaticRTP`, độ lệch thời điểm
  ghi gói cuối của cùng một frame giữa 5 `Viewer` chỉ **0,02–0,03 ms p99** (tối đa 0,47 ms ngay cả ở 8 Mbit/s).
- **Trên LAN (`lan × 5`, 1 ms ± 1 ms, 0% loss)**, Skew tự nhiên (cửa sổ 500 ms cặp xấu nhất, 3 lượt × 20 s) là
  **17,0–22,5 ms p50**, **28,8–37,5 ms p99** (khớp từng frame p99 **33,5–34,9 ms**). Dù dưới trần spoil ~100 ms p99,
  ngay trên LAN nó đã tiêu ~33% ngân sách; **~97% độ lệch trung bình đến từ jitter buffer thích nghi + A/V sync của
  Chrome** (`videoJbDelay` dao động độc lập 20,1–40,7 ms giữa các tab dù mạng y hệt nhau), còn render/vsync chỉ gây
  nhiễu pha từng frame (~15,5 ms p99), decode chỉ ~1,0–1,1 ms và gần như đồng nhất.
- **Trên mạng hỗn hợp (`het`: LAN + WAN + WAN-asym + Slow-4G, 0% loss)**, Skew tự nhiên vọt lên **233,5–245,7 ms p50**,
  **271,4–293,5 ms p99** — **gấp ~2,8× trần spoil ~100 ms p99**. Nguồn lệch gồm: **~68% từ truyền tải & tập hợp gói
  mạng** (+161,5 đến +163,5 ms), **~30% từ jitter buffer thích nghi của Chrome tự phình to** trên mạng jitter cao (+67,2
  đến +78,4 ms; `videoJbDelay` từ ~30 ms lên 110–130 ms, `audioJbDelay` lên 161–174 ms), **< 0,1 ms từ decode**, và
  **~2% trung bình từ render**. Chứng minh thực nghiệm rằng **đặt chung một `jitterBufferTarget` không giải được bài
  toán**; `#5` bắt buộc dùng vòng điều khiển kín cho từng `Viewer`.
- **Mất gói ngẫu nhiên 1%–5% ở WAN (40 ms RTT)**: NACK responder (4096 gói) phục hồi sạch với **0 PLI, 0 frame
  dropped**; cửa sổ 500 ms giữ **54,4–74,8 ms p99**, nhưng khung đơn lẻ cặp `lan–loss5` vọt lên **116–164 ms p99** do
  thêm ≥ 1 RTT chờ gửi lại.
- **Mạng bóp băng thông dưới bitrate luồng (`throttled` 1500 kbit/s + 1% loss, `throttled-tight` 900 kbit/s cho luồng
  ~1630 kbit/s)**: NACK responder mặc định của Pion không giới hạn tốc độ gửi lại tạo **bão NACK** (70.845–104.955 gói
  NACK được yêu cầu trong 20 s, thả 15.044–21.812 gói tại hàng đợi), video đứng hình còn 0–20 frame và Skew vọt lên
  **6,5–11,0 giây**. Kết luận: `#72` **bắt buộc giới hạn tỉ lệ/byte gửi lại NACK** và dùng ước lượng băng thông để
  `Auto` / `Degrade then Skip` hạ `Variant`.
- **Trả lời trọn bộ câu hỏi mở của `#28`**:
  1. **`abs-capture-time`**: Chrome 159 **chấp nhận và trả `captureTimestamp` trên 100% mẫu
     `getSynchronizationSources()`** (40/40 video, 40/40 audio, sai số **≤ 0,50 ms** so với PTS server, epoch NTP 1900
     ms), **với điều kiện media server là bên tạo SDP Offer** (đúng kiến trúc `service-boundary.md`; khi Chrome tạo
     Offer thì không kèm extension này). Chrome không điền `rVFC.captureTime` (0/600 mẫu).
  2. **RTCP SR mặc định Pion so với SR theo PTS**: Chrome trả `estimatedPlayoutTimestamp` theo epoch **NTP 1900 ms**.
     Khi giả lập dao động thời điểm nhả frame của encoder (25 ms), SR mặc định của Pion bị lệch dương **+11,8 đến
     +22,4 ms** (mean abs 12,0–22,7 ms), còn SR theo PTS (Phương án C `#28`) giảm khoảng một nửa sai số (`7,1–11,8 ms`
     mean abs) và `abs-capture-time` giữ **≤ 0,39 ms**.
  3. **Pacing ở 8 Mbit/s**: keyframe đạt 47–49 gói/frame, không pacing vẫn **0 gói mất, 0 NACK, 0 PLI** trên cả LAN,
     WAN và Slow-4G → giữ Pacing là **Won't** ở bản đầu.
  4. **FlexFEC-03**: Chrome 159 **đàm phán thành công `flexfec-03`** với Pion (`ConfigureFlexFEC03`), giảm NACK ở 2% loss
     nhưng tốn thêm ~30% gói và làm tăng missed rVFC callback (114–144/600) → giữ **tắt mặc định**.
- **Không cần ADR mới**: prototype là công cụ nghiên cứu được phép vứt đi khi làm `#72`; contract SR đã nằm trong
  [`service-boundary.md`](service-boundary.md), còn quyết định cuối về cơ chế điều khiển (`jitterBufferTarget` hay
  `playout-delay` + `abs-capture-time`) thuộc `#5`.

## Phương pháp đo, lựa chọn kỹ thuật và sai số phép đo

### Kiến trúc prototype (chạy bằng một lệnh)

Prototype đặt tại [`media/cmd/pion-fanout/`](../../media/cmd/pion-fanout/), dùng `pion/webrtc/v4` (`v4.2.30`) [S8]:

- **Một luồng nguồn, fan-out tới 5 tab**: `broadcaster.go` nạp sẵn vào RAM một đoạn H.264 Baseline 720p@30 fps (không
  B-frame, `slices=1`, `repeat-headers=1`, GOP 1 s = 30 frame, có dải nhị phân 12-bit ở mép trên mã hoá `frameIndex`
  giống `playout-lab.sh`) và Opus stereo 48 kHz 128 kbit/s (20 ms/gói), phát theo mốc thời gian tuyệt đối `BaseWall +
  n × frameDuration` vào đúng **một `TrackLocalStaticRTP` video và một `TrackLocalStaticRTP` audio** (chung `streamID`
  để Chrome bật A/V sync [S5]) gắn cho cả 5 `PeerConnection`. Nhờ `TrackLocalStaticRTP` giữ nguyên `rtpTimestamp` giữa
  các peer [S8], cả 5 tab nhận cùng một `rtpTimestamp` cho cùng một frame.
- **Giả lập mạng UDP theo từng Viewer không cần root**: thay vì `tc netem` (đòi quyền root/container), mỗi
  `PeerConnection` dùng một `netemPacketConn` bọc `net.UDPConn` qua `webrtc.NewICEUDPMux` [S8], áp độc lập cho từng
  `Viewer`: độ trễ một chiều, jitter phân phối mũ giữ thứ tự FIFO theo luồng (tránh đảo gói giả trên LAN 0% loss, tương
  đồng `netem-proxy.mjs`), tỉ lệ mất gói ngẫu nhiên và bóp băng thông downlink (hàng đợi tail-drop `MaxNetemQueueDelay
  = 400 ms`). Phân tách gói theo **RFC 7983 §7** [S4]: chỉ áp mất gói và bóp băng thông cho RTP/RTCP (byte đầu
  `128..191`), giữ nguyên STUN (`0..3`) và DTLS (`20..63`) để bắt tay ICE/DTLS ổn định.

### So sánh hai cách triển khai signaling & đo đạc trong prototype

| Khía cạnh | Phương án 1: Browser tạo Offer + đọc `mediaTime` | Phương án 2 (chọn): Server tạo Offer + khớp `rtpTimestamp` + đối chứng dải 12-bit |
|---|---|---|
| Đàm phán `abs-capture-time` | Chrome không tự đưa `abs-capture-time` vào Offer (đã kiểm chứng thực nghiệm: `offerHasAbsCapture = false`) | Pion đưa `abs-capture-time` vào Offer (đúng `service-boundary.md`), Chrome 159 chấp nhận 100% |
| Khớp "cùng một frame" trên WebRTC | `rVFC.mediaTime` có thể bằng 0 hoặc lệch mốc trên WebRTC [S1] | `rVFC.rtpTimestamp` khớp chính xác 100% với dải 12-bit vẽ trong ảnh (598–600/600 frame) |
| Giả lập mạng 5 `Viewer` không đồng nhất | `tc netem` trên loopback tác động đều cả 5 tab (khó tách profile theo tab) | `netemPacketConn` per-Viewer qua `ICEUDPMux`: chạy đồng thời 5 profile khác nhau bằng 1 lệnh |

### Công thức đo Skew và phân rã nguồn lệch (theo `#19`)

Mọi cửa sổ Chrome chạy trên cùng một máy Linux (cùng đồng hồ hệ điều hành, sai số clock sync = 0 như thí nghiệm `#19`
và `#4`). Mỗi tab quy đổi mốc monotonic `performance.now()` sang OS epoch ms bằng trung bình `(Date.now() -
(performance.timeOrigin + performance.now())) + 0,5 ms` (bù làm tròn xuống của `Date.now()`).

- **Skew theo phương pháp `#19`** (`skew-measurement.md`):
  - **Phương án A (khớp từng frame)**: với mỗi cặp `(A, B)` trong $\binom{5}{2} = 10$ cặp, ghép frame cùng
    `rtpTimestamp` và tính `Skew(A, B) = expectedDisplayTime_B − expectedDisplayTime_A` [S1].
  - **Cửa sổ 500 ms cặp xấu nhất** (chuẩn báo cáo `#19`/`#20`/`#4`): trong mỗi cửa sổ 500 ms có ≥ 3 mẫu khớp
    (`MinSamplesPerPairWindow = 3`), lấy trị tuyệt đối trung bình của từng cặp rồi lấy `max` qua 10 cặp.
  - **Phương án B (lấy mẫu thưa 10 Hz + nội suy)**: giữ 1 mẫu mỗi `100 ms`, nội suy tuyến tính theo `rtpTimestamp` với
    `MAX_INTERPOLATION_GAP_MS = 250 ms`.
- **Phân rã từng millisecond của độ trễ và Skew** cho mỗi frame `R`:
  1. `Fan-out spread` (server): `max(lastWriteMs) − min(lastWriteMs)` của gói có `Marker=1` trên 5 `PeerConnection`.
  2. `Mạng + tập hợp gói`: `rVFC.receiveTime − serverSendStartMs` (chênh giữa 2 Viewer là `Δnet`).
  3. `Jitter buffer + decode`: `rVFC.presentationTime − rVFC.receiveTime` (đối chiếu với `getStats()` `inbound-rtp`:
     `ΔjitterBufferDelay / ΔjitterBufferEmittedCount`, `ΔtotalDecodeTime / ΔframesDecoded`,
     `ΔtotalAssemblyTime / ΔframesAssembledFromMultiplePackets` [S2]).
  4. `Render / compositor + vsync`: `rVFC.expectedDisplayTime − rVFC.presentationTime` (`Δrender`).

### Sai số của chính phép đo

1. **Khớp `rtpTimestamp` với frame hiển thị thật**: đối chứng trực tiếp bằng dải nhị phân 12-bit đọc từ `<canvas>` cho
   tỉ lệ khớp **100,0%** trên mọi `Viewer` không bị nghẽn (598–600/600 frame, `missedCallbacks = 0–4`).
2. **Độ lệch đồng hồ giữa Go server và Chrome trên cùng máy**: cùng đọc đồng hồ hệ điều hành, cộng thêm sai số quy đổi
   `performance.timeOrigin` ↔ `Date.now()` khoảng **±0,5 ms** (xác nhận trực tiếp qua sai số `abs-capture-time` chỉ
   **±0,06 đến ±0,50 ms**). Sai số này chỉ tác động vào độ trễ tuyệt đối (`e2e`, `netTransit`), **triệt tiêu** khi trừ
   giữa hai tab Chrome trong phép tính Skew.
3. **Độ thô mẫu `getStats()` 500 ms khi đánh giá `estimatedPlayoutTimestamp`**: `getStats()` đọc cách nhau 500 ms và so
   với frame rVFC gần nhất (`±16,7 ms` nửa chu kỳ khung 30 fps) nên sai số nền của phép đo `estimatedPlayoutTimestamp`
   vốn đã vào cỡ ~5–11 ms ngay cả khi SR lý tưởng; tuy vậy đủ nhạy để phân biệt rõ mức lệch hệ thống +12 đến +22 ms khi
   có jitter encoder.
4. **Phần không đo được bằng code**: độ trễ từ `expectedDisplayTime` ra photon màn hình và độ trễ loa/tai nghe
   (`Perceived Skew`, xem "Giới hạn và hướng mở rộng").

## Số đo

### Môi trường và cách tái hiện

- **Máy đo**: Linux x86_64, Go `1.27.0`, FFmpeg `8.1.4` (`libx264`, `libopus`), Node `22.23.4`, Google Chrome
  `159.0.8154.58` (chế độ có cửa sổ `--ozone-platform=x11`, 5 cửa sổ xếp một hàng không che nhau ở mép trên màn hình).
- **Nguồn thử**: H.264 Baseline 1280×720 @ 30 fps, `1500 kbit/s` (kịch bản `burst-8m`: `8000 kbit/s`), GOP 30 frame (1
  s), kèm Opus stereo 48 kHz `128 kbit/s` (20 ms/gói).
- **Số lần lặp**: 3 lượt × 20 s đo (sau 4 s warmup) cho `lan`, `het`, `throttled`, `loss`; 1 lượt × 20 s cho 4 cấu hình
  `sr-compare`, `burst-8m` và `flexfec-check`.

Chạy thử tương tác bằng một lệnh (tự tạo media, mở 5 tab tới `http://127.0.0.1:8090`):

```bash
cd media && go run ./cmd/pion-fanout
```

Tái hiện trọn bộ bảng số đo bên dưới bằng một lệnh:

```bash
docs/research/scripts/pion-fanout-lab.sh /tmp/pion-lab-full all 3 20
```

### Bảng 1 — Skew tự nhiên (không điều khiển) trên 5 tab Chrome

Đơn vị: ms. Cửa sổ 500 ms tính trên cặp xấu nhất trong 10 cặp; cột cuối là p99 của tất cả các cặp khi khớp từng frame.

| Kịch bản | Profile 5 tab (`v0..v4`) | Lượt | Cửa sổ 500 ms p50 | Cửa sổ 500 ms p99 | Thưa 10 Hz p99 | Khớp frame mọi cặp p99 | Fan-out server p99 |
|---|---|---:|---:|---:|---:|---:|---:|
| **`lan`** | `lan × 5` (1 ± 1 ms) | 1 / 2 / 3 | 22,5 / 17,0 / 17,6 | **37,5 / 28,8 / 32,0** | 42,6 / 26,6 / 40,0 | 34,9 / 33,6 / 33,5 | 0,03 / 0,03 / 0,02 |
| **`het`** | `lan, lan, wan, wan-asym, slow4g` | 1 / 2 / 3 | 235,9 / 233,5 / 245,7 | **271,4 / 273,6 / 293,5** | 275,7 / 267,4 / 297,7 | 267,2 / 266,8 / 284,1 | 0,03 / 0,03 / 0,03 |
| **`loss`** | `lan, loss1, loss2, loss5, wan` | 1 / 2 / 3 | 33,1 / 27,8 / 46,6 | **57,5 / 74,8 / 54,4** | 84,6 / 104,0 / 99,2 | 99,6 / 67,1 / 82,6 | 0,03 / 0,02 / 0,02 |
| **`throttled`** | `lan, wan, loss2, throttled (1500k+1%), throttled-tight (900k)` | 1 / 2 / 3 | 34,3 / 39,5 / 33,3 | **9812 / 50,6\* / 6461** | 55,7 / 50,6 / 66,6\*\* | **9449 / 7482 / 6531** | 0,03 / 0,02 / 0,03 |
| **`burst-8m`** | `lan, lan, wan, wan, slow4g` (**8 Mbit/s**) | 1 | 290,8 | **318,1** | 320,0 | 316,8 | 0,02 |

> \* Ở `throttled` lượt 2, `v3` và `v4` bị đứng hình chỉ hiện 20 và 7 frame trong cả 20 s nên không cửa sổ 500 ms nào đủ
> `MinSamplesPerPairWindow = 3` để ghi nhận vào cửa sổ; phép đo khớp từng frame thấy rõ p99 **7.482 ms** (max **11.050
> ms**).
> \*\* Tương tự, `interpolatedSkewMs` (lấy mẫu thưa 10 Hz) bỏ qua mọi khoảng hở > `MAX_INTERPOLATION_GAP_MS` (250 ms) nên
> **che mất hoàn toàn các `Viewer` đang đứng hình** — một điểm bắt buộc lưu ý khi báo telemetry ở app (`#20`/`#5`).

### Bảng 2 — Phân rã nguồn gây lệch trên từng giai đoạn pipeline (lượt tiêu biểu, ms)

Số liệu đo từng `Viewer` (p50) từ rVFC + `getStats()` (`inbound-rtp`):

| Kịch bản · Viewer (profile) | Khung nhận (bỏ) | Mạng `netTransit` p50 / p99 | `videoJbDelay` TB (`target` / `min`) | `audioJbDelay` TB | Decode TB | Assembly TB | Render p50 | E2E `send→display` p50 / p99 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `lan` · `v0` (`lan`) | 598 (1) | 3,6 / 7,9 | **40,7** (46,8 / 12,2) | 50,4 | 1,04 | 1,41 | 25,2 | 69,0 / 100,9 |
| `lan` · `v4` (`lan`) | 599 (0) | 3,5 / 7,9 | **20,1** (25,6 / 12,6) | 32,0 | 1,07 | 1,37 | 23,9 | 50,5 / 69,7 |
| `het` · `v0` (`lan`) | 599 (0) | 3,7 / 8,0 | **23,3** (29,4 / 13,7) | 33,3 | 1,07 | 1,28 | 24,7 | 49,6 / 82,7 |
| `het` · `v2` (`wan`) | 599 (0) | 32,3 / 55,5 | **46,1** (47,1 / 19,2) | 62,1 | 1,05 | 6,43 | 24,1 | 98,9 / 133,5 |
| `het` · `v3` (`wan-asym`) | 598 (0) | 21,2 / 40,5 | **36,8** (38,4 / 16,9) | 57,7 | 1,03 | 6,02 | 24,8 | 81,3 / 115,9 |
| `het` · `v4` (`slow4g`) | 595 (4) | **162,3 / 256,8** | **109,8** (109,9 / 95,5) | **167,1** | 1,05 | **17,27** | 29,6 | **282,6 / 333,6** |
| `burst-8m` · `v0` (`lan`) | 599 (0) | 5,8 / 9,5 | 27,8 (32,4 / 12,0) | 33,5 | 1,55 | 3,02 | 24,5 | 57,7 / 76,3 |
| `burst-8m` · `v4` (`slow4g`) | 594 (3) | **197,6 / 333,8** | **147,5** (129,9 / 83,0) | **182,7** | 1,55 | **29,40** | 14,6 | **340,4 / 392,7** |

Phân rã trực tiếp `Δdisplay = Δnet + Δ(JB+decode) + Δrender` trên cặp xấu nhất (trung bình ± p99 từng frame):

| Kịch bản · Cặp xấu nhất | Tổng Skew TB / p99 | `Δfanout` p99 | `Δnet` TB / p99 | `Δ(JB + decode)` TB / p99 | `Δrender` TB / p99 |
|---|---:|---:|---:|---:|---:|
| `lan` (lượt 1) · `v0–v4` (`lan` vs `lan`) | −21,5 / 50,3 | 0,03 | −0,1 / 5,2 | **−20,8** / 3,3 (max 53,4) | −0,5 / 15,5 |
| `het` (3 lượt) · `v0/v1–v4` (`lan` vs `slow4g`) | **+231,3 đến +238,3** / 282,7–300,8 | 0,03 | **+161,5 đến +163,5** / 248,8–263,2 | **+67,2 đến +78,4** / 141,8–172,5 | −3,8 đến +5,1 / 15,1–17,6 |
| `loss` (3 lượt) · `v0–v3` (`lan` vs `loss5`) | +22,6 đến +36,3 / **116,4–163,8** | 0,02 | **+43,8 đến +44,8** / **174,2–200,3** | −13,4 đến +1,3 / 15,1–37,1 | −8,9 đến −8,1 / 3,5–5,0 |
| `burst-8m` · `v0–v4` (`lan` vs `slow4g`) | +285,6 / 333,5 | 0,02 | **+200,0** / 327,9 | **+95,2** / 176,6 | −9,6 / 5,5 |

### Bảng 3 — NACK khi mất gói, bão NACK khi bóp băng thông, và FlexFEC-03 (`#28`)

| Kịch bản · Profile | Gói server thả (ngẫu nhiên / hàng đợi) | Gói nhận tại Chrome | NACK gửi (Chrome) / Gói NACK tới server | PLI / Frame dropped | Khung rVFC (20 s) | E2E p50 / p99 (ms) |
|---|---:|---:|---:|---:|---:|---:|
| `loss` · `wan` (0% loss) | 0 / 0 | 3.403–3.470 | 0 / 0 | 0 / 0 | 597–599 | 83–113 / 115–131 |
| `loss` · `loss1` (1% loss) | 57–69 / 0 | 3.401–3.473 | 31–43 / 43–56 | **0 / 0** | 588–596 | 82–95 / 114–127 |
| `loss` · `loss2` (2% loss) | 106–115 / 0 | 3.398–3.481 | 65–68 / 88–90 | **0 / 0** | 578–589 | 82–112 / 130–131 |
| `loss` · `loss5` (5% loss) | 317–333 / 0 | 3.385–3.477 | 183–194 / 248–252 | **0 / 0** | 535–560 | 82–97 / 197–216 |
| `throttled` · `throttled` (1500k + 1%) | 177–191 / **15.044–16.219** | 2.836–2.843 | 1.279–1.306 / **70.845–76.840** | 5–7 / 0 | **13–20** | **7.462–8.914 / 10.075–11.092** |
| `throttled` · `throttled-tight` (900k) | 0 / **20.977–21.812** | 1.658–1.668 | 1.260–1.275 / **101.885–104.955** | 8–79 / 0 | **0–7** | **8.701–11.927 / 10.409–12.144** |
| `burst-8m` · `slow4g` (8 Mbit/s, không pacing) | 0 / 0 | 16.814 | **0 / 0** | **0 / 0** | 594 | 340,4 / 392,7 |
| `flexfec-check` · `loss2` (**bật FlexFEC-03**) | 132 / 0 | **4.469** (+30%) | 37 / 63 | 0 / 0 | 436 (miss 144) | 70,2 / 104,5 |

### Bảng 4 — RTCP Sender Report (`default` vs `pts`) và `abs-capture-time` (`#28`)

| Cấu hình | Sai số `estimatedPlayoutTimestamp` TB (dấu, ms) | Sai số `estimatedPlayoutTimestamp` TB tuyệt đối (ms) | p99 tuyệt đối (LAN/WAN · Slow-4G, ms) | `abs-capture-time` hiện diện (`getSynchronizationSources`) | Sai số `captureTimestamp` so với PTS server (maxAbs, ms) |
|---|---:|---:|---:|---:|---:|
| `sr=default`, jitter encoder `0 ms` | −1,7 đến +14,0 | 5,2–14,9 | 20,4–31,1 · 75,8 | 40/40 (100%) | **≤ 0,42** |
| `sr=pts`, jitter encoder `0 ms` | +1,3 đến +10,1 | 6,0–11,1 | 11,1–23,4 · 123,4 | 40/40 (100%) | **≤ 0,39** |
| **`sr=default`, jitter encoder `25 ms`** | **+11,8 đến +22,4** | **12,0–22,7** | **32,2–42,8 · 155,5** | 40/40 (100%) | **≤ 0,50** |
| **`sr=pts`, jitter encoder `25 ms`** | **+0,3 đến +11,2** | **7,1–11,8** | **13,6–21,7 · 110,9** | 40/40 (100%) | **≤ 0,39** |

## Phân tích nguồn gây lệch

1. **Vòng lặp fan-out của Pion (`< 0,03 ms p99`)**: `TrackLocalStaticRTP` phát tuần tự cho 5 `PeerConnection` mất chưa
   tới 30 µs ở 1,5–8 Mbit/s. Không cần tối ưu hay song song hoá vòng lặp fan-out cho quy mô 4–5 `Viewer`.
2. **Đường truyền mạng & tập hợp gói (~68% Skew ở `het`)**: ngoài one-way delay (75 ms ở Slow-4G), jitter nối tiếp trên
   luồng nhiều gói/frame làm `videoAssemblyTime` tăng mạnh (1,3 ms trên LAN → 18 ms trên Slow-4G ở 1,5 Mbit/s → 29,4 ms
   ở 8 Mbit/s), khiến tổng `netTransit` p50 đạt 162–198 ms (p99 tới 269–334 ms). Khi có mất gói 5%, thời gian đợi NACK
   (≥ 1 RTT) tạo các gai `netTransit` 178–203 ms.
3. **Jitter buffer thích nghi & A/V sync của Chrome (~97% độ lệch trung bình trên LAN, ~30% trên `het`)**:
   - Đây là nguồn gây lệch **bên trong trình duyệt lớn nhất**. Trên cùng một mạng LAN y hệt, các tab tự hội tụ về
     `videoJbDelay` khác nhau 10–21 ms (`20,1–40,7 ms`) vì mỗi tab đồng bộ video theo `audioJbDelay` (NetEq) [S5][S6].
   - Trên `slow4g`, libwebrtc tự nâng `videoJbMinDelay` lên 90–104 ms và `audioJbDelay` lên 161–174 ms để chống giật,
     vô tình **cộng thêm ~70–95 ms Skew** so với `Viewer` trên LAN.
   - Hệ quả trực tiếp cho `#5`: bộ điều khiển kín phải đo **E2E thật của từng `Viewer`** (`expectedDisplayTime` trừ mốc
     PTS của frame đó lấy từ `abs-capture-time` hoặc RTCP SR) rồi nâng `jitterBufferTarget` (hoặc `playout-delay`) riêng
     cho các `Viewer` đang chạy sớm hơn mục tiêu chung của `Room`.
4. **Giải mã (`decode`)**: rất nhỏ và ổn định (~0,9–1,1 ms ở 1,5 Mbit/s; ~1,5 ms ở 8 Mbit/s trên máy dev), chênh lệch
   giữa 5 tab **< 0,1 ms**. Lưu ý máy dev là desktop mạnh; máy `Viewer` yếu dùng giải mã phần mềm có thể có decode time
   chục ms (vẫn tự động nằm trong phép đo E2E của vòng điều khiển kín `#5`).
5. **Render / compositor + vsync**: độ trễ `expectedDisplayTime − presentationTime` dao động quanh 24–25 ms (≈ 3–4
   vsync hoặc 1,5 chu kỳ 60 Hz trong cửa sổ X11). Trung bình độ chênh giữa hai tab gần bằng 0 (−4 đến +5 ms), nhưng từng
   frame tạo nhiễu pha **~15–18 ms p99** — khớp hoàn toàn với kết luận của `#19` rằng phải báo và điều khiển Skew theo
   cửa sổ chứ không theo từng frame đơn lẻ.
6. **Nghẽn băng thông & bão NACK**: khi băng thông thực < bitrate `Variant` (`throttled` 1500k + 1% loss cho luồng tổng
   ~1750k gồm audio + header, hoặc `900k`), NACK không giới hạn làm sập hoàn toàn luồng (6–12 s Skew, đứng hình). Điều
   này khẳng định **Synchronized Playout không thay thế được congestion control + `Auto`/`Degrade then Skip`**.

## Tuỳ chọn đưa vào app

Theo nguyên tắc "research → configurable" ([`research-issues.md`](../process/research-issues.md)). Mặc định in đậm.

| Tuỳ chọn | Mức | Ai đặt | Trade-off | Mitigation khi máy/mạng không kham nổi |
|---|---|---|---|---|
| Nguồn ánh xạ RTP → giờ server | **RTCP SR theo PTS + `abs-capture-time`** / chỉ RTCP SR theo PTS | Code / Instance (env) | `abs-capture-time` thêm 8 byte/gói (~0,2% ở 1,5 Mbit/s) nhưng cho độ chính xác < 0,5 ms ngay từ frame đầu | Tắt `abs-capture-time`, lùi về RTCP SR theo PTS (sai số ~7–12 ms) |
| Cỡ bộ đệm NACK responder (`NackResponderSize`) | **4096 gói** (tính từ `Quality Ceiling`) / 1024–32768 | Instance (env) | Bộ đệm lớn tốn RAM (~4,9 MB/track/Viewer ở 4096 gói) nhưng đủ giữ gói khi độ trễ mục tiêu cao | Giảm về 1024–2048 gói trên máy chủ ít RAM |
| Giới hạn gửi lại NACK (`NackMaxRetransmits`, băng thông gửi lại) | **Bật (tối đa 3 lần/gói, chặn lặp trong `min(100 ms, 2×RTT)`)** / tắt | Code (`#72`) | Chặn tuyệt đối bão NACK 70k–105k gói như đo ở `throttled`; nếu mạng quá xấu sẽ xin keyframe thay vì cố gửi lại mãi | Kết hợp GCC chỉ đo → gợi ý `Auto` hạ `Variant` hoặc `Degrade then Skip` |
| FlexFEC-03 | **Tắt** / bật | Instance (env, sau `#72`) | Giảm NACK khi mất gói đều, nhưng tốn +30% upload server và tăng missed rVFC trong thực nghiệm Pion | Giữ tắt mặc định; ưu tiên NACK vì Media File chịu được thêm 1 RTT |
| Pacing RTP | **Tắt** / bật | Instance (env, sau `#72`) | Không mất gói ở 8 Mbit/s không pacing; bật pacing thêm trễ xếp hàng nhỏ khi gửi keyframe | Chỉ bật nếu mạng thật hoặc `Quality Ceiling` > 15–20 Mbit/s thấy mất gói đúng nhịp keyframe |

## Đề xuất

1. **Khởi động `#5` trên nền `abs-capture-time` + RTCP SR theo PTS (Server-Offer)**:
   - Media server **bắt buộc là bên tạo SDP Offer** (đã chốt ở `service-boundary.md`) và đăng ký header extension
     `http://www.webrtc.org/experiments/rtp-hdrext/abs-capture-time` [S7] cùng RTCP Sender Report tự viết theo đồng hồ
     server + PTS (Phương án C của `#28`).
   - Phía web lấy mốc PTS wall-clock của frame từ `RTCRtpReceiver.getSynchronizationSources().captureTimestamp` [S3] (đã
     đo sai số ≤ 0,5 ms trên Chrome 159, epoch NTP 1900 ms) để tính E2E thật của từng `Viewer` và làm đầu vào cho vòng
     điều khiển `jitterBufferTarget` / `playout-delay`; dùng `estimatedPlayoutTimestamp` (cũng epoch NTP 1900 ms) làm
     fallback khi extension không được đàm phán.
2. **Mục tiêu Skew cho `(Server Stream, Media File)`**: **chưa chốt ở issue này** — thuộc AC của
   [#5](https://github.com/vantai162/Beko/issues/5) sau khi đo vòng điều khiển kín. Số đo nền ở đây cho thấy trên mạng
   hỗn hợp `het`, không điều khiển đạt **271–293 ms p99** (vượt xa trần spoil ~100 ms); do đó `#5` phải kéo được Skew
   cửa sổ 500 ms xuống dưới trần spoil bằng cách cân bằng `E2E` của các `Viewer` về mức trần của `Viewer` chậm nhất
   (cỡ ~300–400 ms với `slow4g`).
3. **Bắt buộc có NACK cap và bảo vệ chống bão NACK trong `#72`**:
   - Không dùng nguyên `nack.NewResponderInterceptor` không giới hạn của Pion cho production; bổ sung giới hạn số lần
     gửi lại mỗi gói và giới hạn băng thông gửi lại (học ý tưởng LiveKit trong `sfu-anatomy.md`).
4. **Telemetry phát hiện `Lagging Viewer` cho Server Stream**: không chỉ dựa vào `interpolatedSkewMs` (vì khoảng hở >
   250 ms bị bỏ qua sẽ che mất `Viewer` đang đứng hình như ở `throttled`); phải kết hợp giám sát khoảng lặng giữa hai
   rVFC callback (`frameStallTimeout`).

### Named constants đề xuất (cập nhật từ số đo `#70`)

| Tên | Giá trị | Nguồn / Số đo |
|---|---|---|
| `SenderReportInterval` | `1 s` | Giữ từ `sfu-anatomy.md` [S8]; xác nhận ổn định với `estimatedPlayoutTimestamp` trên Chrome 159 |
| `NackResponderSizeDefault` | `4096` gói | `sfu-anatomy.md` + số đo `loss` (0 PLI, 0 frame dropped tới 5% loss ở 1,5 Mbit/s) |
| `MaxNetemQueueDelay` (lab) | `400 ms` | *Lựa chọn kịch bản lab*: cỡ bộ đệm router tầm trung để bộc lộ bão NACK khi bóp băng thông |
| `NackMaxRetransmitsPerPacket` (`#72`) | `3` lần | Ý tưởng LiveKit `sequencer.go` (`sfu-anatomy.md`); cần thiết để chặn bão 70k–105k gói NACK đo ở `throttled` |
| `NackRetransmitRateCapRatio` (`#72`) | `0,25` (25% bitrate luồng) | *Lựa chọn kỹ thuật*: ngăn gửi lại NACK chiếm hết băng thông làm sập luồng khi băng thông thực < bitrate `Variant` |
| `NTP_EPOCH_OFFSET_MS` (web `#5`) | `2_208_988_800_000 ms` | RFC 5905 §6 [S9]; xác nhận thực nghiệm cả `estimatedPlayoutTimestamp` và `captureTimestamp` trên Chrome 159 đều dùng epoch NTP 1900 ms |

## Câu hỏi còn mở

Mỗi câu kèm mặc định đang dùng; không chặn công việc tiếp theo:

1. **Hiệu quả vòng điều khiển kín `jitterBufferTarget` so với `playout-delay` extension ở `#5`**: Chrome đáp ứng nhanh
   cỡ nào khi tăng/giảm `jitterBufferTarget`, có làm méo tiếng Opus hoặc trượt A/V sync không? Mặc định: đo trực tiếp
   ≥ 2 cơ chế ở `#5` trên chính nền prototype này.
2. **Đa máy thật khác phần cứng & màn hình (60 Hz vs 144 Hz, GPU khác nhau)**: decode time và `expectedDisplayTime −
   presentationTime` giữa hai máy khác nhau sẽ đóng góp bao nhiêu vào Skew? Mặc định: vòng điều khiển kín `#5` đo tại
   `expectedDisplayTime` nên tự bù được cả khác biệt decode và compositor giữa các máy.
3. **Edge desktop**: chưa đo riêng; cùng engine Chromium/libwebrtc nên mặc định coi tương đương Chrome 159.
4. **Hành vi `FlexFEC-03` gây tăng missed rVFC (114–144/600) trên Pion `v4.2.30`**: chưa mổ sâu nguyên nhân vì FlexFEC
   đang tắt mặc định; chỉ điều tra lại nếu sau này mạng thật có mất gói cao mà RTT quá lớn khiến NACK không kịp.

## Giới hạn và hướng mở rộng

- **Phần cứng & người thật (ngoài phạm vi)**: không đo được độ trễ từ `expectedDisplayTime` tới ánh sáng màn hình và từ
  Opus ra loa/tai nghe Bluetooth (`Perceived Skew`, cần photodiode và audio interface như đã ghi ở `skew-budget.md` và
  `skew-measurement.md`).
- **Giả lập mạng user-space**: `netemPacketConn` mô phỏng hàng đợi FIFO và mất gói Bernoulli độc lập; mất gói theo cụm
  (Gilbert–Elliott trên Wi-Fi yếu) có thể đòi hỏi cửa sổ NACK dài hơn — có thể bổ sung mô hình burst loss vào `netem.go`
  nếu cần ở `#5` hoặc `#72`.
- **Chỉ một `Variant` cố định (720p30 H.264 + Opus 128 kbit/s)**: chưa đo đổi `Variant` hoặc chuyển keyframe theo PLI
  (thuộc `#72` và đã có số đo chuyển layer sơ bộ ở `variant-switching.md`).

## Story tiếp theo

- [#5](https://github.com/vantai162/Beko/issues/5) **Synchronized Playout cho Server Stream: vòng điều khiển kín từng
  Viewer**: kế thừa trực tiếp `media/cmd/pion-fanout/` (Server-Offer + `abs-capture-time` + SR theo PTS + `netem.go`),
  thử nghiệm ≥ 2 cơ chế điều khiển (`jitterBufferTarget` vs `playout-delay`), đo p99 Skew 5 Viewer và độ trễ đầu–cuối
  phải trả, chốt mục tiêu Skew của `(Server Stream, Media File)` vào `docs/scenarios.md`.
- [#72](https://github.com/vantai162/Beko/issues/72) **Media server: ingest, mã hoá một lần, fan-out**: viết lại sạch
  vào `media/internal/{rtc,playout,stream,encode}` với NACK cap (`NackMaxRetransmitsPerPacket`,
  `NackRetransmitRateCapRatio`), Server-Offer bật `abs-capture-time` + SR theo PTS, giữ FlexFEC và Pacing tắt mặc định.
- [#71](https://github.com/vantai162/Beko/issues/71) **Các mức Opus stereo của Server Stream**: dùng nền fan-out và số
  đo `audioJbDelay` (30–50 ms LAN, 161–174 ms Slow-4G) làm tham chiếu khi thử các mức bitrate Opus.

## Nguồn

- [S1] WICG. *HTMLVideoElement.requestVideoFrameCallback()*. <https://wicg.github.io/video-rvfc/> (`expectedDisplayTime`,
  `presentationTime`, `receiveTime`, `rtpTimestamp`, `captureTime`, `processingDuration`).
- [S2] W3C. *Identifiers for WebRTC's Statistics API*. <https://w3c.github.io/webrtc-stats/> (`RTCInboundRtpStreamStats`:
  `jitterBufferDelay`, `jitterBufferTargetDelay`, `jitterBufferMinimumDelay`, `totalDecodeTime`, `totalAssemblyTime`,
  `estimatedPlayoutTimestamp`, `nackCount`, `pliCount`).
- [S3] W3C. *WebRTC Extensions*. <https://w3c.github.io/webrtc-extensions/> (`RTCRtpSynchronizationSource.captureTimestamp`,
  `RTCRtpReceiver.jitterBufferTarget`).
- [S4] Petit-Huguenin M., Salgueiro G. *RFC 7983: Multiplexing Scheme Updates for Secure Real-time Transport Protocol
  (SRTP) Extension for Datagram Transport Layer Security (DTLS)*, §7. <https://www.rfc-editor.org/rfc/rfc7983#section-7>
- [S5] Schulzrinne H. et al. *RFC 3550: RTP: A Transport Protocol for Real-Time Applications*, §6.4.1 (Sender Report).
  <https://www.rfc-editor.org/rfc/rfc3550#section-6.4.1>
- [S6] libwebrtc `modules/video_coding/timing/timing.cc` (`TargetDelay`, `RenderTime`) và `video/rtp_streams_synchronizer2.cc`
  (A/V sync theo NetEq). <https://webrtc.googlesource.com/src/+/refs/heads/main/modules/video_coding/timing/timing.cc>
- [S7] libwebrtc RTP header extension `abs-capture-time`.
  <https://webrtc.googlesource.com/src/+/refs/heads/main/docs/native-code/rtp-hdrext/abs-capture-time/README.md>
- [S8] Pion modules sử dụng trong prototype (`media/go.mod`): `github.com/pion/webrtc/v4@v4.2.30`
  (`TrackLocalStaticRTP`, `NewICEUDPMux`, `ConfigureFlexFEC03`), `github.com/pion/interceptor@v0.1.53`
  (`pkg/nack`, `pkg/report`), `github.com/pion/rtp@v1.10.6` (`AbsCaptureTimeExtension`, `codecs.H264Payloader`),
  `github.com/pion/rtcp@v1.2.21`.
- [S9] Mills D. et al. *RFC 5905: Network Time Protocol Version 4*, §6 (NTP epoch 1900-01-01, offset 2.208.988.800 s).
  <https://www.rfc-editor.org/rfc/rfc5905#section-6>
- [S10] Ott J. et al. *RFC 4585: Extended RTP Profile for RTCP-Based Feedback (RTP/AVPF)*, §6.2.1 (NACK), §6.3.1 (PLI).
  <https://www.rfc-editor.org/rfc/rfc4585>
- [S11] Zanaty M. et al. *RFC 8627: RTP Payload Format for Flexible Forward Error Correction (FEC)*.
  <https://www.rfc-editor.org/rfc/rfc8627>
