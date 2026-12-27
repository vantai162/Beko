# Báo cáo nghiên cứu Beko — Synchronized Playout cho Watch Party độ trễ thấp

> **Trạng thái tài liệu**: Tài liệu tổng hợp cho epic [#24](https://github.com/vantai162/Beko/issues/24).
> **Acceptance criteria**: hoàn thiện trọn vẹn khi tất cả các epic cơ chế có đủ số đo; phần nào chưa triển khai hoặc chưa đo trong repo được đánh dấu rõ ràng là **`chưa đo`** ([`AGENTS.md`](../AGENTS.md): *"Không con số ảo"*).
> Thuật ngữ tuân theo [`CONTEXT.md`](../CONTEXT.md).

---

## 1. Tóm tắt điều hành (Executive Summary)

Beko giải bài toán **Watch Party tự host** cho nhóm `4–5` người đang trò chuyện thoại qua ứng dụng ngoài (Discord, Google Meet, Microsoft Teams). Khác với livestream thông thường vốn chỉ tối ưu độ trễ trung bình hoặc tính nhất quán theo từng người, Watch Party có một ràng buộc đặc thù: **chống spoil qua phản ứng thoại** — mọi `Viewer` cần thấy cùng một khung hình tại cùng thời điểm (`Synchronized Playout`), để tiếng hét hoặc lời bình luận của `Viewer` A qua kênh thoại không đến tai `Viewer` B trước khi B tự nhìn thấy khoảnh khắc đó ([`overview.md`](product/overview.md), [`skew-budget.md`](research/skew-budget.md)).

Từ phân tích phản xạ âm thanh/thị giác của con người và độ trễ thoại WebRTC, dự án rút ra **mục tiêu thiết kế tham khảo `Skew ≤ ~100 ms` ở p99 trên cặp `Viewer` xấu nhất** tính tại thời điểm trình duyệt render frame (`requestVideoFrameCallback`), kèm cận dưới hữu ích `~40 ms` ([`skew-budget.md`](research/skew-budget.md) §6, [`skew-targets.md`](product/skew-targets.md)). Đây là mốc định hướng kỹ thuật (**không phải SLO**), và tách riêng khỏi `Perceived Skew` (độ trễ màn hình, loa, tai nghe Bluetooth).

### Bức tranh tiến độ số đo theo từng cơ chế

| Hạng mục / Epic | Trạng thái số đo | Kết luận chính |
|---|---|---|
| Phép đo `Skew` bằng code ([#19](https://github.com/vantai162/Beko/issues/19), [#20](https://github.com/vantai162/Beko/issues/20)) | **Đã đo** | Ghép `rVFC` sai số trung bình `≤ ±1 ms`; lấy mẫu `10 Hz` nội suy sai số trung bình `≤ ±3,72 ms`; từng frame nhiễu `15,8–67,2 ms` p99 nên bắt buộc báo theo cửa sổ `500 ms` ([`skew-measurement.md`](research/skew-measurement.md)). |
| `Media File × Client Playback`: Clock, `Drift Correction`, `Joining`, `Wait for All`, `Degrade then Skip` ([#3](https://github.com/vantai162/Beko/issues/3), [#4](https://github.com/vantai162/Beko/issues/4), [#18](https://github.com/vantai162/Beko/issues/18), [#22](https://github.com/vantai162/Beko/issues/22)) | **Đã đo (trên 1 máy + mạng giả lập)** | Lab hỗn hợp 5 cửa sổ Chrome đạt p50 `25,1 ms`, p99 `80 (87) ms` (qua coordinator `37,6–62,3 ms` p99), trong khi nhóm đối chứng **`Free`** đạt p99 **`642 (650) ms`** ([`client-playback-sync.md`](research/client-playback-sync.md)). Lab tự động 5 Chrome headless: `Wait for All` / `Degrade then Skip` đạt `46–67 ms` p99 khi mạng đủ ([`lab.md`](lab.md)), còn `Free` thất bại toàn phần khi hồi phục seek/resume (`0/80` lượt về `In sync`, [`recovery-baseline.md`](research/recovery-baseline.md)) và vọt tới `3 783 ms` khi bóp mạng ([`lab.md`](lab.md)). |
| `Media Analysis` ([#50](https://github.com/vantai162/Beko/issues/50)/[#55](https://github.com/vantai162/Beko/issues/55)), `Playback Method` ([#105](https://github.com/vantai162/Beko/issues/105)), `Remux` & `Transcode` tiếng ([#47](https://github.com/vantai162/Beko/issues/47) b1–3, [#52](https://github.com/vantai162/Beko/issues/52)/[#128](https://github.com/vantai162/Beko/issues/128), [#54](https://github.com/vantai162/Beko/issues/54)) | **Đã đo** | Dò fps thật đúng `14/14` file trong `0,17–1,18 s`; `Remux` fMP4 + `PTS Gate` giữ lệch `0` frame qua seek MKV 55 GB (`701–835 ms` gồm lead `500 ms`); 4 luồng 720p `libx264` bão hoà (`1,17×`), NVENC giữ `1,58×`, CPU tone-map 4K chỉ đạt `0,53–0,57×` realtime ([`transcode-variants.md`](research/transcode-variants.md)). |
| Hạ chất lượng có giúp `Skew` không? ([`quality.md`](product/quality.md) mục 32) | **Có (trong lab nghẽn băng thông)** | Trên `playout-lab.sh`, hạ từ `Direct Play ~900 kbps` xuống `Transcode ~470 kbps` ở băng thông `650 kbps` đưa `Viewer` lag từ `p99 24,8–208 ms` (`9` lần đứng `390–900 ms`, `17–21` lần đổi vùng) về `p99 26,6–50,3 ms` và **`0` đợt `Lagging`** ([`sync-zones.md`](research/sync-zones.md)). Ở app đầy đủ, bước `Video Transcode` (`#47` b4, `#11`) chưa nối nên `scripts/lab.sh` chưa tự kích `variantChanged`; [`scripts/skew-report.mjs`](../scripts/skew-report.mjs) đã sẵn hàm phân tích tự động khi có sự kiện. |
| Tab ẩn & chế độ `Away` ([#14](https://github.com/vantai162/Beko/issues/14)) | **Đã đo (Chrome 158 & Edge 159 Win11)** | Che kín cửa sổ kích hoạt `hidden` trong `30,9–38,2 ms`; PiP được miễn; `muted=true` từ đầu hoặc file không tiếng làm `<video>` tự `pause()` tụt `4,22–4,26 s`; main thread bị throttle `1 Hz` hoặc `60 s`, trong khi Dedicated Web Worker giữ `100,0 ms` ổn định ([`hidden-tab-away.md`](research/hidden-tab-away.md)). |
| `Media File × Server Stream` ([#70](https://github.com/vantai162/Beko/issues/70), [#5](https://github.com/vantai162/Beko/issues/5), [#72](https://github.com/vantai162/Beko/issues/72)) | **Đã đo trên prototype: nền không điều khiển (`#70`) và vòng kín (`#5`)** | Prototype Pion không điều khiển: LAN `28,8–37,5 ms` p99, mạng hỗn hợp `het` `271,4–293,5 ms` p99 (do mạng & Chrome tự phình jitter buffer), nghẽn gây bão `70k–105k` NACK (`6,5–11,0 s`), `abs-capture-time` sai số `≤ 0,50 ms` ([`pion-fanout-skew.md`](research/pion-fanout-skew.md)). Vòng điều khiển kín `jitterBufferTarget` kéo `het` xuống **`11–14 ms`** p99, đổi lại cả phòng trễ `~459–485 ms`; mục tiêu đề xuất **`50 ms` p99** ([`server-stream-sync.md`](research/server-stream-sync.md)). |
| Video `Transcode` app (`#47` b4), đa máy qua mạng thật (`#68`), `External URL` (`#80`/`#81`), `Virtual Browser` (`#83`), `Host Screen` (`#89`/`#90`), `M1–M5` phần cứng | **`chưa đo`** | Đã có ma trận điều kiện và giới hạn trong [`scenarios.md`](scenarios.md) cùng quy trình đo phần cứng `M1–M5` ở mục 6. |

---

## 2. Bài toán & Kiến trúc hệ thống

### 2.1 Mô hình toán học chống spoil (`Skew` vs `Perceived Skew`)

Theo [`skew-budget.md`](research/skew-budget.md) §5, gọi `t_X` là thời điểm `Viewer` `X` render một khung hình (theo đồng hồ chung), `p_X` là độ trễ phần cứng từ lúc render tới khi giác quan nhận kích thích sớm nhất (màn hình hoặc loa/tai nghe), `R` là thời gian phản ứng từ lúc `A` nhận biết tới khi mic thu được tiếng thốt ra, và `V(A→B)` là độ trễ thoại một chiều từ `A` tới `B`. Điều kiện để `B` không nghe phản ứng trước khi tự thấy cảnh đó là:

$$
\text{Skew}_{\text{perc}}(A \rightarrow B) = (t_B - t_A) + (p_B - p_A) \le R_{\min} + V_{\min} - \tau
$$

Các cận thực nghiệm thu thập từ tài liệu y sinh và WebRTC ([`skew-budget.md`](research/skew-budget.md) §1–2, §6):

- **Phản xạ nhanh nhất / phản ứng tự chủ (`R_min`)**: `120 ms` với phản ứng phát âm tự chủ nhanh nhất trong phòng thí nghiệm (`185–195 ms` trung bình); `~43 ms` nếu tính tới khởi phát điện cơ chớp mắt startle (`EMG OOc`, chưa thành âm thanh); **`0 ms`** trong ca rò âm qua loa ngoài (mic của `A` thu thẳng tiếng stinger từ phim).
- **Độ trễ thoại WebRTC (`V_min`)**: `115 ms` trên WebRTC LAN (đo thực nghiệm với Chrome 39); hoặc `50 ms` chỉ tính terminal ở mức quy hoạch lý tưởng theo `ITU-T G.114 Appendix II`. Lưu ý ngưỡng `< 150 ms` của `G.114` chỉ là chất lượng hội thoại hai chiều, không phải ngưỡng chống spoil.
- **Mục tiêu tham khảo cho render `Skew` (`S = t_B - t_A`)**: **`~100 ms` p99** (còn biên `≥ 58 ms` so với mọi kịch bản không rò âm khi đã bù `p_B − p_A`). Dưới **`~40 ms`** không còn mang lại thêm lợi ích chống spoil qua phản ứng giọng nói vì riêng phản xạ sinh học đã cỡ `43 ms`.
- **Ảnh hưởng của `p_B − p_A`**: nếu `A` dùng tai nghe có dây còn `B` dùng Bluetooth SBC không được bù (`150–250 ms` với SBC, `50–100 ms` với aptX Low Latency), riêng chênh lệch phần cứng này đã vượt toàn bộ ngân sách `100 ms` dù render `Skew = 0`.

### 2.2 Kiến trúc phân tách ba service (ADR 0001–0003)

Beko tự viết toàn bộ luồng điều phối và media server để kiểm soát trực tiếp playhead, mốc thời gian RTCP và trạng thái `Viewer` trên từng `Delivery Mode`:

1. **Web Client (`React + Vite + TypeScript`, `web/`)**: chỉ hỗ trợ Chrome/Edge desktop ([`overview.md`](product/overview.md)); giao tiếp duy nhất với Coordinator qua `SignalR` (`/hubs/room`), nạp segment/file và gửi telemetry `rVFC` 10 Hz + `VariantChanged` + `ViewerState`.
2. **Coordinator (`ASP.NET Core .NET 10`, `server/`)**: giữ toàn bộ trạng thái nóng của `Room`, `Anchor` playhead (`positionAtMs`), `Sync Policy`, `Quality Ceiling`, và tính `Skew` trong RAM ([ADR 0001](adr/0001-coordinator-owns-room-state.md)); lưu checkpoint bền qua restart vào một file `SQLite` ([ADR 0002](adr/0002-sqlite-for-coordinator-state.md)). Logic thuần nằm trong `Domain/` không I/O, nhận `now()` để test cố định thời gian.
3. **Media Server (`Go + Pion`, `media/`)**: hoàn toàn phi trạng thái (stateless — khôi phục qua `PUT` từ Coordinator theo [ADR 0001](adr/0001-coordinator-owns-room-state.md)): phân tích file (`Media Analysis`), tạo và chia sẻ đoạn fMP4 theo `playhead` qua Coordinator (`EncodeRun`, [ADR 0003](adr/0003-client-playback-segments-through-coordinator.md)), và chuẩn bị nền `rtc` / `playout` cho `Server Stream`.

### 2.3 `Source`, `Delivery Mode`, `Playback Method` và `Sync Policy`

- **4 `Source` theo thứ tự ưu tiên** ([`overview.md`](product/overview.md), [`scenarios.md`](scenarios.md)): `Media File` → `External URL` → `Virtual Browser` → `Host Screen`. Chỉ `Media File` cho phép chọn giữa `Client Playback` (mặc định giữ gốc) và `Server Stream`; `External URL` cố định `Client Playback`, còn hai `Source` live cố định `Server Stream` và mở thêm cài đặt **`Playout Priority`** (`Synchronized` ưu tiên `Skew` vs `Interactive` ưu tiên độ trễ thao tác — chỉ báo cáo `Skew`, khoá `Wait for All`).
- **3 `Playback Method` của `Client Playback`** ([`playback-method.md`](research/playback-method.md)): `Direct Play` (HTTP Range nguyên file) → `Remux` (đổi vỏ MKV sang fMP4 qua MSE, giữ nguyên bitstream) → `Transcode` (ưu tiên `FLAC` nhiều kênh nếu chỉ cần chuyển mã âm thanh, giữ hình gốc; chuyển mã hình chỉ khi trình duyệt không giải mã được hoặc người dùng/hệ thống hạ mức).
- **3 `Sync Policy`** ([`sync-policy.md`](product/sync-policy.md)): `Wait for All` (đợi `Lagging Viewer` tới giới hạn, tái phạm thì tách sang `Degrade then Skip`), `Degrade then Skip` (phòng không chờ; hạ `Variant` khi lag mãn tính rồi nhảy khi cạn mức), và **`Free`** (tắt `Drift Correction`, tắt chờ, tắt hạ — dùng làm **nhóm đối chứng thực nghiệm**).

---

## 3. Phương pháp đo & Công cụ tái hiện

### 3.1 Đo `Skew` bằng code trong app (`web/src/lib/skew/`)

Theo [`skew-measurement.md`](research/skew-measurement.md), API trình duyệt được chọn là `HTMLVideoElement.requestVideoFrameCallback()` (`rVFC`), đọc `expectedDisplayTime` (quy đổi sang UTC epoch ms của server qua clock offset). "Cùng một frame" nhận diện bằng `mediaTime` (PTS) trên `Client Playback` và `rtpTimestamp` (kết hợp RTCP Sender Report / `abs-capture-time`) trên `Server Stream`.

Kiểm chứng phép đo trên Chrome 156, màn hình 144 Hz (vsync `6,9 ms`) khi đặt trễ cố ý `0..12` frame ở `24 / 30 / 60 fps` cho thấy:

| Phương pháp đo | Sai số trung bình (`24 / 30 / 60 fps`) | p99 sai số từng frame | Chi phí dữ liệu | Ghi chú |
|---|---|---|---|---|
| **Phương án A** (khớp từng frame `rVFC`) | `−0,21` đến `+0,99 ms` (`≤ ±1 ms`) | `15,8–67,2 ms` | `24–60` mẫu/s/Viewer | Dùng trong lab phân tích nội dung frame |
| **Phương án B** (mẫu `10 Hz` + nội suy tuyến tính `MAX_INTERPOLATION_GAP_MS = 250 ms`) | `−0,20` đến `+3,72 ms` (`≤ ±3,7 ms`) | `3,85–67,2 ms` | Cố định `10` mẫu/s/Viewer | Dùng cho telemetry trực tiếp của app (`#20`) |

Vì nhiễu từng frame đạt tới `67,2 ms`, mọi số đo `Skew` trong Beko được gộp theo **cửa sổ trượt `500 ms` (`SkewWindowMs = 500`, tối thiểu `3` mẫu mỗi cặp)** và lấy **cặp `Viewer` có `|trung bình cửa sổ|` lớn nhất**. Sai số của hai đồng hồ JS (`performance.timeOrigin + now − Date.now()`) đo được là `0,1–0,9 ms` p50 (`1,1 ms` max), nên `#8` thống nhất chuẩn hoá qua `performance` thay vì trộn với `Date.now()`.

### 3.2 Hệ thống lab tự động và nhóm đối chứng `Free`

Beko sử dụng hai tầng lab tự động trong repo:

1. **Lab nghiên cứu đơn lẻ có kiểm soát mạng và nội dung frame** (`docs/research/scripts/`):
   - [`playout-lab.sh`](research/scripts/playout-lab.sh): 5 cửa sổ Chrome thật (`X11` trên màn 144 Hz), nhận diện khung hình bằng **số thứ tự frame in trên hình** (nhờ đó phát hiện được lỗi `empty_moov` lệch frame mà `mediaTime` bỏ qua), giả lập mạng qua [`netem-proxy.mjs`](research/scripts/netem-proxy.mjs) (`loopback`, `lan`, `wan`, `wan-asym 40/10 ms`, `slow4g`).
   - [`pion-fanout-lab.sh`](research/scripts/pion-fanout-lab.sh): 5 tab Chrome nhận WebRTC từ Go/Pion với dải nhị phân 12-bit đối chứng frame (`100,0%` khớp trên tab không nghẽn) và `netemPacketConn` user-space.
   - [`hidden-tab-lab.sh`](research/scripts/hidden-tab-lab.sh): Chrome `158` & Edge `159` trên Windows 11 với cửa sổ Win32 thật ([`win-window.ps1`](research/scripts/win-window.ps1)) để kích hoạt native window occlusion.
   - [`segment-playback-lab.sh`](research/scripts/segment-playback-lab.sh), [`fps-detection.mjs`](research/scripts/fps-detection.mjs), [`transcode-variants.sh`](research/scripts/transcode-variants.sh), [`variant-switch-lab.sh`](research/scripts/variant-switch-lab.sh).
2. **Lab tích hợp app đầy đủ 5 `Viewer`** ([`lab.md`](lab.md), [`scripts/lab.sh`](../scripts/lab.sh)):
   - Tự dựng Go media server + .NET 10 coordinator + Vite + 5 tiến trình Chrome vào cùng `Room` qua giao diện thật (CDP), chạy `7` kịch bản (`steady`, `seek`, `pauseResume`, `lateJoin`, `reconnect`, `throttle`, `slowViewer`) × cả `3` `Sync Policy` (`waitForAll`, `degradeThenSkip`, **`free` đối chứng**).
   - Loại tự động mọi lượt có `> 2 s` CPU rảnh `< 10%` (`rejectedRuns`), đo thêm **thời gian hồi phục** ([`recovery-baseline.md`](research/recovery-baseline.md)) và phát hiện regression qua `scripts/lab.sh compare` đối chiếu [`scripts/lab/recovery-baseline.json`](../scripts/lab/recovery-baseline.json).

---

## 4. Cách làm & Kết quả thực nghiệm từng cơ chế (so với đối chứng `Free`)

### 4.1 Đồng bộ đồng hồ (`Clock Sync`, `#8`) và Lệnh hẹn giờ có Preroll

- **Thiết kế**: Giao thức NTP 4-timestamp qua SignalR trả số thực ms (`ClockPong`); trình duyệt giữ **`CLOCK_FILTER_SIZE = 16`** mẫu có RTT nhỏ nhất (`250 ms`/lần lúc `Joining`, sau đó `10 s`/lần để bù lệch tần số hệ thống ~15 ppm ≈ `2,4 ms` trong `160 s`). Lệnh điều khiển dùng `lead = clamp(2 × maxRTT, 500, 3000) ms` và preroll (`INITIAL_SEEK_LEAD_MS = 200 ms`, `JOIN_SEEK_LEAD_MS = 100 ms`) trước `play()`/`resume()` để triệt tiêu độ trễ khởi động pipeline Chrome (`200–265 ms`).
- **Số đo** ([`client-playback-sync.md`](research/client-playback-sync.md) §1, §5, §6):

| Môi trường mạng | Sai số clock p99 (16 mẫu min-RTT) | Ghi chú |
|---|---:|---|
| Loopback (`0 ms`) | `≤ 0,91 ms` (`0,2 ms` trong chạy hub) | — |
| LAN (`2 ± 1 ms`) | `≤ 1,36 ms` (`0,3 ms` trong chạy hub) | Gần tương đương lọc trung vị (`< 0,3 ms` chênh) |
| WAN (`25 ± 10 ms`) | `≤ 2,40 ms` (`0,9 ms` trong chạy hub) | 8 mẫu đã hội tụ tốt |
| Slow 4G (`80 ± 40 ms`) | `≤ 10,86 ms` (`7,6 ms` trong chạy hub) | Min-RTT tốt gấp `~2×` so với trung vị; cần 16 mẫu |
| WAN bất đối xứng (`40/10 ms`) | **`14,6–17,34 ms`** | Giới hạn vật lý `(40 − 10)/2 = 15 ms` của NTP; không bộ lọc nào khử được |

Qua coordinator thật (`playout-lab.sh hub`, 3 lượt), lệnh chạy đúng mốc trong **`≤ 3,7 ms`**, tới Viewer chậm nhất (`slow4g`, RTT `376 ms`, lead `752 ms`) còn dư ít nhất **`430 ms`** trước mốc hiệu lực. Với `Joining`, `JOIN_SEEK_LEAD_MS = 100 ms` cho thời gian vào phòng `3,68–3,72 s` (gồm 8 mẫu clock `~2 s` + chuẩn bị `1 s`), cửa sổ đầu đạt **`29–50 ms`** (`0,5–1 s` về dưới `50 ms`), và vào lại sau `4 s` mất mạng mất **`0,19–0,26 s`** (cửa sổ đầu `33–57 ms`).

### 4.2 `Drift Correction` (`#9`) so với nhóm đối chứng `Free`

- **Thiết kế** ([`client-playback-sync.md`](research/client-playback-sync.md) §2–3): Chrome đặt time source của `<video>` theo audio clock và bỏ qua `playbackRate` khi `preservesPitch = true` trong khoảng `0,998958 < r < 1,001043` (`±0,104%` ở 48 kHz; thử thực nghiệm xác nhận `1,001` giữ tốc độ `0,99983`, còn `1,0011` đạt `1,00108`). Do đó Beko dùng bước **`DRIFT_RATE_STEP = 0,005`** (`0,5%`), tối đa **`DRIFT_MAX_RATE_DELTA = ±5%`** (`preservesPitch = true`, giữ `440 Hz` sạch qua WSOLA và không bị tắt tiếng từ `0,25×` tới `16×`), dead zone **`DRIFT_DEAD_ZONE_MS = 15 ms`** trên trung vị cửa sổ **`500 ms`**, và nhảy thẳng khi lệch `≥` **`DRIFT_SEEK_THRESHOLD_MS = 250 ms`** kèm học `SEEK_LEAD_GAIN = 0,7`.
- **So sánh thực nghiệm 5 `Viewer` hỗn hợp** (`Direct Play` loopback + `Remux delay_moov` LAN + `Transcode VP9` WAN giả drift `0,2%` + `Transcode H.264` bất đối xứng stall `600 ms` + `Direct Play` Slow 4G; mỗi cấu hình 3 lượt × 55 s, nhận diện số frame trên hình):

| Cấu hình điều khiển | p50 ổn định | **p99 ổn định** | Hồi phục stall `600 ms` | Hồi phục seek | Hồi phục resume | Số cú seek sửa lệch/lượt |
|---|---:|---:|---:|---:|---:|---:|
| **`Free` (nhóm đối chứng, tắt hoàn toàn)** | `41,8 ms` | **`642 (650) ms`** | **không về** | `0,5 s`* | `0,5 s`* | `0` |
| Chỉ seek, ngưỡng `100 ms` | `66,6 ms` | `94 (116) ms` | `2,0 s` | `0,5 s` | `0,5 s` | `18–19` |
| Rate ±5% + seek `1 000 ms` | `24,9 ms` | `395 (400) ms` | `11,5 s` hoặc không | `0,5 s` | `0,5 s` | `0` |
| Rate ±5% + seek `250 ms` | `25,7 ms` | `57 (67) ms` | `2,0 s` | `4,5 s` | `4,0 s` | `6–11` |
| Rate ±5% + seek `250 ms` + dead zone `8 ms` | `33,2 ms` | `75 (86) ms` | `2,5 s` | `3,5 s` | `4,5 s` | `5–11` |
| **Rate ±5% + seek `250 ms` + preroll (chọn)** | **`25,1 ms`** | **`80 (87) ms`** | **`2,0 s`** | **`0,5 s`** | **`1,0 s`** | **`1`** |

*\* Lưu ý ở bảng trên: sau seek và resume, `Free` chỉ có Skew cặp nhỏ (`0,5 s`) vì cả 5 `Viewer` cùng trễ khởi động `~210 ms` so với playhead của phòng; nhưng bất kỳ drift (`0,2%`) hoặc stall đơn lẻ (`600 ms`) nào của một `Viewer` cũng giữ nguyên vĩnh viễn (`p99 642 ms`). Chạy cùng cấu hình qua coordinator thật (`hub`) đạt p50 `24,7–34,6 ms`, p99 **`37,6 / 51,3 / 62,3 ms`**.*

### 4.3 `Sync Policy` (`Wait for All`, `Degrade then Skip` vs `Free`) trên app đầy đủ (`#18`, `#22`)

#### (a) Lab 7 kịch bản × 3 `Sync Policy` (`scripts/lab.sh`, Linux 16 CPU, Chrome 159 headless, 1 lượt/ô)

Bảng dưới đối chiếu toàn bộ 7 kịch bản giữa hai `Sync Policy` có đồng bộ với nhóm đối chứng **`Free`** ([`lab.md`](lab.md) — lưu ý bản chạy đầu dùng `headless`, đo thời gian hồi phục từ mốc có hiệu lực; xem giới hạn ở mục 6.3):

| Kịch bản | `Wait for All` p99 ổn định · Lag · Chờ | `Degrade then Skip` p99 ổn định · Lag | **`Free` (đối chứng)** p99 ổn định · Lag | So sánh hành vi |
|---|---:|---:|---:|---|
| `steady` | `57 ms` · `0` · `0` | `53 ms` · `0` | **`2 ms` · `5`** | Trên 1 máy đồng nhất `Free` không lệch nhau nhưng cả 5 `Viewer` đều `Lagging` so với playhead |
| `seek` | `67 ms` · `0` · `0` | `50 ms` · `0` | **`17 ms` · `5`** | `Wait for All` / `Degrade` về `In sync`; `Free` không bao giờ về `In sync` |
| `pauseResume` | `54 ms` · `0` · `0` | `58 ms` (`283` cả lúc phát) · `0` | **`11 ms` (`437` cả lúc phát) · `25`** | Tương tự: `Free` kẹt ngoài `In sync` suốt lượt |
| `lateJoin` | `58 ms` · `0` · `0` | `50 ms` · `0` | **`85 ms` · `4`** | Không có `Drift Correction`, người vào muộn giữ nguyên độ lệch mở đầu `85 ms` |
| `reconnect` | `50 ms` · `0` · `0` | `58 ms` · `0` | **`128 ms` · `5`** | **`Free` vượt trần spoil ~100 ms** sau khi vào lại (`128 ms`) |
| `throttle` (`600 kbps`) | `2 239 ms` · `13` · `1` | `(2 cửa sổ)` (`2 447` cả lúc phát) · `18` | **`3 783 ms` · `5`** | `Wait for All` đợi 1 đợt (~2 s) rồi tách người lag sang `Degrade then Skip` cứu phần còn lại; `Free` trôi tới `3,78 s` |
| `slowViewer` (CPU `1/6`) | `46 ms` · `0` · `0` | `58 ms` (`146` cả lúc phát) · `0` | **`10 ms` · `5`** | `Wait for All` và `Degrade` giữ dưới `60 ms` dù một máy yếu CPU gấp 6 lần |

Ở lab riêng kiểm chứng **`Wait for All` (#10)** trên 2 Chrome phát qua mạng bóp `500 kbps` (`scenarios.md`), phòng dừng chờ `Lagging Viewer` ~`10 s` cho tới khi người đó phát tới đúng điểm dừng rồi chạy lại (trễ mở khoá khi hết timeout `≤ 10 ms`); khi người đó lag lại sau `3,6 s`, riêng người đó bị chuyển sang `Degrade then Skip` và phòng không chờ thêm.

#### (b) Baseline hồi phục chính thức (Apple M3 Pro, 5 Chrome 159 headless, `8` lượt/ô, 96 lượt)

Đo đúng metric [`sync-policy.md`](product/sync-policy.md) §24 — tính từ **lúc lệnh phát ra** (gồm lead `500 ms` và `settleMs = 1 000 ms` sau seek/resume) tới lúc `Viewer` cuối cùng về `In sync` ([`recovery-baseline.md`](research/recovery-baseline.md)):

| Sync Policy | Hành động | Số mẫu | p50 (ms) | p95 (ms) | Trung bình (ms) | Chưa về (`> 8 s`) | Skew `< 100 ms` |
|---|---|---:|---:|---:|---:|---:|---|
| `Wait for All` | `seek` | `48` | `2 865` | `4 996` | `3 300` | `1` | p50 `213–247` / p95 `450–459 ms` |
| `Wait for All` | `resume` | `32` | `0` | `6 880` | `1 863` | `1` | p50 `117–271` / p95 `456–488 ms` |
| `Wait for All` | `late join` / `reconnect` | `24` / `24` | `3 010` / `2 990` | `3 041` / `3 031` | `3 002` / `2 986` | `0` / `0` | — |
| `Degrade then Skip` | `seek` | `48` | `2 462` | `5 354` | `3 069` | `1` | như trên (`≤ 0,5 s`) |
| `Degrade then Skip` | `resume` | `32` | `0` | `6 929` | `1 656` | `0` | như trên (`≤ 0,5 s`) |
| `Degrade then Skip` | `late join` / `reconnect` | `24` / `24` | `3 014` / `2 994` | `3 054` / `3 035` | `3 010` / `2 996` | `0` / `0` | — |
| **`Free` (đối chứng)** | `seek` | `48` | **chưa về** | **chưa về** | `(8 000)` | **`48/48`** | `≤ 0,5 s` (cùng chậm như nhau) |
| **`Free` (đối chứng)** | `resume` | `32` | **chưa về** | **chưa về** | `(8 000)` | **`32/32`** | `≤ 0,5 s` |
| **`Free` (đối chứng)** | `late join` / `reconnect` | `24` / `24` | `3 016` / `3 003` | `3 049` / `3 043` | `3 016` / `2 999` | `0` / `0` | — |

Ngưỡng regression tự động của `scripts/lab.sh compare` dựa trên bootstrap 20 000 lần từ baseline này (mức 99,9% trở lên): trung bình tối đa tăng `900 ms` (`seek`), `2 600 ms` (`resume`), `150 ms` (`lateJoin`, `reconnect`, `seekSkew`), `350 ms` (`resumeSkew`).

### 4.4 `Media Analysis`, `Playback Method`, `Remux` và `Transcode`

1. **`Media Analysis` dò fps thật (`#50`/`#55`)** ([`media-analysis-fps.md`](research/media-analysis-fps.md)): Dò phân tầng `A (metadata) → B (PTS) → C (idet/pullup chỉ 300 frame khi nghi ngờ interlace)` đạt **`14/14` file đúng** trên bộ test `#50`, mất `0,17–0,18 s` (progressive) và `1,18 s` (telecine), tách sạch 2:3 telecine (`pullup` bỏ `20–42%` → `23,976 fps`) khỏi interlace thật (`pullup` chỉ bỏ `1,7%` → giữ `29,97` / `25 fps`).
2. **Dò khả năng trình duyệt (`[R0]`, `#105`)** ([`playback-method.md`](research/playback-method.md)): Không tin `canPlayType`; dùng `mediaCapabilities.decodingInfo` làm nguồn quyết định duy nhất kèm `MediaSource.isTypeSupported`. Đo thật trên Windows 11 (Chrome 158 vs Edge 159): `AAC`, `Opus`, `FLAC` tới `8` kênh đều `supported+smooth` trên cả hai; **`AC-3`/`E-AC-3` chạy được trên Edge nhưng không trên Chrome**; **`DTS` và `TrueHD` không trình duyệt nào giải mã được** → Beko chuyển mã lossless sang **`FLAC` nhiều kênh** khi upload cho phép (hoặc `AAC` trần `640 kbit/s`), thay vì hạ stereo. `Dolby Vision` buộc `Server tone-mapping`.
3. **`Remux` fMP4 + `PTS Gate` (`#47` bước 2–3)** ([`client-playback-sync.md`](research/client-playback-sync.md) §4, [`media-delivery.md`](research/media-delivery.md) §5, §9):
   - Bẫy `empty_moov` trên FFmpeg làm rớt edit list khiến hình lệch **`−83,33 ms`** (2 frame ở 24 fps) mà `rVFC.mediaTime` không tự phát hiện → khắc phục bằng `delay_moov` + `frag_discont` + `asetnsamples=n=4096:p=0` (chống crash FLAC khi `-ss` cắt frame TrueHD/DTS) + kiểm tra khớp keyframe PTS ở media server.
   - Đo app thật 3 service (`segment-playback-lab.sh`, M3 Pro, FFmpeg 9.0.2, Chrome 159): seek qua MKV DTS 5.1, MKV DTS **55 GB**, MKV TrueHD 5.1, MKV AC-3 5.1, MKV AAC và file `start_time = 5 s` mất **`701–835 ms`** (gồm `500 ms` lead lệnh), **`0` frame drift**, trung vị Skew 2,5 s xấu nhất **`5,2–50,7 ms`**; `kill -9` media server lúc đang phát vẫn giữ phát mượt và nạp tiếp sau **`1,4 s`** với `0` frame drift. Chi phí chuyển tiếp byte C# → Go qua proxy ở tải `5 × 80 Mbit/s` (`400 Mbit/s`) chỉ thêm **`~2 ms`** mỗi đoạn `10 MB` và **`17%` một nhân CPU**.
4. **Chi phí `Transcode` & GPU trong Docker (`#52` / đính chính `#128`)** ([`transcode-variants.md`](research/transcode-variants.md)):
   - Tạo khi cần `[M3]` (đọc byte đầu FFmpeg, đã sửa `format=yuv420p` cho 10-bit): `173–380 ms` (1080p SDR) và `482–747 ms` (4K HEVC HDR10).
   - 4 luồng `720p` chạy đồng thời (`10,0 s` mỗi luồng `[M4]`): CPU `libx264 -crf 23` bão hoà sớm (`3 219 ms`, chỉ đạt **`1,17×`** thông lượng 1 luồng), `h264_nvenc -cq 23` đạt `2 427 ms` (**`1,58×`**), `h264_qsv` đạt đỉnh **`18,7×` realtime ở 2 luồng** (`MaxEncodeSlotsCpu = 2`). Cùng chất lượng không đổi, dung lượng `nvenc -cq 23` gấp `~2,0–2,2×` `libx264 -crf 23`, `qsv` gấp `~1,0–1,35×`.
   - Tone-map 4K HDR10 → SDR trên CPU `[M6]` chỉ đạt **`0,53×`** (`zscale+hable`, `3 753 ms`/2 s) và **`0,57×`** (`libplacebo`, `3 497 ms`/2 s; SSIM `0,974`) — chậm hơn realtime gần gấp đôi → mặc định dùng **Browser tone-mapping** trên màn SDR nếu trình duyệt giải mã được 10-bit HDR, giữ `Original` và `0%` tải CPU server.
   - GPU trong Docker `[M5]`: Windows host chỉ chạy được `NVENC` (`--gpus all`, `/dev/dxg`); Linux host chạy được `NVENC`, `QSV` và `VAAPI` (`/dev/dri`).
5. **Đổi `Variant` giữa chừng (`#54`)** ([`variant-switching.md`](research/variant-switching.md)): Đứng hình trên `Client Playback` đo được `24 ms` (`dual-element`), `36 ms` (`single-buffer`), `42 ms` (`in-place-swap`); trên `Server Stream` là `55 ms` (`simulcast-layer`) và `87 ms` (`renegotiation`). Lệch frame đều `≤ 24 ms` (`< 1` frame ở 24 fps) và không làm tăng `Skew` vì giữ nguyên anchor phòng.

### 4.5 Tab ẩn và chế độ `Away` (`#14`, [`hidden-tab-away.md`](research/hidden-tab-away.md))

Đo trực tiếp trên **Chrome `158` và Edge `159`** (Windows 11, cửa sổ Win32 thật, 3 lượt/kịch bản):

- **Page Visibility & Native Occlusion**: chỉ mất focus hoặc bị che một phần (`UNFOCUS_BESIDE`, `COVER_PARTIAL`) giữ `visible` (`3/3`); thu nhỏ (`MINIMIZE`), chuyển tab (`Ctrl+2`), hoặc bị app khác che kín 100% (`COVER_FULL`) kích hoạt `visibilityState = "hidden"` sau **`30,9–38,2 ms`** → phát hiện `Away` bằng `visibilityState === "hidden"` kèm `AWAY_DEBOUNCE_MS = 1 000 ms` (lựa chọn UX), miễn `Picture-in-Picture` (`PiP` giữ `24,02–29,53 fps` `3/3`).
- **`Client Playback` khi ẩn**: video có tiếng không bị pause (`playhead` chạy đúng `3,00 s` trong `3 s` ẩn), tự tắt video track sau `10 s` nếu `GOP < 5,5 s` (quay lại hết `0,1–10,1 ms` ở GOP `1 s`, `62,3–65,0 ms` ở 720p GOP `4 s`), nhưng giữ decode nếu `GOP = 8 s` (`31–38` frame). **Hai bẫy auto-pause đo được**: `<video muted>` từ đầu hoặc video không track audio bị Chromium **tự `pause()` ngay khi ẩn**, tụt playhead **`4,22–4,26 s`** trong `4 s` ẩn → giải pháp UI điều chỉnh âm lượng bằng `GainNode = 0` thay vì DOM `muted` khi có audio.
- **`Server Stream` khi ẩn**: Chromium vẫn giữ **decode `29,3–29,6 fps`** rồi vứt frame tại compositor nếu server vẫn gửi (`0 rVFC`); hạ `Variant` xuống `160×90@10 fps` giảm tải decode xuống `10,55–10,91 fps` (quay lại frame full-res `399,9–424,1 ms`), còn cắt video RTP giữ audio giảm video về gần `0` (quay lại `375,8–407,5 ms`).
- **Timer throttling & Drift Correction**: khi tab ẩn và không phát audio, `setInterval` main thread bị kẹp **`~1 000 ms`** nếu giữ `RTCDataChannel` và tụt xuống **`~59–60 s`** sau 60 s nếu chỉ có WebSocket im lặng; ngược lại **Dedicated Web Worker giữ đúng `100,0 ms` mean (`max ≤ 111,5 ms`)** suốt `> 155 s` → Ticker của `Drift Correction` chạy trong Dedicated Web Worker.

### 4.6 Prototype `Server Stream` (`#70`, [`pion-fanout-skew.md`](research/pion-fanout-skew.md))

Thực nghiệm trên **prototype không điều khiển** (`media/cmd/pion-fanout/`, Linux X11, Chrome 159, H.264 720p30 `1,5 Mbit/s` + Opus `128 kbit/s`, 3 lượt × 20 s):

| Kịch bản (`#70`) | Cửa sổ `500 ms` p99 | E2E `send→display` p50 | Nguồn lệch chi phối (`Δnet` / `ΔJB`) |
|---|---:|---:|---|
| `lan` (5 tab LAN) | **`28,8–37,5 ms`** | `50,5–69,0 ms` | **~97% từ jitter buffer thích nghi của Chrome** (`videoJbDelay` `20,1–40,7 ms` do `audioJbDelay` kéo lệch `10–21 ms` giữa các tab) |
| `het` (`lan, lan, wan, wan-asym, slow4g`) | **`271,4–293,5 ms`** | `49,6 ms` (LAN) → **`282,6 ms`** (`slow4g`) | ~68% đường truyền + assembly (`Δnet +162 ms`), ~30% Chrome `slow4g` tự phình JB (`110 ms` video / `167 ms` audio) |
| `loss` (`0–5%` mất gói) | `54,4–74,8 ms` (cặp `lan–loss5` khung lẻ `116–164 ms`) | `82–97 ms` | NACK bù sạch (`0` PLI / `0` dropped), trễ ≥ 1 RTT |
| `throttled` (`900k` / `1500k+1%` dưới bitrate luồng) | **`6,46–9,81 s`** (max khớp frame **`11,05 s`**) | **`7,46–11,93 s`** | **Bão NACK `70,8k–105,0k` gói** làm sập luồng hoàn toàn |
| `burst-8m` (`8 Mbit/s`, không pacing) | `318,1 ms` | `57,7 → 340,4 ms` | `0` mất gói nhưng cần `congestion control` |

Các kết quả thiết kế đã chứng minh được trên `#70`:
- Vòng lặp fan-out tuần tự của Pion cho 5 `Viewer` chỉ tốn **`< 0,03 ms` p99** — không phải nút thắt cổ chai.
- Tự viết RTCP Sender Report ánh xạ theo PTS + đồng hồ server (phương án C của `#28`) cắt **~50%** sai số `estimatedPlayoutTimestamp` khi encoder có jitter `25 ms` (từ `12,0–22,7 ms` xuống `7,1–11,8 ms`); header extension `abs-capture-time` hiện diện `40/40` lần và đạt sai số **`≤ 0,50 ms`**.
- **Vòng điều khiển kín từng `Viewer`** ([`#5`](https://github.com/vantai162/Beko/issues/5), [`server-stream-sync.md`](research/server-stream-sync.md), Chrome headless, 3 lượt × 20 s, `het`):

| Cơ chế | Skew hình p99 | Skew tiếng p99 | E2E p50 giữa các `Viewer` |
|---|---:|---:|---:|
| Không điều khiển | `257–277 ms` | `308–313 ms` | `75–309 ms` |
| Một `jitterBufferTarget` chung 300 ms | `157–163 ms` | `109–120 ms` | `285–472 ms` |
| **Vòng kín `jitterBufferTarget`** (chọn) | **`11–14 ms`** | **`13–21 ms`** | `458–485 ms` |
| Vòng kín `playout-delay` | `13–17 ms` | `77–99 ms` | `470–501 ms` |

  Mạng của một `Viewer` xấu đi đột ngột: Skew lên `93–130 ms`, về dưới `40 ms` sau `6,5–7,5 s`. Đổi `Variant` giữa chừng: Skew cao nhất `12 ms`, `0` NACK.
- **Phần còn `chưa đo`**: vòng điều khiển kín trên nhiều máy thật (thuộc [`#73`](https://github.com/vantai162/Beko/issues/73)) và triển khai NACK cap (`NackMaxRetransmitsPerPacket = 3`, `NackRetransmitRateCapRatio = 0,25`) thuộc **[`#72`](https://github.com/vantai162/Beko/issues/72)**.

### 4.7 Self-host & Ngân sách upload (`#76`, [`self-host-network.md`](research/self-host-network.md))

Ba đường kết nối self-host chốt ở `#76`: port forwarding (mặc định) → `coturn` / TURN (fallback qua NAT đối xứng) → Cloudflare Tunnel / Tailscale (stretch). `scripts/upload-probe.mjs` đo thông lượng HTTP thực thay cho số quảng cáo ISP; loopback trên máy dev (Windows 11, Node 22.20.0) đạt `4 520,16 Mbit/s` (chứng minh script không nghẽn nội bộ), làm công cụ chuẩn để admin tự đo từ máy ngoài qua internet và nhập vào `BEKO_SERVER_UPLOAD_MBPS` / API đo upload (`#48`).

---

## 5. Trả lời: "Hạ chất lượng có giúp Skew không?" (`quality.md` mục 32)

> **Kết luận thẳng**: **CÓ — khi nguyên nhân gây lệch là nghẽn băng thông hoặc nghẽn giải mã trên đường tới `Viewer` yếu (hoặc bão NACK trên `Server Stream`). KHÔNG có tác dụng (và không cần hạ) nếu mọi `Viewer` đều đủ băng thông và CPU/GPU để phát `Original`.**

### 5.1 Bằng chứng thực nghiệm từ lab (`sync-zones.md` và đối chứng `Free`)

Trong chuỗi thí nghiệm có kiểm soát qua coordinator thật [`playout-lab.sh`](research/scripts/playout-lab.sh) (`zones` vs `zones-degraded`, 5 cửa sổ Chrome trên X11 144 Hz, 3 lượt mỗi cấu hình, [`sync-zones.md`](research/sync-zones.md) §Số đo 1–5), `Viewer` `v4` được đặt qua mạng **`slow4g` với băng thông tải video bị giới hạn ở `650 kbps`**:

| Điều kiện của `v4` trên mạng `650 kbps` | Thời lượng từng đợt đứng hình | Số lần đứng hình / 55 s | p50 \|lệch\| (ms) | p99 \|lệch\| (ms) | Trạng thái vùng (`55 s`) |
|---|---|---:|---:|---:|---|
| **Chưa hạ** (`Direct Play ~900 kbps > 650 kbps`) | `390–900 ms` (cách `1,5–9 s`) | `9` | `6,0–14,0` | **`24,8–208,0`** | `Lagging` và `Correcting` xen nhau liên tục, **`17–21` lần đổi vùng**, kích hoạt ngưỡng hạ sau `27,3–32,3 s` |
| **Đã hạ** (`Transcode ~470 kbps < 650 kbps`) | `100–200 ms` (`< 300 ms` ngưỡng stall) | `0–3` | `8,0–9,3` | **`26,6–50,3`** | **`0` đợt `Lagging`** (`Correcting` ngắn `1,3–4,9 s` sau seek/resume rồi ổn định ngang `v0–v3`) |

Đối chiếu với **nhóm đối chứng `Free`** (không hạ chất lượng, không chỉnh lệch) khi gặp nghẽn tương đương:
- `Client Playback` trên `scripts/lab.sh` (`throttle` `600 kbps`): `Free` vọt lên p99 **`3 783 ms`** (`lab.md`).
- `Server Stream` trên `pion-fanout-lab.sh` (`throttled` `900 kbps` cho luồng `~1,6 Mbit/s`): bão **`101,9k–105,0k` gói NACK**, Skew p99 cửa sổ tới **`9,81 s`** (max khớp từng frame **`11,05 s`**, E2E `p99` tới **`12,14 s`**), hình đứng gần như toàn phần (`pion-fanout-skew.md`).

Giải thích cơ chế: khi bitrate nguồn vượt quá băng thông khả dụng (hoặc yêu cầu giải mã vượt năng lực CPU/GPU), bộ đệm liên tục cạn gây **đứng hình lặp lại (lag mãn tính)**. Vòng điều khiển `Drift Correction` chỉ sửa được độ lệch mượt bằng `±5%` rate hoặc nhảy cóc (`≥ 250 ms`), nhưng nhảy tới đâu `Viewer` lại cạn đệm tới đó — chỉ việc **hạ `Variant` xuống dưới ngưỡng nghẽn** mới chấm dứt được nguyên nhân gốc, đưa `p99` từ `208 ms` (và nguy cơ tụt vô hạn) trở lại `26,6–50,3 ms`, nằm sâu dưới trần spoil `~100 ms`.

### 5.2 Phân tích tự động từ timeline của app (`scripts/skew-report.mjs`)

Để trả lời định lượng cho từng phòng chạy thật mà không phụ thuộc kịch bản tĩnh (`quality.md` mục 32), Coordinator đã ghi cặp sự kiện `variantChanged` (`variantId`, `reason: "viewer" | "auto" | "degrade"`, `degradedFrom`) vào cùng file telemetry NDJSON với `frameTiming` / `skewWindow` và `stateChanged` (`TelemetryService.cs`, `RoomPlaybackService.cs`).

Hàm thuần `summarizeVariantImpact()` ([`web/src/lib/skew/variantImpact.ts`](../web/src/lib/skew/variantImpact.ts), tích hợp trực tiếp vào `variantImpact` trong [`scripts/skew-report.mjs`](../scripts/skew-report.mjs)) đọc thẳng timeline NDJSON đó và xuất ra 3 phần:
1. **`bySyncPolicy`**: tách mọi cửa sổ `500 ms`, tỉ lệ vượt trần `100 ms`, và số sự kiện `Lagging` theo từng `Sync Policy` trong timeline (đối chứng trực tiếp `free` vs `degradeThenSkip` vs `waitForAll`).
2. **`beforeDegrade` vs `whileDegraded` (`deltaMs`, `laggingPerMinuteDelta`)**: đo phân phối `|Skew|` cặp xấu nhất và tần suất `Lagging`/phút trước đợt hạ đầu tiên vs trong khoảng thời gian có ít nhất một `Viewer` đang tạm hạ (`reason: "degrade"` hoặc có `degradedFrom`).
3. **`verdict`**: đánh giá tự động `helped` / `not_helped` / `insufficient_data` / `no_degrade_events` với tối thiểu `MIN_WINDOWS_TO_COMPARE_DEGRADE = 4` cửa sổ (`2 s`) mỗi phía.

**Thực trạng hiện tại trên app đầy đủ**: vì `Video Transcode` (bước 4 của `#47`) và vòng hạ nhiều bậc trong player (`#11`) chưa nối vào `Degrade then Skip` ở `scripts/lab.sh`, các lượt `throttle` của app hiện tại mới chạy với `levels = 1` (chỉ thực hiện `Skip` nên `variantImpact` ghi `no_degrade_events`). Ngay khi `#47` bước 4 và `#11` hoàn thiện, chạy lại `scripts/lab.sh run --scenarios throttle` qua `scripts/skew-report.sh` sẽ cho câu trả lời trực tiếp từ app đầy đủ bằng chính công cụ này.

---

## 6. Giới hạn và hướng mở rộng

### 6.1 `Perceived Skew` và phần độ trễ nằm ngoài tầm đo của code

Theo [`skew-targets.md`](product/skew-targets.md) và [`skew-measurement.md`](research/skew-measurement.md), phép đo bằng `rVFC` chỉ thấy được **`expectedDisplayTime`** tại compositor của trình duyệt. Hai thành phần cộng trực tiếp vào trải nghiệm thật (`Perceived Skew = (t_B − t_A) + (p_B − p_A)`) nhưng **không đo được thuần bằng phần mềm** là:
1. **Độ trễ đường hình từ `expectedDisplayTime` tới ánh sáng màn hình**: input lag, xử lý ảnh TV/màn hình, tần số quét khác nhau giữa các máy (`60 Hz` vs `144 Hz`).
2. **Độ trễ đường tiếng của `<video>` ra tai người nghe**: không có API trình duyệt nào báo lúc audio của `<video>` thực sự phát ra loa ([`skew-measurement.md`](research/skew-measurement.md) §Đo được gì); với tai nghe Bluetooth phổ biến (`SBC`: `150–250 ms` theo số đo RTINGS tổng hợp trong [`skew-budget.md`](research/skew-budget.md) §4.1), độ trễ cộng thêm lớn hơn toàn bộ mục tiêu `100 ms`. Đồng thời `AudioContext.outputLatency` chưa được chứng minh phản ánh chính xác AVDTP delay report trên Windows Bluetooth.

**Hướng giảm thiểu (mitigation) đang có**: `Perceived Skew` không có mục tiêu SLO tự động; app dùng `outputLatency` ở mức tham khảo, cung cấp thanh chỉnh lệch thủ công theo thiết bị cho từng `Viewer` và hiện cảnh báo khi dùng Bluetooth ([`skew-targets.md`](product/skew-targets.md)).

### 6.2 Kế hoạch đo phần cứng và người thật (`M1–M5`)

Toàn bộ con số mục tiêu `~100 ms` hiện nay mới được **suy ra** từ tài liệu ngoài và mô phỏng phần mềm. Để chốt ngưỡng thực tế cho nhóm 4–5 người dùng thật, [`skew-budget.md`](research/skew-budget.md) §7 định nghĩa bộ 5 thí nghiệm phần cứng **`M1–M5`**, mọi phép đo dùng **chung một đồng hồ vật lý** (audio interface ghi nhiều kênh hoặc camera quay đồng thời nhiều thiết bị) để không lệ thuộc đồng bộ đồng hồ mạng:

| ID | Đo đại lượng nào | Thiết bị & quy trình đo đề xuất | Kết quả đầu ra cần thu |
|---|---|---|---|
| **`M1`** | `V`: mouth-to-ear của app thoại thật (Discord desktop/web, Google Meet Chrome/Edge, Microsoft Teams) | 2 PC; phát xung click/chirp vào mic/line-in máy A, ghi đồng thời tín hiệu gốc và đầu ra tai nghe máy B qua **1 audio interface 2 kênh**, cross-correlate (`≥ 100` mẫu/app qua LAN và internet thật giữa nhà các `Viewer`) | `min`, `p5`, `median` theo app & cặp mạng → **`V_min` thực tế** |
| **`M2`** | `p_X`: độ trễ thực của màn hình & tai nghe/loa, kiểm độ chính xác `outputLatency` | Trang test phát **flash trắng + xung click** cùng 1 frame; dùng **photodiode** (hoặc camera `240 fps`) đặt trên màn hình + mic sát tai nghe/loa, ghi chung một interface (thử có dây, Bluetooth SBC/AAC, LE Audio, loa laptop) so với `outputLatency` và `expectedDisplayTime` | Bảng `p_X` theo thiết bị; sai số thật của `AudioContext.outputLatency` trên Chrome/Edge Windows |
| **`M3`** | `R`: độ trễ phản ứng âm thanh thật khi xem cảnh giật mình | Có đồng thuận của nhóm tình nguyện viên: chiếu clip jump scare đánh dấu mốc stinger bằng QR/timecode, thu mic từng người, đo onset âm thanh phản ứng trừ đi `p_X` từ `M2` | Phân bố `R` (`min`, `p5`, `median`) và tỉ lệ cảnh có phản ứng phát âm |
| **`M4`** | Rò âm qua loa ngoài & hiệu quả khử vang (AEC) của app thoại | `Viewer` A dùng loa ngoài phát phim có chèn chirp định danh; đo tại tai nghe B xem xung chirp xuyên qua AEC của Discord/Meet/Teams còn bao nhiêu dB | Mức suy giảm (dB) để quyết định cảnh báo bắt buộc dùng tai nghe |
| **`M5`** | Kiểm chứng ngân sách end-to-end trên người thật | Cố ý chèn Skew `0, 50, 100, 150, 200 ms` giữa 2 `Viewer`; đo cả thời điểm tiếng phản ứng của A tới tai B so với flash của B lẫn phản hồi chủ quan "có bị spoil không" | Ngưỡng spoil thực nghiệm xác nhận/điều chỉnh trần `~100 ms` p99 |

### 6.3 Giới hạn của hệ thống lab hiện tại

Từ [`lab.md`](lab.md), [`recovery-baseline.md`](research/recovery-baseline.md), [`client-playback-sync.md`](research/client-playback-sync.md), [`hidden-tab-away.md`](research/hidden-tab-away.md) và [`pion-fanout-skew.md`](research/pion-fanout-skew.md), các số đo hiện tại trong repo có những giới hạn sau:

1. **Một máy duy nhất (shared CPU, clock và audio card)**: mọi `Viewer`, Coordinator và Media Server chạy trên cùng máy, RTT loopback `~1 ms` và dùng chung một tinh thể đồng hồ âm thanh — chưa đo được **drift tần số audio clock thật** giữa các card âm thanh/tai nghe của nhiều PC khác nhau (lab thay bằng drift giả `0,2%` = `2 000 ppm`).
2. **Chế độ `--headless=new` trong `scripts/lab.sh`**: không có màn hình vật lý, dùng vsync giả `16,7 ms`, tắt GPU decode (`disabled_software`) và bật `--disable-audio-output`; `rVFC.expectedDisplayTime` vì vậy sai lệch từng lượt cả chục ms so với cửa sổ desktop có màn hình thật (`--mode headed` không bị che mới là nguồn cho bảng công bố `scenarios.md`).
3. **Mô phỏng mạng & ngắt kết nối chưa toàn diện**: `throttle` trong `scripts/lab.sh` chỉ bóp luồng HTTP tải file bằng DevTools (`SignalR` không bị bóp); `reconnect` đóng tab ngay lập tức (thấy disconnect tức thì thay vì kết nối treo tới timeout); `netem.go` của `#70` mô phỏng mất gói Bernoulli độc lập chưa mô phỏng mất gói theo cụm (Gilbert–Elliott trên Wi-Fi yếu).
4. **Cửa sổ `Skew` bỏ qua người đang đứng hình hẳn**: khi một `Viewer` ngừng decode hoặc đứng hình quá `250 ms` (`throttle` trong `lab.sh` và `pion-fanout-skew.md`), không đủ `3` mẫu khớp trong cửa sổ `500 ms` nên cặp của họ vắng mặt trong chỉ số `p99` cửa sổ — bắt buộc đọc kèm số đợt `Lagging`, số lần chờ `Wait for All` và thời gian hồi phục.
5. **Phạm vi dữ liệu thử còn hẹp**: bộ `Media Analysis` mới kiểm trên `14` file tổng hợp từ Sintel (`7%` mỗi file, chưa có Blu-ray MPEG-2 interlace thật hay 120 fps); kiểm thử file `55 GB` chạy bằng sparse file trên SSD; kịch bản tab ẩn mới đo trên Windows 11 tới `155 s` (chưa đo Linux Wayland/X11 hoặc qua mốc `15 phút` mặc định của Edge Sleeping Tabs).

### 6.4 Lộ trình hoàn thiện số đo cho các epic cơ chế còn mở

| Hạng mục còn `chưa đo` | Issue mở khoá | Đầu việc đo lường cần bổ sung vào báo cáo khi xong |
|---|---|---|
| `Media File × Client Playback`: đổi video `Variant` thực & `Degrade then Skip` nhiều bậc | [`#47`](https://github.com/vantai162/Beko/issues/47) (b4–5), [`#11`](https://github.com/vantai162/Beko/issues/11) | Bật `Video Transcode` trong app, chạy lại `scripts/lab.sh` (đặc biệt `throttle`) với `--mode headed` và kiểm chứng `variantChanged` qua `scripts/skew-report.mjs` |
| `Media File × Server Stream`: đưa vòng điều khiển kín `jitterBufferTarget` (đã đo trên prototype `#5`) vào app & NACK cap | [`#72`](https://github.com/vantai162/Beko/issues/72), [`#71`](https://github.com/vantai162/Beko/issues/71), [`#73`](https://github.com/vantai162/Beko/issues/73) | Giữ dưới mục tiêu `50 ms` p99 trên nhiều máy thật có clock sync |
| Lab đa máy thật qua mạng internet | [`#21`](https://github.com/vantai162/Beko/issues/21), [`#68`](https://github.com/vantai162/Beko/issues/68) | Đo drift audio clock giữa 2–5 máy thật, giải mã phần cứng thật trên máy yếu, và kiểm thính méo tiếng WSOLA `±5%` |
| Các `Source` phụ (`External URL`, `Virtual Browser`, `Host Screen`) & App native | [`#80`](https://github.com/vantai162/Beko/issues/80)/[`#81`](https://github.com/vantai162/Beko/issues/81), [`#83`](https://github.com/vantai162/Beko/issues/83), [`#89`](https://github.com/vantai162/Beko/issues/89)/[`#90`](https://github.com/vantai162/Beko/issues/90), [`#92`](https://github.com/vantai162/Beko/issues/92) | Đo giới hạn YouTube `getCurrentTime()`, cặp `Synchronized` vs `Interactive`, bài toán chống `Host` đi trước, và phát Atmos/DTS:X |

---

## 7. Truy xuất nguồn & Lệnh tái hiện trong repo

Mọi số đo trong báo cáo truy trực tiếp về các tài liệu, script và baseline sau:

- **Bài toán & Sản phẩm**: [`CONTEXT.md`](../CONTEXT.md), [`overview.md`](product/overview.md), [`skew-targets.md`](product/skew-targets.md), [`sync-policy.md`](product/sync-policy.md), [`quality.md`](product/quality.md), [`user-journey.md`](product/user-journey.md), [`scenarios.md`](scenarios.md).
- **Nghiên cứu lõi & Số đo**:
  - Ngân sách chống spoil & `M1–M5`: [`skew-budget.md`](research/skew-budget.md).
  - Đo `Skew` bằng `rVFC`: [`skew-measurement.md`](research/skew-measurement.md) (`docs/research/scripts/skew-lab.sh`).
  - Clock sync, `playbackRate` & `Drift Correction`: [`client-playback-sync.md`](research/client-playback-sync.md) (`docs/research/scripts/playout-lab.sh`).
  - Vùng trạng thái & trả lời `zones` vs `zones-degraded`: [`sync-zones.md`](research/sync-zones.md) (`docs/research/scripts/playout-lab.sh zones`, `zone-replay.mjs`).
  - Tab ẩn Chrome/Edge & Dedicated Worker: [`hidden-tab-away.md`](research/hidden-tab-away.md) (`docs/research/scripts/hidden-tab-lab.sh`).
  - `Media Analysis` 14/14 file: [`media-analysis-fps.md`](research/media-analysis-fps.md) (`docs/research/scripts/fps-detection.mjs`, `scripts/test-media.sh`).
  - `Playback Method` `[R0]`: [`playback-method.md`](research/playback-method.md).
  - `Remux`, `PTS Gate`, `EncodeRun`, seek 55 GB: [`media-delivery.md`](research/media-delivery.md) (`docs/research/scripts/segment-playback-lab.sh`).
  - `Transcode` `[M1]`–`[M6]` (đính chính `#128`): [`transcode-variants.md`](research/transcode-variants.md) (`docs/research/scripts/transcode-variants.sh`).
  - Đổi `Variant`: [`variant-switching.md`](research/variant-switching.md) (`docs/research/scripts/variant-switch-lab.sh`).
  - Prototype Pion `Server Stream`: [`pion-fanout-skew.md`](research/pion-fanout-skew.md) (`docs/research/scripts/pion-fanout-lab.sh`).
  - Self-host & Upload probe: [`self-host-network.md`](research/self-host-network.md) (`scripts/upload-probe.mjs`).
- **Lab & Phân tích timeline app đầy đủ**:
  - Cách chạy lab 5 `Viewer` & kịch bản: [`lab.md`](lab.md) (`scripts/lab.sh run`, `scripts/lab.sh compare`).
  - Baseline thời gian hồi phục (`8` lượt/ô, 96 runs): [`recovery-baseline.md`](research/recovery-baseline.md) và dữ liệu gốc [`scripts/lab/recovery-baseline.json`](../scripts/lab/recovery-baseline.json).
  - Phân tích timeline & tác động hạ chất lượng (`quality.md` mục 32): [`scripts/skew-report.mjs`](../scripts/skew-report.mjs) và [`web/src/lib/skew/variantImpact.ts`](../web/src/lib/skew/variantImpact.ts).
