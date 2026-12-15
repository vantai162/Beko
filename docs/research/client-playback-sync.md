# Clock sync và Synchronized Playout cho Client Playback

Issue: [#4](https://github.com/vantai162/Beko/issues/4). Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Nền:
[drift-and-resync](drift-and-resync.md) (sửa lệch theo bậc, clock sync kiểu NTP), [jellyfin-syncplay](jellyfin-syncplay.md),
cách đo Skew của [skew-measurement](skew-measurement.md) (#19). Mốc playhead và lệnh hẹn giờ đã chốt ở
[ADR 0001](../adr/0001-coordinator-owns-room-state.md).

Code: logic thuần có test [`clock.ts`](../../web/src/lib/clock.ts), [`sync/anchor.ts`](../../web/src/lib/sync/anchor.ts),
[`sync/driftCorrection.ts`](../../web/src/lib/sync/driftCorrection.ts); prototype [`web/lab/playout.html`](../../web/lab/playout.html)

- [`playoutLab.ts`](../../web/lab/playoutLab.ts); chạy bằng [`scripts/playout-lab.sh`](scripts/playout-lab.sh).

## Câu hỏi

Làm sao để mọi Viewer Client Playback hiện cùng một frame cùng lúc trên Chrome/Edge desktop? Cụ thể:

1. Clock sync qua coordinator chính xác tới đâu trong trình duyệt, trên LAN và trên internet có throttling?
2. Lệnh play, pause, seek hẹn giờ theo đồng hồ server thì Viewer làm đúng mốc tới đâu?
3. Drift Correction nên nhích `playbackRate` hay seek, ngưỡng nào? `playbackRate` nhỏ nhất có tác dụng là bao nhiêu, âm
   thanh bị gì?
4. Direct Play, Remux, Transcode có làm vỡ Skew không?
5. Mục tiêu Skew cho (Client Playback, Media File) và thời gian hồi phục sau seek, resume.

Ngoài phạm vi: External URL ([#81](https://github.com/vantai162/Beko/issues/81)), Server Stream
([#5](https://github.com/vantai162/Beko/issues/5)), ngưỡng ba vùng In sync / Correcting / Lagging
([#6](https://github.com/vantai162/Beko/issues/6)).

## Tóm tắt kết luận

- **Clock sync**: lấy mẫu có RTT nhỏ nhất trong 16 mẫu gần nhất (RFC 5905 §10 [S9]). Sai số p99: ≤ 1,4 ms trên
  loopback và LAN, 2,4 ms trên WAN 40 ms RTT, 10,9 ms trên mạng kiểu "Slow 4G" (RTT 150 ms + jitter). Đường đi và về
  lệch nhau thì sai lệch cố định bằng nửa phần lệch (đo: +14,5 ms với 40/10 ms); không bộ lọc nào khử được.
- **Lệnh hẹn giờ** mang mốc `{positionMs, atServerMs, playing}`; Viewer chờ tới mốc theo đồng hồ đã sync. Pause luôn
  kết thúc bằng seek về `positionMs`, nên mọi người dừng ở cùng một frame. Sau `play()` và sau seek, Chrome còn đứng
  **200–265 ms** trước khi hình chạy (đo trên Chrome 159, macOS). Bù bằng _preroll_: seek trước tới vị trí + lead
  rồi mới `play()` đúng mốc.
- **`playbackRate`**: với `preservesPitch = true` (mặc định), Chrome **bỏ qua** mọi rate trong khoảng ±0,104% quanh 1:
  nó chép nguyên audio (`kPassthrough`) [S1]. Đo xác nhận đúng ranh giới: 1,0005, 1,001 và 0,999 cho tốc độ thật 1,0000; 1,0011 và 0,9989 thì có
  tác dụng. Với
  `preservesPitch = false`, Chrome luôn resample nên áp cả rate rất nhỏ, đổi lại cao độ đổi theo rate.
- **Drift Correction**: chọn **nhích rate theo tỉ lệ lệch, tối đa ±5%, bước 0,5%, seek khi lệch ≥ 250 ms, seek có lead
  học từ các lần trước**. Trên lab 5 Viewer (mạng, Playback Method, offset đồng hồ, drift và stall khác nhau): p50 Skew
  cặp xấu nhất 25 ms, p99 57–87 ms. Free: p99 642 ms; chỉ seek ở 100 ms: p99 94 ms nhưng ~18 cú seek trong 55 s; rate
  với seek ở 1000 ms (gần Jellyfin) p99 395 ms vì stall 600 ms phải kéo bằng rate hơn 10 s.
- **Remux có thể vỡ Skew dù timestamp khớp**: fMP4 ghi bằng `empty_moov` mất edit list, hình lệch đúng độ trễ B-frame
  (83 ms ở file thử) so với tiếng và so với Variant khác. Đo theo `mediaTime` (cách của #19) **không thấy**; đo theo
  số thứ tự frame in trong hình thì thấy. `delay_moov` sửa được. Transcode giữ timestamp gốc thì khớp tới từng frame.
- **Mục tiêu Skew đề xuất cho (Client Playback, Media File)**: p50 ≤ 30 ms và p99 cặp xấu nhất ≤ 90 ms (cửa sổ
  500 ms), dưới trần spoil ~100 ms. Hồi phục về dưới 100 ms: ~0,5 s sau seek, ~1 s sau resume, ~2 s sau stall 600 ms.
- Không cần ADR mới: mốc playhead và lệnh hẹn giờ đã ở ADR 0001; thuật toán lọc và ngưỡng đổi được bất cứ lúc nào.

## Phương án

### Clock sync

Mọi phương án dùng 4 timestamp kiểu NTP qua `ClockPing` đã có: θ = ½[(T2−T1)+(T3−T4)], δ = (T4−T1)−(T3−T2) [S9 §8].
Client đo T1, T4 bằng `performance.timeOrigin + performance.now()` (đơn điệu, không nhảy khi hệ điều hành chỉnh giờ
[S10]) và giữ T1 chính xác ở phía mình, vì contract chỉ chở số nguyên ms.

| Phương án                                                           | Ưu                                                      | Nhược                                                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------- |
| **A. Mẫu mới nhất**                                                 | đơn giản, theo kịp ngay                                 | nhiễu bằng jitter của mạng: p99 13 ms trên WAN, 75 ms trên Slow 4G (số đo) |
| **B. Trung bình hoặc trung vị 8 mẫu**                               | tốt nhất trên loopback/LAN (p99 ≤ 1,2 ms)               | jitter một chiều kéo lệch; p99 19–25 ms trên Slow 4G                       |
| **C. RTT nhỏ nhất trong N mẫu** (NTP [S9 §10], Jellyfin N = 8 [S4]) | mẫu RTT nhỏ nhất ít bị xếp hàng nhất, nên gần đúng nhất | cần N mẫu mới đạt độ chính xác; mẫu cũ không theo kịp drift tần số         |

Chọn **C với N = 16**: ngang B trên LAN (chênh < 0,3 ms), tốt nhất trên WAN và Slow 4G.

### Lệnh hẹn giờ

| Phương án                                                    | Ưu                                                               | Nhược                                                   |
| ------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------- |
| **A. Làm ngay khi nhận lệnh** (kiểu Syncplay)                | không cần clock sync                                             | mỗi Viewer lệch đúng bằng độ trễ mạng của mình          |
| **B. Hẹn giờ theo đồng hồ server** (Jellyfin [S5], ADR 0001) | mọi người làm cùng lúc; pause seek về vị trí nên dừng cùng frame | lead time phải lớn hơn độ trễ mạng của Viewer chậm nhất |
| **B + preroll**                                              | bù độ trễ khởi động của `play()` và seek                         | thêm một cú seek lúc đang dừng; lead phải học theo máy  |

Chọn **B + preroll**. Chờ mốc bằng `setTimeout` từng nhịp ≤ 100 ms rồi quay vòng vài ms cuối, nên luôn dùng offset mới
nhất và không phụ thuộc độ trễ của `setTimeout`.

### Drift Correction

Mỗi frame, Viewer đo lệch = `mediaTime` của frame đang hiện − vị trí Room tại `expectedDisplayTime` (rVFC [S12], quy về
đồng hồ server). Quyết định dựa trên trung vị lệch trong 500 ms gần nhất.

| Phương án                                                          | Ưu                                             | Nhược                                                              |
| ------------------------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------------ |
| **Free (off)**                                                     | không làm gì; nhóm đối chứng                   | stall và drift cộng dồn mãi                                        |
| **Chỉ seek** khi \|lệch\| ≥ 100 ms (kiểu Syncplay, ngưỡng chặt)    | đơn giản; không đụng audio                     | mỗi lần sửa là một cú nhảy hình và tiếng; ~18 cú mỗi phút trên lab |
| **Rate, seek ở 1000 ms** (gần Jellyfin SpeedToSync < 3000 ms [S5]) | mượt                                           | lệch vừa (stall 600 ms) phải kéo bằng rate hơn 10 s                |
| **Rate, seek ở 250 ms** (bậc kiểu MediaSync [S6])                  | mượt với lệch nhỏ, hồi phục nhanh với lệch lớn | vài cú seek khi stall; rate thay đổi time-stretch audio            |
| **Rate, dead zone 8 ms** thay vì 15 ms                             | thử thu hẹp vùng không sửa                     | không tốt hơn trên số đo                                           |

Chọn **rate, seek ở 250 ms, dead zone 15 ms, preroll**.

### Playback Method

| Phương án                                            | Kết quả                                                               |
| ---------------------------------------------------- | --------------------------------------------------------------------- |
| Direct Play (MP4 gốc)                                | khớp tới từng frame                                                   |
| Remux sang fMP4 `delay_moov`                         | khớp tới từng frame                                                   |
| Remux sang fMP4 `empty_moov`                         | hình lệch −83 ms (2 frame, bằng độ trễ B-frame), timestamp vẫn "khớp" |
| Transcode VP9, H.264 GOP 4 s, giữ timestamp          | khớp tới từng frame                                                   |
| Transcode bắt đầu từ 0,5 s nhưng đánh timestamp từ 0 | hình lệch +500 ms, timestamp vẫn "khớp"                               |

## Số đo

### Môi trường và cách tái hiện

- Máy: MacBook Pro, macOS 26, Chrome 159.0.8154.59, cửa sổ Chrome ở màn ngoài 2560×1440 75 Hz (vsync 13,3 ms).
  Coordinator .NET 10 chạy cùng máy.
- Mỗi Viewer là **một tiến trình Chrome riêng**, cửa sổ riêng không che nhau, cờ tắt throttling của cửa sổ nền,
  `--mute-audio` (audio vẫn chạy và vẫn là đồng hồ của `<video>` [S2]).
- Cùng máy nên đồng hồ thật của mọi Viewer là một. Để clock sync có cái mà đo, mỗi Viewer cộng một offset giả
  (`injectMs`, từ −52 s tới +12 s). Sự thật để so: `Date.now()`, hiệu chỉnh 0,5 ms vì nó làm tròn xuống.
- Mạng: proxy TCP [`netem-proxy.mjs`](scripts/netem-proxy.mjs) giữa trình duyệt và coordinator, cộng độ trễ một chiều và
  jitter phân phối mũ, giữ thứ tự gói như TCP. Bốn profile, giá trị là kịch bản của lab:

  | Profile  | Đi (ms) | Về (ms) | Jitter TB (ms) | RTT đo p50 / p99 (ms) | Ghi chú                                          |
  | -------- | ------- | ------- | -------------- | --------------------- | ------------------------------------------------ |
  | loopback | 0       | 0       | 0              | 1,0 / 6,2             | không qua proxy                                  |
  | lan      | 1       | 1       | 1              | 4,6 / 12,5            |                                                  |
  | wan      | 20      | 20      | 5              | 51,5 / 76,8           | gần DevTools "Fast 4G" (RTT 60 ms) [S8]          |
  | wan-asym | 40      | 10      | 5              | 60,6 / 86,1           | đường lên chậm hơn đường xuống                   |
  | slow4g   | 75      | 75      | 30             | 203 / 395             | DevTools "Slow 4G" (RTT 150 ms) [S8] cộng jitter |

- Video thử: `testsrc2` 640×360 24 fps 90 s + sine 440 Hz. Một dải 12 ô đen/trắng ở mép trên mã hoá **số thứ tự
  frame** (ffmpeg `geq`); trang lab đọc lại bằng canvas trong rVFC. Nhờ đó Skew đo theo **nội dung frame**, không chỉ
  theo `mediaTime`.

Chạy lại (khoảng 45 phút; mở tới 5 cửa sổ Chrome, đừng che chúng):

```bash
cd web && npm ci && cd ..
docs/research/scripts/playout-lab.sh docs/research/scripts/out-playout all 3
```

Từng phần: `clock`, `rate`, `viewers`, `controls`; cấu hình Drift Correction ở tham số thứ tư (xem `config_query` trong
script). Kết quả JSON nằm trong thư mục ra; mỗi lượt Viewer có kèm dữ liệu thô `raw-*.json`.

### 1. Clock sync

5 Viewer headless, mỗi profile một Viewer, 240 ping cách nhau 250 ms, 3 lần. Sai số = offset ước lượng − offset thật.
p99 lấy lớn nhất trong 3 lần; độ lệch trung bình (bias) lấy trung vị.

| Profile  | Mới nhất | TB 8  | Trung vị 8 | RTT nhỏ nhất 8 | **RTT nhỏ nhất 16** | Bias  |
| -------- | -------- | ----- | ---------- | -------------- | ------------------- | ----- |
| loopback | 1,38     | 0,62  | 0,70       | 0,92           | **0,91**            | −0,3  |
| lan      | 3,26     | 1,17  | 1,13       | 1,34           | **1,36**            | −0,4  |
| wan      | 12,99    | 3,78  | 5,20       | 3,53           | **2,40**            | −0,5  |
| wan-asym | 24,95    | 18,16 | 18,05      | 17,44          | **17,34**           | +14,6 |
| slow4g   | 74,51    | 25,12 | 18,61      | 20,73          | **10,86**           | +0,1  |

Đơn vị ms, p99 của \|sai số\|.

Hội tụ khi mới vào Room (RTT nhỏ nhất của k mẫu đầu, 45 đoạn rời nhau), p99 \|sai số\| ms:

| Profile | 1 mẫu | 2    | 4    | 8    | 16   |
| ------- | ----- | ---- | ---- | ---- | ---- |
| lan     | 2,3   | 1,7  | 1,3  | 1,4  | 1,4  |
| wan     | 13,0  | 5,5  | 4,7  | 2,5  | 2,2  |
| slow4g  | 64,6  | 27,2 | 20,7 | 20,7 | 10,9 |

Đọc kết quả:

- **Bất đối xứng là giới hạn cứng.** 40 ms đi, 10 ms về cho bias +14,6 ms, đúng bằng (40 − 10)/2 mà công thức NTP dự
  đoán (θ đúng trong khoảng θ ± δ/2 [S9]). Không bộ lọc nào khử được, vì RTT không cho biết chia hai chiều thế nào.
- **Bias −0,3 tới −0,5 ms trên mạng đối xứng** khớp với việc coordinator cắt T2, T3 xuống số nguyên ms
  (`ToUnixTimeMilliseconds` [S7]): trung bình mỗi mốc thấp hơn thật 0,5 ms. Nhỏ hơn mọi ngưỡng; bù được bằng +0,5 ms
  hoặc đổi contract sang số thực.
- **Cần ~8 mẫu để ổn trên WAN, 16 trên Slow 4G.** Với nhịp 250 ms là 2–4 s sau khi vào Room, nằm trong thời gian
  Joining.

### 2. `playbackRate`

Một Viewer, mỗi mức 30 s (≈ 745 frame), tốc độ thật = trung vị độ dốc của các cặp điểm (`mediaTime` theo
`expectedDisplayTime`) cách nhau nửa chuỗi. Âm thanh đi qua `MediaElementAudioSourceNode` → `AnalyserNode` (FFT 32768
điểm) để đo tần số đỉnh của sine 440 Hz.

Tốc độ thật đo bằng độ dốc của `currentTime` theo `performance.now()` (lấy mẫu 100 ms, 300 điểm). `currentTime` chạy
theo đồng hồ audio nên liên tục; `mediaTime` của rVFC bị lượng tử theo frame (41,7 ms ở 24 fps) nên không đủ mịn để
thấy khác biệt 0,1%.

| `preservesPitch` | Rate đặt | Tốc độ thật | Tần số đỉnh audio | Ghi chú                                                |
| ---------------- | -------- | ----------- | ----------------- | ------------------------------------------------------ |
| true             | 1        | 1,00004     | 440,0 Hz          | đối chứng                                              |
| true             | 1,0005   | **1,00000** | 440,0 Hz          | trong vùng Chrome bỏ qua                               |
| true             | 1,001    | **0,99983** | 440,0 Hz          | trong vùng Chrome bỏ qua                               |
| true             | 1,0011   | 1,00108     | 440,0 Hz          | ngay ngoài vùng: có tác dụng                           |
| true             | 1,002    | 1,00200     | 440,0 Hz          |                                                        |
| true             | 1,005    | 1,00472     | 440,0 Hz          |                                                        |
| true             | 0,999    | **1,00000** | 440,0 Hz          | trong vùng Chrome bỏ qua                               |
| true             | 0,9989   | 0,99881     | 440,0 Hz          | ngay ngoài vùng: có tác dụng                           |
| false            | 1,0005   | 1,00050     | 440,2 Hz          | resample                                               |
| false            | 1,001    | 1,00003     | 440,4 Hz          | audio dời đúng, `currentTime` thì không (câu hỏi mở 6) |
| false            | 1,002    | 1,00156     | 440,9 Hz          | như trên                                               |

Chrome 159, macOS, AAC 48 kHz, 30 s mỗi mức, một lần.

Mã Chromium giải thích được vùng không có tác dụng [S1]: cửa sổ WSOLA 20 ms; ở 48 kHz là W = 960 mẫu. Khi
`preservesPitch = true`, rate r được coi là "almost one" nếu ⌈W·r⌉ ≥ W và ⌈W/r⌉ ≥ W, tức (W−1)/W < r < W/(W−1),
hay **0,998958 < r < 1,001043**. Trong khoảng đó Chrome chép nguyên audio và đặt `effective_playback_rate_ = 1.0`; vì
audio là đồng hồ của `<video>` [S2], hình cũng đứng ở tốc độ 1. Ở 44,1 kHz (W = 882) khoảng này là ±0,113% (_suy ra_).
Khi `preservesPitch = false`, Chrome luôn resample; comment trong mã nói rõ lý do là cho "minute adjustment to the
playback rate, to fix timestamp drift" [S1].

Âm thanh: với `preservesPitch = true`, đỉnh giữ đúng 440 Hz ở mọi rate (WSOLA). Với `false`, đỉnh dời đúng theo rate
(440 × 1,005 = 442,2 Hz). Sine thuần không cho thấy méo của WSOLA trên nhạc hay giọng nói; mức méo nghe được cần người
nghe thật, ngoài phạm vi.

### 3. Drift Correction, 5 Viewer

Mỗi lượt 55 s phim, 5 Viewer khác nhau ở mọi thứ có thể làm lệch:

| Viewer | Variant (Playback Method)                           | Mạng     | Offset giả | Nhiễu thêm                       |
| ------ | --------------------------------------------------- | -------- | ---------- | -------------------------------- |
| v0     | `original.mp4` (Direct Play)                        | loopback | 0          |                                  |
| v1     | `remux.mp4` fMP4 `delay_moov` (Remux)               | lan      | +12,3 s    |                                  |
| v2     | `transcode.webm` VP9 180p (Transcode)               | wan      | −52 s      | đồng hồ media nhanh 0,2% (drift) |
| v3     | `transcode-gop4.mp4` H.264 270p GOP 4 s (Transcode) | wan-asym | +7,8 s     | stall 600 ms lúc 12 s            |
| v4     | `original.mp4` (Direct Play)                        | slow4g   | −1 s       |                                  |

Mọi lượt Viewer dùng bộ lọc clock 8 mẫu (trước khi chốt 16 ở mục 1); Viewer chờ đủ 8 mẫu rồi mới nhận lệnh.

Kịch bản (giờ server, tính từ t0): play từ 2 s lúc 0 s; stall của v3 lúc 12 s; seek tới 40 s lúc 25 s; pause lúc
35 s; resume lúc 38 s. Drift 0,2% (2000 ppm) là cố ý phóng đại để thấy trong vài chục giây; NTP giả định đồng hồ
máy lệch tới 15 ppm [S9].

Skew theo phương pháp khớp frame của #19, nhận diện "cùng một frame" bằng **số thứ tự frame đọc từ hình**. Trung bình
theo cửa sổ 500 ms, lấy cặp Viewer xấu nhất mỗi cửa sổ. "Ổn định" là các cửa sổ cách lệnh hoặc stall gần nhất ≥ 5 s.
Hồi phục: từ lúc lệnh (hoặc stall) tới khi cặp xấu nhất ở dưới ngưỡng liên tục 2 s. Mỗi cấu hình 3 lượt; một lượt bị
loại và chạy lại khi có giây đang phát mà một Viewer báo dưới 12 frame (cửa sổ bị che).

Trung vị của 3 lượt (trong ngoặc: lượt xấu nhất). Hồi phục: thời gian về dưới 100 ms, trung vị 3 lượt; "không" là
không về được trước sự kiện kế tiếp.

| Cấu hình                          | p50 ổn định | **p99 ổn định** | p99 từng frame | Hồi phục sau stall | sau seek  | sau resume | Cú seek sửa lệch mỗi lượt |
| --------------------------------- | ----------- | --------------- | -------------- | ------------------ | --------- | ---------- | ------------------------- |
| Free (off)                        | 41,8        | 642 (650)       | 642            | không              | 0,5 s     | 0,5 s      | 0                         |
| Chỉ seek, 100 ms                  | 66,6        | 94 (116)        | 84             | 2,0 s              | 0,5 s     | 0,5 s      | 18–19                     |
| Rate, seek 1000 ms                | 24,9        | 395 (400)       | 383            | 11,5 s hoặc không  | 0,5 s     | 0,5 s      | 0                         |
| Rate, seek 250 ms                 | 25,7        | 57 (67)         | 50             | 2,0 s              | 4,5 s     | 4,0 s      | 6–11                      |
| Rate, seek 250 ms, dead zone 8 ms | 33,2        | 75 (86)         | 58             | 2,5 s              | 3,5 s     | 4,5 s      | 5–11                      |
| **Rate, seek 250 ms, preroll**    | **25,1**    | **80 (87)**     | **51**         | **2,0 s**          | **0,5 s** | **1,0 s**  | **1**                     |

Đơn vị Skew: ms, cặp Viewer xấu nhất, cửa sổ 500 ms. Hồi phục về dưới 50 ms với cấu hình chọn: sau stall 2 s, sau seek
0,5–4 s, sau resume 1–5 s.

Đọc kết quả:

- **Free không bao giờ tự về**: stall 600 ms của v3 và drift 0,2% của v2 nằm lại mãi (p99 642 ms). Sau seek và resume
  Free hồi phục "nhanh" chỉ vì mọi Viewer cùng chậm ~210 ms như nhau; Skew là lệch giữa các Viewer, không phải lệch so
  với Room.
- **Chỉ seek** giữ được dưới trần nhưng nhảy 18–19 lần trong 55 s, phần lớn do lệch quanh ngưỡng (seek xong lại lệch
  vì độ trễ khởi động). Mỗi lần là một cú giật hình và tiếng.
- **Seek ở 1000 ms quá cao**: stall 600 ms phải kéo bằng rate 5%, mất hơn 10 s (đúng như (600 − 100)/0,05 ms).
- **Dead zone 8 ms không tốt hơn 15 ms**: lệch mà Viewer tự đo có độ lệch chuẩn 2–5 ms, nhưng Skew thật bị lượng tử
  13,3 ms (vsync) và lệch clock tới 15 ms (v3); thu hẹp dead zone chỉ thêm việc.
- **Preroll** đưa hồi phục sau seek về 0,5 s và sau resume về 1 s, số cú seek sửa lệch từ 6–11 xuống 1 (lần đầu tiên,
  khi lead chưa học xong). p99 ổn định nhích từ 57 lên 80 ms vì vài cửa sổ nhiễu lẻ lúc phát ổn định (lúc 45 s, 52 s),
  không gắn với lệnh nào; p50 và p99 từng frame như nhau.
- **Mọi Viewer chậm 200–265 ms ngay sau `play()` và sau seek** (trung vị lệch 0,1–0,6 s sau lệnh, cả 5 Viewer, 3 lượt).
  Lead học được hội tụ ở 210–258 ms.

### 4. Đối chứng: timestamp khớp, hình lệch

3 Viewer cùng máy, loopback: `original.mp4`, `remux-emptymoov.mp4`, `shifted.webm` (transcode bắt đầu từ 0,5 s nhưng
timestamp đánh từ 0).

| Viewer          | frame thật − `mediaTime` (p50) | Skew so với v0, theo `mediaTime` | Skew so với v0, theo nội dung frame |
| --------------- | ------------------------------ | -------------------------------- | ----------------------------------- |
| remux-emptymoov | −83,33 ms                      | 5,2 ms                           | 91,9 ms                             |
| shifted         | +500,00 ms                     | 10,7 ms                          | −522,0 ms                           |

ffprobe xác nhận nguyên nhân Remux: bản gốc có video bắt đầu ở PTS 0 (edit list bù 2 frame B-frame), bản fMP4
`empty_moov` bắt đầu ở 0,0833 s trong khi audio ở 0. `empty_moov` ghi `moov` trước khi có mẫu nào nên không ghi được
edit list; `delay_moov` hoãn `moov` tới fragment đầu [S13] và cho PTS 0.

Hệ quả: Drift Correction và phép đo Skew của app dựa trên `mediaTime`, nên **không tự thấy** loại lỗi này. Phải chặn
từ khâu tạo Variant: kiểm `start_time` của mọi stream bằng ffprobe sau khi Remux hay Transcode, và lab đo theo nội dung
frame cho mọi Playback Method.

### 5. Lệnh đi qua coordinator thật (#8)

Bổ sung ở [#8](https://github.com/vantai162/Beko/issues/8): mục 3 truyền lịch lệnh qua URL; ở đây lệnh đi đúng đường của
app. Lab tạo Room qua `POST /api/rooms`, 5 Viewer (cùng cấu hình mạng, Variant, offset giả, drift, stall như mục 3) vào
Room bằng `JoinRoom`, gửi `ReportClock` sau mỗi ping (bộ lọc 16 mẫu, nhịp `nextPingDelayMs`), v0 bấm `Seek`/`Play`/
`Pause` qua hub theo cùng kịch bản. Viewer chạy lệnh bằng chính [`commands.ts`](../../web/src/lib/sync/commands.ts) của
app; Drift Correction rate + seek 250 ms + preroll như cấu hình đã chọn. Coordinator chọn lead
`clamp(2 × RTT lớn nhất, 500, 3000)` ms.

```bash
docs/research/scripts/playout-lab.sh docs/research/scripts/out-playout hub 3
```

Linux, Chrome 159.0.8154.58, màn 1920×1080 144 Hz, 5 cửa sổ một hàng ở mép trên (lượt đầu có hai cửa sổ bị che, chỉ ~1 frame/s,
nên đổi bố cục và loại lượt đó). Mỗi Viewer ≥ 18 frame mỗi giây đang phát ở cả 3 lượt.

| Lượt | p50 ổn định | p99 ổn định | p99 từng frame | Hồi phục < 100 ms sau play / stall / seek / resume |
| ---- | ----------- | ----------- | -------------- | -------------------------------------------------- |
| 1    | 34,4        | 62,3        | 48,9           | 1,0 / 1,5 / 0,5 / 0,5 s                            |
| 2    | 34,6        | 51,3        | 41,5           | 0,5 / 1,5 / 1,0 / 1,0 s                            |
| 3    | 24,7        | 37,6        | 41,7           | 0,9 / 1,5 / 0,5 / 1,0 s                            |

Đơn vị Skew: ms, cặp Viewer xấu nhất, cửa sổ 500 ms, nhận diện frame theo nội dung hình.

Lệnh và đồng hồ, gộp 3 lượt:

| Viewer   | Sai số clock thật p99 (ms) | Mục tiêu từ mục 1 (ms) | Lệnh tới sớm trước mốc, nhỏ nhất (ms) | Làm trễ so với mốc, lớn nhất (ms) |
| -------- | -------------------------- | ---------------------- | ------------------------------------- | --------------------------------- |
| loopback | 0,2                        | 0,91                   | 499                                   | 2,9                               |
| lan      | 0,3                        | 1,36                   | 498                                   | 0,1                               |
| wan      | 0,9                        | 2,40                   | 477                                   | 3,7                               |
| wan-asym | 15,5                       | 17,34                  | 472                                   | 0,1                               |
| slow4g   | 7,6                        | 10,86                  | 430                                   | 2,1                               |

Đọc kết quả:

- **p99 37–62 ms, dưới mục tiêu 90 ms**; hồi phục nhanh như mục 3 (preroll). **p50 34,4–34,6 ms ở 2/3 lượt, hơi trên
  mục tiêu 30 ms**. Lệnh không phải nguyên nhân: mọi lệnh làm đúng mốc trong ≤ 3,7 ms. Ứng viên là lệch cố định +15 ms
  của v3 (mạng bất đối xứng, mục 1) cộng nhiễu của lượt; 3 lượt chưa đủ để tách. Giữ mục tiêu, đo lại nhiều lượt hơn ở
  [#21](https://github.com/vantai162/Beko/issues/21).
- **Lead đủ**: RTT lớn nhất Viewer báo lên là 376 ms (slow4g) nên lead 752 ms; lệnh tới Viewer chậm nhất còn ≥ 430 ms
  trước mốc, đủ cho preroll. Không lệnh nào tới trễ.
- **Sai số clock thật của mọi Viewer nằm trong bảng mục 1** (bộ lọc 16 mẫu). Cận ±RTT/2 coordinator log được là cận
  trên an toàn nhưng rộng: slow4g có cận 76–103 ms (vượt ngưỡng cảnh báo 45 ms, log `Warning`) trong khi sai số thật
  ≤ 7,6 ms.
- **Bỏ bias cắt ms**: `ClockPong` chở số thực ms (#8 chọn đổi contract thay vì bù +0,5 ms phía client, câu hỏi mở 5);
  bias trên mạng đối xứng còn −0,9 tới +0,3 ms thay vì luôn −0,3 tới −0,5 ms.

### 6. Joining: vào muộn và vào lại (#13)

`playout-lab.sh <outdir> joining 3`: như mục 5, nhưng v3 (`wan-asym`) chỉ kết nối lúc 15 s khi Room đang phát, v4
(`slow4g`) ngắt kết nối từ 22 s tới 26 s, lỡ lệnh seek lúc 25 s, rồi vào lại bằng token. Cả hai nhập vào bằng đúng
`runJoin` của app (`web/src/lib/sync/joining.ts`). Skew tính riêng giữa người vừa nhập vào và từng người khác, cửa sổ
500 ms, khớp frame theo số in trong hình, tính từ mốc nhập vào.

| | Từ lúc yêu cầu vào tới mốc nhập vào | Cửa sổ đầu (3 lượt) | Về dưới 100 ms | Về dưới 50 ms (giữ 2 s) | Số lần thử |
|---|---|---|---|---|---|
| Vào muộn, preroll 200 ms (`INITIAL_SEEK_LEAD_MS`) | 3,67–3,73 s | 165 / 126 / 163 ms, đi trước | 1,5–2 s | 3–6,5 s | 1 |
| **Vào muộn, preroll 100 ms (`JOIN_SEEK_LEAD_MS`)** | **3,68–3,72 s** | **50 / 50 / 29 ms** | **0,5 s** | **0,5–1 s** | **1** |
| Vào lại sau 4 s mất mạng, lỡ một lệnh seek | 0,19–0,26 s | 33 / 51 / 57 ms | 0,5 s | 0,5–1,5 s | 1 |

Đọc:

- Preroll 200 ms làm người vào muộn đi trước 100–140 ms ở cửa sổ đầu. Lead mà Drift Correction học được lần đầu sau
  play() từ trạng thái dừng ở mọi lượt hub là 80–137 ms (trung vị ~108 ms), nên Joining dùng 100 ms. `INITIAL_SEEK_LEAD_MS`
  cho lệnh resume có lẽ cũng dài quá (câu hỏi mở 7).
- 3,7 s chờ gồm ~2 s cho 8 mẫu clock (`JOIN_MIN_CLOCK_SAMPLES`, nhịp 250 ms trên `wan-asym`), nạp video và 1 s chuẩn bị
  (`JOIN_PREPARE_MS`). Seek luôn xong trước mốc: không lượt nào phải thử lại.
- Vào lại nhanh vì clock đã có mẫu; video trên máy vẫn chạy trong lúc mất mạng nên chỉ lệnh bị lỡ phải bù bằng một lần seek.
- Trong lúc đó 4 Viewer còn lại không nhận lệnh nào: Room không dừng (test `LateJoinNeverPausesOrMovesTheRoom`). Skew ổn
  định của cả phòng p99 38,7 / 56,3 / 48,6 ms.

### Sai số của phép đo và giới hạn lab

- **Lượng tử vsync**: màn 75 Hz, nên Skew giữa hai cửa sổ chỉ nhận bội số của 13,3 ms; lệch thật 10 ms có thể đo thành
  0 hoặc 13,3 ms.
- **Một máy**: mọi Viewer chung một card âm thanh, nên drift audio clock thật giữa các máy không có; lab thay bằng drift
  giả 0,2%. Drift thật giữa hai máy cần hai máy (xem Giới hạn).
- **Lệnh không đi qua mạng**: lịch lệnh truyền cho Viewer qua URL. Lead time của lệnh chỉ cần lớn hơn độ trễ mạng của
  Viewer chậm nhất (Jellyfin: 2 × ping lớn nhất [S5]); lab không đo phần này.
- **Đồng hồ thật**: `timeOrigin + now` giữa các tiến trình Chrome lệch nhau tới ~1 ms [skew-measurement](skew-measurement.md);
  lab hiệu chỉnh từng cửa sổ về `Date.now()`.
- **Headless** chỉ dùng cho clock sync (không render). Mọi số về hình đo bằng cửa sổ thật.

## Tuỳ chọn đưa vào app

| Tuỳ chọn                                 | Mặc định                           | Ai đặt             | Trade-off                                                                       | Khi máy hay mạng không kham nổi      |
| ---------------------------------------- | ---------------------------------- | ------------------ | ------------------------------------------------------------------------------- | ------------------------------------ |
| Bộ lọc clock                             | RTT nhỏ nhất trong 16              | Code               | Trung vị tốt hơn < 0,3 ms trên LAN nhưng kém 2× trên Slow 4G                    | —                                    |
| Nhịp ping                                | 250 ms cho 16 mẫu đầu, sau đó 10 s | Code               | Nhanh: hội tụ nhanh, thêm vài tin nhắn nhỏ                                      | —                                    |
| Drift Correction                         | rate + seek                        | Room (Sync Policy) | Free tắt hẳn (chỉ để đối chứng)                                                 | —                                    |
| Chỉnh rate giữ cao độ (`preservesPitch`) | Bật                                | Code               | Tắt: áp được rate rất nhỏ (chính xác hơn), cao độ đổi tới ±0,5% ở bước nhỏ nhất | Bật lại nếu Viewer nghe nhạc thấy lạ |
| Rate tối đa                              | ±5%                                | Code               | Lớn: hồi phục nhanh, dễ nghe thấy time-stretch                                  | Hạ xuống ±2% nếu tiếng bị méo        |
| Ngưỡng seek                              | 250 ms                             | Code               | Thấp: nhiều cú nhảy; cao: lệch vừa kéo lâu                                      | —                                    |
| Preroll trước play/resume                | Bật                                | Code               | Thêm một cú seek lúc đang dừng                                                  | —                                    |

Không có tuỳ chọn cho người dùng cuối ngoài Sync Policy (đã chốt ở [sync-policy](../product/sync-policy.md)).

## Đề xuất

1. **Clock**: `filteredClockSample` với 16 mẫu; ping 250 ms cho 16 mẫu đầu (~4 s, trong lúc Joining), rồi 10 s. Với
   nhịp 10 s, cửa sổ 16 mẫu dài 160 s; đồng hồ lệch 15 ppm trôi 2,4 ms trong đó (_suy ra_), nhỏ hơn sai số của chính bộ
   lọc trên WAN.
2. **Lệnh**: giữ mốc `Anchor` của ADR 0001. Pause: dừng rồi seek về `positionMs`. Play, resume: preroll tới
   `positionMs + lead` khoảng 1 s trước mốc, rồi `play()` đúng mốc. Seek giữa lúc phát: seek tới vị trí Room tại
   `now + lead`.
3. **Drift Correction**: lệch = trung vị 500 ms của `mediaTime − vị trí Room` theo rVFC; dead zone 15 ms; rate
   `1 − clamp(lệch / 2000 ms, ±5%)` làm tròn bước 0,5%; seek khi ≥ 250 ms; lead học sau mỗi seek với hệ số 0,7.
4. **Tạo Variant**: Remux fMP4 dùng `delay_moov` (không `empty_moov`); Transcode giữ timestamp gốc. Kiểm `start_time`
   bằng ffprobe sau mỗi lần tạo.
5. **Mục tiêu Skew (Client Playback, Media File)**: p50 ≤ 30 ms, p99 cặp xấu nhất ≤ 90 ms, cửa sổ 500 ms. Lý do:
   lab 5 Viewer với mạng trộn (có một Viewer bất đối xứng lệch clock 15 ms và một Viewer Slow 4G) đạt p50 25 ms, p99
   57–87 ms qua 6 lượt cùng cơ chế. Nhóm toàn LAN có sai số clock ≤ 1,4 ms nên kỳ vọng thấp hơn, nhưng chưa đo riêng.
   Thời gian hồi phục dự kiến (về dưới 100 ms): seek 0,5 s, resume 1 s, stall 600 ms 2 s; làm mốc chống regression cho
   [#22](https://github.com/vantai162/Beko/issues/22).

Named constant (giá trị đã trong code):

| Tên                              | Giá trị | Nguồn                                                                      |
| -------------------------------- | ------- | -------------------------------------------------------------------------- |
| `CLOCK_FILTER_SIZE` (`clock.ts`) | 16      | Số đo mục 1: tốt nhất trên WAN và Slow 4G, ngang trung vị trên LAN         |
| `DRIFT_ERROR_WINDOW_MS`          | 500 ms  | _Lựa chọn_: 12 frame ở 24 fps; độ lệch chuẩn của lệch tự đo 2–5 ms (số đo) |
| `DRIFT_DEAD_ZONE_MS`             | 15 ms   | Số đo mục 3: 8 ms không tốt hơn; ≈ 3σ của lệch tự đo                       |
| `DRIFT_SEEK_THRESHOLD_MS`        | 250 ms  | Số đo mục 3: 1000 ms để stall 600 ms kéo hơn 10 s                          |
| `DRIFT_MAX_RATE_DELTA`           | 0,05    | Bậc trung bình của MediaSync [S6]; Jellyfin cho tới 4× [S5]                |
| `DRIFT_CONVERGE_MS`              | 2000 ms | _Lựa chọn_: lệch 100 ms → rate 5%                                          |
| `DRIFT_RATE_STEP`                | 0,005   | > 0,00104, vùng Chrome bỏ qua rate khi giữ cao độ (mục 2, [S1])            |
| `INITIAL_SEEK_LEAD_MS`           | 200 ms  | Số đo: Viewer chậm 200–265 ms sau `play()` và seek                         |
| `SEEK_LEAD_GAIN`                 | 0,7     | _Lựa chọn_: hội tụ trong 2–3 lần seek (số đo mục 3)                        |
| `MAX_SEEK_LEAD_MS`               | 2000 ms | _Lựa chọn_: chặn lead vô lý khi mạng tải video quá chậm                    |

## Câu hỏi còn mở

1. **Drift audio clock thật giữa hai máy** chưa đo (lab một máy). Mặc định: re-sync clock 10 s và Drift Correction
   liên tục, nên drift tới vài trăm ppm vẫn được kéo về. Đo ở [#21](https://github.com/vantai162/Beko/issues/21) với hai
   máy.
2. **Lead của preroll trên Windows, Edge và máy yếu** chưa đo. Mặc định: `INITIAL_SEEK_LEAD_MS` 200 ms rồi học; app nên
   nhớ lead theo máy (localStorage).
3. **Méo âm thanh của WSOLA ở ±5% trên nhạc và giọng nói** cần người nghe; mặc định ±5% như MediaSync, có tuỳ chọn hạ.
4. **`preservesPitch = false`**: audio dời đúng theo rate nhỏ, nhưng `currentTime` chỉ theo đúng ở 1,0005 (lệch ở 1,001
   và 1,002, một lần đo). Mặc định: giữ `preservesPitch = true` với bước ≥ 0,5%; đo lại nhiều lần trước khi dùng
   resample cho rate rất nhỏ.
5. ~~**Bù bias cắt ms của coordinator**~~: đã quyết ở [#8](https://github.com/vantai162/Beko/issues/8): `ClockPong` chở
   số thực ms (mục 5).
6. **Mạng bất đối xứng** cho lệch cố định nửa phần chênh. Mặc định: chấp nhận; Viewer nào có RTT lớn bất thường thì
   telemetry ([#20](https://github.com/vantai162/Beko/issues/20)) ghi lại.
7. **Preroll của lệnh resume**: `INITIAL_SEEK_LEAD_MS` 200 ms dài hơn lead học được (80–137 ms, mục 6). Mặc định: giữ cho
   lệnh, vì Drift Correction học lại sau lần đầu; #9 xem có nên hạ về ~100 ms như Joining.

## Giới hạn và hướng mở rộng

- Drift audio clock giữa các card âm thanh, tai nghe Bluetooth: cần nhiều máy thật.
- Độ trễ màn hình và loa (Perceived Skew): cần photodiode và audio interface, như [skew-measurement](skew-measurement.md).
- Méo nghe được của time-stretch: cần người nghe.

## Story tiếp theo

- [#8](https://github.com/vantai162/Beko/issues/8) Clock chung và lệnh hẹn giờ: dùng `filteredClockSample` (16 mẫu,
  nhịp 250 ms rồi 10 s), `anchorAt` / `positionAtMs`, preroll; AC "sai số clock trong ngưỡng" lấy bảng mục 1 làm mốc.
- [#9](https://github.com/vantai162/Beko/issues/9) Drift Correction: dùng `decideCorrection`, `nextSeekLeadMs` và các
  named constant ở trên; vùng Correcting là khi rate ≠ 1 hoặc đang seek. Khi tab ẩn, rVFC không chạy; đo lệch bằng
  `currentTime` trên ticker của Worker ([hidden-tab-away](hidden-tab-away.md)).
- [#47](https://github.com/vantai162/Beko/issues/47) Phát Media File bằng Client Playback: Remux `delay_moov`, kiểm
  `start_time` của Variant; test lab có một Viewer Transcode (bộ video và lab này dùng lại được).
- [#21](https://github.com/vantai162/Beko/issues/21) Lab nhiều Viewer: dựng trên `playout-lab.sh`; thêm hai máy thật cho
  drift audio clock.
- [#22](https://github.com/vantai162/Beko/issues/22) Thời gian hồi phục: dùng bảng mục 3 làm baseline của Client
  Playback.

## Nguồn

Lab của tài liệu này:

- **[R0]** [`playout-lab.sh`](scripts/playout-lab.sh), [`playout-lab.mjs`](scripts/playout-lab.mjs),
  [`netem-proxy.mjs`](scripts/netem-proxy.mjs), [`playout.html`](../../web/lab/playout.html) +
  [`playoutLab.ts`](../../web/lab/playoutLab.ts); logic thuần [`clock.ts`](../../web/src/lib/clock.ts),
  [`sync/anchor.ts`](../../web/src/lib/sync/anchor.ts), [`sync/driftCorrection.ts`](../../web/src/lib/sync/driftCorrection.ts).

Mã nguồn (link có commit hash):

- **[S1]** Chromium `media/filters/audio_renderer_algorithm.cc`: `kOlaWindowSize = 20 ms`, `kWsolaSearchInterval = 30 ms`
  ([dòng 55–60](https://github.com/chromium/chromium/blob/9dc6183079bc2fd1e6f2bbf2596ff45eda353cb4/media/filters/audio_renderer_algorithm.cc#L55-L60));
  `ChooseBufferMode`: `preservesPitch = false` luôn resample, rate "almost one" thì chép nguyên (`kPassthrough`)
  ([dòng 347–373](https://github.com/chromium/chromium/blob/9dc6183079bc2fd1e6f2bbf2596ff45eda353cb4/media/filters/audio_renderer_algorithm.cc#L347-L373));
  `kPassthrough` đặt `effective_playback_rate_ = 1.0`
  ([dòng 325–335](https://github.com/chromium/chromium/blob/9dc6183079bc2fd1e6f2bbf2596ff45eda353cb4/media/filters/audio_renderer_algorithm.cc#L325-L335)).
- **[S2]** Chromium `media/renderers/renderer_impl.cc`: có audio thì time source là audio renderer, không có mới dùng
  `WallClockTimeSource`
  ([dòng 507–512](https://github.com/chromium/chromium/blob/9dc6183079bc2fd1e6f2bbf2596ff45eda353cb4/media/renderers/renderer_impl.cc#L507-L512)).
- **[S3]** Chromium `html_media_element.h`: `kMinPlaybackRate = 0.0625`, `kMaxPlaybackRate = 16.0`
  ([dòng 130–131](https://github.com/chromium/chromium/blob/9dc6183079bc2fd1e6f2bbf2596ff45eda353cb4/third_party/blink/renderer/core/html/media/html_media_element.h#L130-L131)).
- **[S4]** jellyfin-web `TimeSync.js`: 8 mẫu, ping 1 s × 3 rồi 60 s, chọn mẫu delay nhỏ nhất
  ([dòng 11–14](https://github.com/jellyfin/jellyfin-web/blob/3bd64bb1fa36bbd5c3e1ba7bbffc684d12144ae7/src/plugins/syncPlay/core/timeSync/TimeSync.js#L11-L14),
  [dòng 100–106](https://github.com/jellyfin/jellyfin-web/blob/3bd64bb1fa36bbd5c3e1ba7bbffc684d12144ae7/src/plugins/syncPlay/core/timeSync/TimeSync.js#L100-L106)).
- **[S5]** jellyfin-web `PlaybackCore.js`: SpeedToSync 60–3000 ms, `speed = 1 + diff / 1000`, SkipToSync ≥ 400 ms,
  `enableSyncCorrection` mặc định `false`
  ([dòng 51–69](https://github.com/jellyfin/jellyfin-web/blob/3bd64bb1fa36bbd5c3e1ba7bbffc684d12144ae7/src/plugins/syncPlay/core/PlaybackCore.js#L51-L69),
  [dòng 553–590](https://github.com/jellyfin/jellyfin-web/blob/3bd64bb1fa36bbd5c3e1ba7bbffc684d12144ae7/src/plugins/syncPlay/core/PlaybackCore.js#L553-L590)).
- **[S6]** timingsrc `mediasync.js`: bậc rate theo lệch (> 1 s, > 0,5 s, > 0,1 s, > 25 ms)
  ([dòng 455–485](https://github.com/webtiming/timingsrc/blob/f8241be3e55c085fc7bbc0549362ee5b15034607/v3/test/mediasync/mediasync.js#L455-L485));
  học overshoot của seek, bỏ hiệu chỉnh > 5 s, seek lại trong 1,5 s là thrashing
  ([dòng 289–334](https://github.com/webtiming/timingsrc/blob/f8241be3e55c085fc7bbc0549362ee5b15034607/v3/test/mediasync/mediasync.js#L289-L334));
  `automute` mặc định `false`, khi bật thì tắt tiếng ngoài 0,95–1,05
  ([dòng 146–147](https://github.com/webtiming/timingsrc/blob/f8241be3e55c085fc7bbc0549362ee5b15034607/v3/test/mediasync/mediasync.js#L146-L147),
  [dòng 508–509](https://github.com/webtiming/timingsrc/blob/f8241be3e55c085fc7bbc0549362ee5b15034607/v3/test/mediasync/mediasync.js#L508-L509)).
- **[S7]** .NET `DateTimeOffset.ToUnixTimeMilliseconds` cắt phần lẻ ms
  ([dòng 767–773](https://github.com/dotnet/runtime/blob/77b36d80b56ee9fb0c2f78dcba5067914538c879/src/libraries/System.Private.CoreLib/src/System/DateTimeOffset.cs#L767-L773));
  coordinator dùng nó trong [`RoomHub.ClockPing`](../../server/Beko.Server/Hubs/RoomHub.cs).
- **[S8]** Chrome DevTools `NetworkManager.ts`: preset "Slow 4G" RTT mục tiêu 150 ms, "Fast 4G" 60 ms
  ([dòng 757–781](https://github.com/ChromeDevTools/devtools-frontend/blob/e61db1213aba732865011d44dd8d186a58851d16/front_end/core/sdk/NetworkManager.ts#L757-L781)).

Spec và tài liệu chính thức:

- **[S9]** RFC 5905 (NTPv4): §8 offset θ và delay δ; §10 clock filter 8 mẫu, chọn delay nhỏ nhất.
  <https://www.rfc-editor.org/rfc/rfc5905>
- **[S10]** W3C High Resolution Time: `performance.now()` đơn điệu, `timeOrigin`, làm thô tới 100 µs.
  <https://w3c.github.io/hr-time/>
- **[S11]** WHATWG HTML, media elements: `playbackRate`, `preservesPitch` (mặc định `true`), seek.
  <https://html.spec.whatwg.org/multipage/media.html>
- **[S12]** WICG `requestVideoFrameCallback`: `mediaTime`, `expectedDisplayTime`. <https://wicg.github.io/video-rvfc/>
- **[S13]** FFmpeg formats, muxer `mov/mp4`: `empty_moov`, `delay_moov`, `use_editlist`.
  <https://ffmpeg.org/ffmpeg-formats.html#mov_002c-mp4_002c-ismv>
- **[S14]** W3C Multi-device Timing CG, Timing Object (vị trí là vector, cập nhật online, slew).
  <https://webtiming.github.io/timingobject/>
