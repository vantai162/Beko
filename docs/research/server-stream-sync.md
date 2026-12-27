# Synchronized Playout cho Server Stream: vòng điều khiển kín từng Viewer

Issue: [#5](https://github.com/vantai162/Beko/issues/5). Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Nền tảng:
[pion-fanout-skew](pion-fanout-skew.md) (`#70`), [drift-and-resync](drift-and-resync.md),
[skew-targets](../product/skew-targets.md).

Code (công cụ nghiên cứu, viết lại khi làm `#73`): [`media/cmd/pion-fanout/`](../../media/cmd/pion-fanout/)
(`playout_control.go` là luật điều khiển, `control_http.go`, `index.html`, `playout_control_test.go`). Tái hiện số đo:
[`server-stream-sync-lab.sh`](scripts/server-stream-sync-lab.sh) +
[`server-stream-sync-report.mjs`](scripts/server-stream-sync-report.mjs).

## Câu hỏi

Làm sao để các Viewer nhận cùng một luồng WebRTC hiện cùng frame cùng lúc, khi đặt chung một `jitterBufferTarget`
không làm khớp? Mở khoá [#73](https://github.com/vantai162/Beko/issues/73) và mục tiêu Skew của (Server Stream, Media
File).

## Tóm tắt kết luận

- **Vòng điều khiển kín đưa Skew trên mạng hỗn hợp từ 257–277 ms xuống 11–14 ms p99** (5 tab, LAN tới Slow-4G). Đặt
  chung một `jitterBufferTarget` 300 ms vẫn còn 157–163 ms.
- **Chọn `jitterBufferTarget` (phương án C)**. Extension `playout-delay` (phương án D) khớp hình ngang bằng (13–17 ms)
  nhưng tiếng vẫn lệch giữa các Viewer 77–99 ms và lệch với hình ~110 ms, vì extension chỉ áp cho video.
- **Cái giá là độ trễ đầu-cuối**: cả Room chậm bằng Viewer chậm nhất cộng khoảng dư. ~131–146 ms khi mọi người ở LAN,
  ~228–250 ms khi có mất gói tới 5%, ~459–485 ms khi có một Viewer Slow-4G. Media File chấp nhận được
  ([skew-targets](../product/skew-targets.md)).
- **Mạng của một Viewer xấu đi đột ngột**: Skew vọt lên 93–130 ms, hết vượt 100 ms sau tối đa 6,5 s và hết vượt 40 ms
  sau 6,5–7,5 s. Đây là lúc duy nhất trong các kịch bản còn theo kịp mà vòng kín vượt trần ~100 ms.
- **Đổi Variant giữa chừng (720p ↔ 360p) không gây lệch**: Skew cao nhất 9–12 ms, 0 NACK, 0 PLI.
- **Viewer có băng thông dưới bitrate thì vòng điều khiển không cứu được**, nhưng cũng không kéo cả Room theo: 4 Viewer
  còn lại giữ 9–17 ms p99. Viewer đó thuộc Sync Policy và `#72`.
- **Mục tiêu Skew đề xuất cho (Server Stream, Media File): 50 ms p99 lúc phát ổn định** (tham khảo, không phải SLO).

## Phương án

Chrome cho hai cách tăng độ trễ phát từ bên ngoài. Cả hai chỉ đặt được mức **tối thiểu**: libwebrtc lấy `max` của mức do
extension đặt, mức do `jitterBufferTarget` đặt và mức do A/V sync đặt [S1], rồi lấy tiếp `max` với độ trễ tự nhiên của
jitter buffer [S2]. Vì vậy không thể bắt Viewer chậm nhanh lên; chỉ có thể làm Viewer nhanh chậm lại cho bằng Viewer
chậm nhất.

| Phương án | Ưu | Nhược |
|---|---|---|
| **A. Không điều khiển** (`none`) | Trễ thấp nhất cho từng người | Skew bằng đúng chênh lệch mạng và jitter buffer |
| **B. Một `jitterBufferTarget` chung** (`common`) | Một dòng code; khớp nhất khi mọi mạng giống nhau (LAN: 2,4–3,3 ms p99) | Không khử chênh lệch đường truyền: `het` còn 157–163 ms p99 |
| **C. Vòng kín, trình duyệt đặt `jitterBufferTarget`** (`jbt`) | Khớp cả hình lẫn tiếng; không cần media server tham gia | Tối đa 4000 ms [S3]; cần JS chạy ở mỗi Viewer |
| **D. Vòng kín, server ghi `playout-delay`** (`pd`) | Trình duyệt không phải áp gì | Chỉ có tác dụng với video; bước 10 ms [S4]; vẫn cần trình duyệt gửi số đo; phải ghi vào gói riêng cho từng Viewer |

Với phương án D, tiếng chỉ chạy theo hình nhờ A/V sync của Chrome. Bộ này bỏ qua độ lệch trung bình dưới 30 ms và mỗi
lần chỉ dời tối đa 80 ms, khoảng mỗi giây một lần [S5]. Đo được: tiếng còn sớm hơn hình ~110 ms khi bắt đầu đo.

### Luật điều khiển (chung cho C và D)

Mỗi 500 ms, mỗi Viewer báo số đo và nhận mức mới. Có hai tầng:

1. **Mục tiêu của Room** (`RoomTarget`): mỗi Viewer báo *mức sàn*, là độ trễ đầu-cuối thấp nhất mà họ còn theo kịp. Mục
   tiêu là sàn cao nhất cộng `RoomTargetMarginMs`. Tăng ngay, giảm chậm. Sàn vượt `RoomTargetMaxMs` thì bỏ qua: người đó
   là Lagging Viewer.
2. **Vòng của từng Viewer** (`PlayoutLoop`): bộ tích phân có giới hạn bước, tăng hoặc giảm mức yêu cầu tới khi độ trễ đo
   được bằng mục tiêu. Hình và tiếng có vòng riêng.

Độ trễ đầu-cuối của hình là `expectedDisplayTime − PTS`, với PTS theo giờ server lấy từ `abs-capture-time` (sai số ≤ 0,5
ms, `#70`). Của tiếng là `timestamp − estimatedPlayoutTimestamp` trong `getStats()`.

Mức sàn là giá trị lớn nhất trong ba số:

- p99 của lúc gói cuối của frame tới nơi trong 10 s gần nhất, cộng thời gian hiển thị;
- độ trễ hình nếu jitter buffer ở mức tối thiểu tự nhiên (`jitterBufferMinimumDelay`);
- như trên nhưng cho tiếng.

### Hai lỗi thiết kế tìm ra khi đo

- **Mức sàn chỉ tính hình thì tiếng của Viewer chậm nhất trễ hơn cả Room.** Trên Slow-4G, NetEq cần đệm nhiều hơn hình.
  Ở lượt thử, Skew tiếng là 70 ms; tính cả tiếng vào sàn thì còn 28 ms, đổi lại độ trễ của Room tăng từ ~325 lên ~495
  ms (mỗi bên một lượt).
- **Chặn mức yêu cầu theo đệm hiện có làm chậm phục hồi.** Khi mạng xấu đi đột ngột, đệm cạn trong lúc Chrome chưa dời
  lịch hiển thị. Giới hạn "không quá đệm hiện có + 120 ms" vì thế hạ mức yêu cầu đúng lúc cần tăng: Skew lên 263–308 ms,
  mất 7,5–8,5 s mới xuống dưới 100 ms. Bỏ giới hạn ở chiều tăng thì đỉnh còn 93–130 ms. Có test canh
  (`TestPlayoutLoopKeepsRisingWhenBufferDrains`).

## Số đo

### Môi trường và cách tái hiện

- Linux x86_64, i5-11400H (12 luồng), Go 1.27.0, FFmpeg 8.1.4, Node 22.23.4, Chrome 159.0.8154.58 **headless**. Nguồn thử
  như `#70`: H.264 720p30 1,5 Mbit/s + Opus stereo 128 kbit/s.
- 3 lượt × 20 s mỗi cấu hình (`step` 60 s, `layer` 40 s), bắt đầu đo khoảng 14 s sau khi mở tab đầu tiên. Mỗi lượt một
  server mới.
- Mạng giả lập theo từng Viewer bằng `netem.go` như `#70`. Báo cáo điều khiển đi qua HTTP được cộng tay độ trễ hai chiều
  của profile.
- Skew: cửa sổ 500 ms, cặp xấu nhất trong 10 cặp, như `#70`.

```bash
docs/research/scripts/server-stream-sync-lab.sh /tmp/sync-lab
```

**Phép đo có tin được không**: ở 60 lượt không bóp băng thông, chênh lệch fan-out ở server ≤ 0,08 ms p99, giải mã trung
bình ≤ 1,8 ms, dải số frame vẽ trong hình khớp `rtpTimestamp` ≥ 99,8%. Hai lượt chạy song song cho kết quả như chạy
riêng; bốn lượt làm mất khoảng nửa số frame nên đã bỏ toàn bộ. Nền `het` không điều khiển (257–277 ms) gần với `#70` đo có
cửa sổ (271–294 ms); nền `lan` thấp hơn (19–22 so với 29–38 ms), nên chỉ so các cơ chế trong cùng bảng này.

### Bảng 1 — Bốn cơ chế trên ba loại mạng (ms, ba lượt)

| Mạng | Cơ chế | Skew hình p50 | Skew hình p99 | Skew tiếng p99 | E2E p50 (thấp nhất–cao nhất giữa các Viewer) | Tiếng − hình, Viewer xấu nhất |
|---|---|---:|---:|---:|---:|---:|
| `lan` × 5 | A `none` | 6 / 11 / 10 | 19 / 22 / 21 | 12 / 11 / 12 | 66–83 / 61–77 / 67–67 | −5 / −6 / −6 |
| | B `common` | 2 / 1 / 1 | **3 / 2 / 2** | 17 / 13 / 11 | 309–310 / 304–305 / 306–306 | 18 / 19 / 19 |
| | C `jbt` | 4 / 6 / 6 | **6 / 10 / 10** | 13 / 13 / 12 | 132–133 / 131–132 / 130–146 | 6 / 9 / 3 |
| | D `pd` | 3 / 11 / 2 | **5 / 12 / 3** | 11 / 23 / 9 | 115–116 / 147–148 / 130–131 | −38 / −68 / −62 |
| `het`: `lan, lan, wan, wan-asym, slow4g` | A `none` | 226 / 229 / 242 | 266 / 257 / 277 | 308 / 311 / 313 | 75–308 / 77–293 / 75–309 | 67 / 74 / 72 |
| | B `common` | 152 / 158 / 160 | 157 / 163 / 163 | 109 / 119 / 120 | 315–465 / 306–472 / 285–450 | −30 / 36 / 35 |
| | C `jbt` | 6 / 7 / 7 | **11 / 14 / 12** | **13 / 21 / 18** | 471–472 / 484–485 / 458–459 | 2 / 5 / 3 |
| | D `pd` | 6 / 7 / 7 | **13 / 17 / 13** | 99 / 95 / 77 | 470–471 / 500–501 / 475–476 | −113 / −113 / −109 |
| `loss`: `lan, loss1, loss2, loss5, wan` | A `none` | 32 / 55 / 30 | 47 / 61 / 32 | 37 / 50 / 37 | 71–104 / 69–120 / 81–114 | 34 / 27 / 19 |
| | B `common` | 30 / 30 / 30 | 32 / 32 / 33 | 27 / 31 / 33 | 310–343 / 307–341 / 313–346 | 14 / 29 / 38 |
| | C `jbt` | 6 / 6 / 6 | **14 / 11 / 9** | **19 / 24 / 12** | 249–250 / 228–228 / 233–250 | 3 / 5 / 3 |
| | D `pd` | 7 / 10 / 9 | **30 / 19 / 18** | 46 / 48 / 47 | 231–232 / 221–237 / 223–224 | −89 / −74 / −67 |

- Vòng kín hội tụ sau 4,6–6,6 s ở `lan` và 8,7–9,6 s ở `het` (mọi Viewer lệch mục tiêu dưới 20 ms).
- Để khớp tiếng, NetEq co giãn 0,1–0,4% số mẫu ở `lan`/`het` với C, 0,8–1,0% ở `het` với D. Không nghe thử bằng tai.
- C không đứng hình ở cả ba mạng. D có một lần đứng 0,3 s ở `loss`.
- Phần còn lại ~10 ms nhỏ hơn một nhịp quét màn hình 60 Hz (16,7 ms), nên vòng điều khiển khó xuống thấp hơn. Trên LAN,
  cách B còn khớp hơn C vì C liên tục dò quanh vùng chết.

### Bảng 2 — Độ trễ trả thêm và khoảng dư (`het`, `jbt`)

| `RoomTargetMarginMs` | Skew hình p99 | Skew tiếng p99 | E2E p50 của Viewer Slow-4G |
|---:|---:|---:|---:|
| 0 | 11 / 12 / 10 | 13 / 12 / 16 | 436 / 441 / 445 |
| 20 | 17 / 15 / 11 | 16 / 28 / 28 | 463 / 451 / 456 |
| **40** | 11 / 14 / 12 | 13 / 21 / 18 | 472 / 485 / 458 |
| 80 | 19 / 11 / 14 | 17 / 15 / 24 | 514 / 513 / 515 |
| 160 | 10 / 10 / 23 | 27 / 20 / 30 | 597 / 595 / 632 |

Khoảng dư **không** làm Skew nhỏ đi một cách đo được; mức sàn p99 đã đủ. Giữ 40 ms là phần dự phòng cho mạng thật xấu hơn
mạng giả lập, không phải kết quả tối ưu. Phần lớn độ trễ đến từ mức sàn của Viewer chậm nhất.

### Bảng 3 — Thay đổi giữa chừng

| Sự kiện | Cơ chế | Skew cao nhất (ms) | Hết vượt 100 ms sau (s) | Hết vượt 40 ms sau (s) |
|---|---|---:|---:|---:|
| Một Viewer `lan` → `slow4g` | C `jbt` | 93 / 114 / 130 | 0 / 6,0 / 6,5 | 6,5 / 7,0 / 7,5 |
| | D `pd` | 118 / 139 / 123 | 6,5 / 6,5 / 6,5 | 7,5 / 8,0 / 8,0 |
| Viewer đó `slow4g` → `lan` | C `jbt` | 91 / 95 / 78 | 0 / 0 / 0 | 6,5 / 5,0 / 6,0 |
| | D `pd` | 78 / 78 / 118 | 0 / 0 / 5,0 | 6,0 / 6,5 / 5,0 |
| Đổi Variant 720p → 360p | C `jbt` | 9 / 11 / 9 | 0 / 0 / 0 | 0 / 0 / 0 |
| | D `pd` | 11 / 13 / 26 | 0 / 0 / 0 | 0 / 0 / 0 |
| Đổi Variant 360p → 720p | C `jbt` | 10 / 12 / 11 | 0 / 0 / 0 | 0 / 0 / 0 |
| | D `pd` | 12 / 16 / 14 | 0 / 0 / 0 | 0 / 0 / 0 |

Đổi Variant dùng `ReplaceTrack` ngay trước keyframe, hai Variant có keyframe cùng chỗ, và viết lại sequence number cho
liên tục. Thiếu bước viết lại thì Chrome sẽ coi khoảng nhảy là mất gói (suy luận từ RFC 3550, không đo).

### Viewer không đủ băng thông (`throttled-tight`, 900 kbit/s cho luồng ~1,6 Mbit/s)

Viewer này chỉ hiện 0–1 frame trong 20 s và gửi yêu cầu lại 140–141 nghìn gói, đúng bão NACK của `#70`. Bốn Viewer còn lại
giữ Skew 8,8 / 16,7 / 12,5 ms p99 và Room không chờ. Viewer không hiện frame nào thì không có số đo, nên phải phát hiện
bằng khoảng lặng của `requestVideoFrameCallback`, không bằng Skew.

## Tuỳ chọn đưa vào app

Mặc định in đậm.

| Tuỳ chọn | Mức | Ai đặt | Trade-off | Khi máy/mạng không kham nổi |
|---|---|---|---|---|
| Cơ chế | **`jitterBufferTarget` vòng kín** / `playout-delay` vòng kín / một mức chung / tắt | Theo Sync Policy: Free thì tắt, còn lại bật | Xem Bảng 1 | Trình duyệt không có `jitterBufferTarget`: dùng `playout-delay`, tiếng lệch ~110 ms |
| Độ trễ mục tiêu của Room | **Tự động** / cố định (ms) | Host (nâng cao) | Cố định cao thì đỡ phải đổi khi mạng dao động, nhưng Room trễ hơn | Viewer không theo kịp mức cố định là Lagging Viewer |
| Khoảng dư | **40 ms** / 0–160 ms | Instance (env) | Mỗi ms dư là một ms trễ thêm cho cả Room | Tăng khi mạng thật dao động mạnh |
| Trần độ trễ của Room | **1000 ms** / tới 4000 ms | Instance (env) | Trần cao thì chờ được Viewer mạng rất chậm nhưng cả Room trễ theo | Vượt trần thì Sync Policy xử lý |

## Đề xuất

1. **`#73` dùng phương án C.** Coordinator giữ độ trễ mục tiêu của Room vì đó là state của Room
   ([ADR 0001](../adr/0001-coordinator-owns-room-state.md)); mỗi trình duyệt tự chạy vòng của mình trong
   `web/src/lib/sync/` và gửi mức sàn qua SignalR. Media server không cần biết gì về vòng điều khiển. Prototype chạy cả
   hai tầng ở server cho dễ đo; luật giống nhau, và chạy tại trình duyệt chỉ bớt đi một vòng RTT.
2. **Điều khiển hình và tiếng bằng hai vòng riêng**, đừng dựa vào A/V sync của Chrome.
3. **Mục tiêu Skew 50 ms p99 lúc ổn định.** Đo được tối đa 14 ms với cấu hình mặc định, 23 ms qua mọi khoảng dư. Trên máy
   thật còn cộng sai số clock sync, vì lệch đồng hồ đi thẳng vào Skew: 2,4 ms p99 trên WAN, 10,9 ms trên Slow-4G, và 14,5
   ms cố định khi mạng bất đối xứng 40/10 ms ([client-playback-sync](client-playback-sync.md)). Cộng xấu nhất khoảng 40–48
   ms, vẫn bằng nửa trần ~100 ms.
4. **Giữ `correctingTimeoutMs` = 10 s của Server Stream** (`web/src/lib/sync/zones.ts`): sau khi mạng đổi, Viewer cần
   6,5–7,5 s để về dưới 40 ms. Con số 10 s trước đây là suy ra, giờ có số đo đỡ.
5. **Không cần ADR**: cơ chế nằm gọn trong `web/src/lib/sync/` và một giá trị của Room, đổi lại được.

### Named constants

| Tên | Giá trị | Nguồn |
|---|---|---|
| `PlayoutControlInterval` | 500 ms | ~15 frame ở 30 fps, đủ lấy trung vị khử nhiễu vsync ~15 ms p99 (`#70`) |
| `PlayoutDeadZoneMs` | 5 ms | Dưới nửa nhịp quét 60 Hz (8,3 ms) |
| `PlayoutLoopGain` / `PlayoutMaxStepMs` | 0,5 / 40 ms | Tối đa 80 ms/s theo LiveKit `maxDelayChangePerSec` ([drift-and-resync](drift-and-resync.md)) |
| `PlayoutWindupMs` | 120 ms | *Lựa chọn kỹ thuật*, chỉ chặn chiều giảm |
| `RoomTargetMarginMs` | 40 ms | *Lựa chọn dự phòng*; Bảng 2 cho thấy 0–160 ms đều khớp như nhau |
| `RoomTargetMaxMs` | 1000 ms | *Lựa chọn UX*: gấp đôi mức Slow-4G cần (~485 ms) |
| `RoomTargetFallHold` / `RoomTargetFallMsPerSec` | 10 s / 20 ms/s | *Lựa chọn UX*: một nhịp mạng tốt không làm mục tiêu lên xuống |
| `JitterBufferTargetMaxMs` | 4000 ms | Trần của API [S3] |

## Câu hỏi còn mở

Mỗi câu kèm mặc định đang dùng, không chặn `#73`:

1. **Nhiều máy thật**: mọi tab ở đây chung một đồng hồ. Mặc định: dùng clock sync có sẵn của Client Playback, đo lại ở
   `#73`.
2. **Có rút ngắn được 6,5–7,5 s khi mạng xấu đi không?** Hình có thể dời nhanh hơn 80 ms/s, tiếng thì sẽ méo. Mặc định:
   giữ 80 ms/s.
3. **Tab ẩn (Away)**: không có `requestVideoFrameCallback` nên vòng của hình đứng yên, vòng của tiếng vẫn chạy được. Mặc
   định: giữ mức cuối cùng của hình. Chưa đo.
4. **Mất gói theo cụm** (Wi-Fi yếu): mới đo mất gói độc lập tới 5%.

## Giới hạn và hướng mở rộng

- Chrome headless trên một máy, một loại màn hình 60 Hz ảo; chưa đo Edge riêng.
- Độ trễ từ lúc Chrome định hiện frame tới ánh sáng màn hình, và từ Opus tới loa, không đo được bằng code (Perceived Skew).
- Mức méo tiếng chỉ suy từ tỉ lệ mẫu NetEq co giãn, chưa nghe thử.

## Story tiếp theo

- [#73](https://github.com/vantai162/Beko/issues/73) Server Stream cho Media File, đồng bộ: làm theo mục Đề xuất.
- [#72](https://github.com/vantai162/Beko/issues/72) Media server: thêm viết lại sequence number khi đổi Variant, keyframe
  cùng chỗ giữa các Variant, và giới hạn NACK (đã yêu cầu từ `#70`).

## Nguồn

libwebrtc đọc tại commit [`bec03ed3`](https://webrtc.googlesource.com/src/+/bec03ed3519f28e587be0ba6119a2c153185cf72); bản
trong Chrome 159 có thể khác, nên kết luận dựa vào số đo.

- [S1] libwebrtc `video/video_receive_stream2.cc`, `UpdatePlayoutDelays`.
  <https://webrtc.googlesource.com/src/+/bec03ed3519f28e587be0ba6119a2c153185cf72/video/video_receive_stream2.cc#1229>
- [S2] libwebrtc `modules/video_coding/timing/timing.cc`, `TargetDelay` và `RenderTime`.
  <https://webrtc.googlesource.com/src/+/bec03ed3519f28e587be0ba6119a2c153185cf72/modules/video_coding/timing/timing.cc#66>
- [S3] MDN, `RTCRtpReceiver.jitterBufferTarget` ("no greater than 4000 milliseconds").
  <https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpReceiver/jitterBufferTarget>
- [S4] libwebrtc, RTP header extension `playout-delay` (bước 10 ms, 12 bit).
  <https://webrtc.googlesource.com/src/+/bec03ed3519f28e587be0ba6119a2c153185cf72/docs/native-code/rtp-hdrext/playout-delay/README.md>
- [S5] libwebrtc `video/stream_synchronization.cc` (`kMaxChangeMs = 80`, `kMinDeltaMs = 30`) và
  `video/rtp_streams_synchronizer2.cc` (`kSyncInterval` = 1000 ms).
  <https://webrtc.googlesource.com/src/+/bec03ed3519f28e587be0ba6119a2c153185cf72/video/stream_synchronization.cc#22>
