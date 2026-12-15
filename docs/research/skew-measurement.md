# Đo Skew trong app

Issue: [#19](https://github.com/vantai162/Beko/issues/19). Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Vì sao đo
tại lúc frame lên màn hình: [skew-budget](skew-budget.md). Cái gì có mục tiêu Skew:
[skew-targets](../product/skew-targets.md).

Code: thư viện đo [`web/src/lib/skew/`](../../web/src/lib/skew/) (`skew.ts` logic thuần có test, `frameSampler.ts`
nối với `requestVideoFrameCallback`); thí nghiệm [`web/lab/skew.html`](../../web/lab/skew.html) +
[`skewLab.ts`](../../web/lab/skewLab.ts); chạy bằng [`scripts/skew-lab.sh`](scripts/skew-lab.sh).

## Câu hỏi

Đo Skew giữa các Viewer bằng code như thế nào, và chính phép đo sai bao nhiêu? Mở khoá
[#20](https://github.com/vantai162/Beko/issues/20) (telemetry), [#21](https://github.com/vantai162/Beko/issues/21)
(lab nhiều Viewer) và mọi số Skew của dự án ([#4](https://github.com/vantai162/Beko/issues/4),
[#5](https://github.com/vantai162/Beko/issues/5), [#81](https://github.com/vantai162/Beko/issues/81)).

## Tóm tắt kết luận

- **Định nghĩa đo được**: Skew của Viewer B so với Viewer A = lúc B hiện một frame − lúc A hiện **chính frame đó**,
  cả hai thời điểm quy về đồng hồ server (UTC epoch ms). Dương: B chậm hơn.
- **Lúc hiện frame** lấy từ `requestVideoFrameCallback` (rVFC): `expectedDisplayTime` là lúc trình duyệt dự kiến
  frame hiện lên [S1]. **"Cùng một frame"** nhận diện bằng `mediaTime` (PTS) với Client Playback, bằng
  `rtpTimestamp` với Server Stream [S1].
- **Phép đo không lệch**: thí nghiệm trễ cố ý 1 tới 12 frame (17 tới 500 ms) trên Chrome 156, màn 144 Hz, cho sai số
  trung bình trong khoảng ±1 ms ở cả 24, 30, 60 fps (khớp từng frame), ±3,7 ms khi lấy mẫu thưa 10 Hz.
- **Từng mẫu thì nhiễu**: p99 sai số từng frame 16 tới 67 ms, lớn hơn nhiều một chu kỳ vsync (6,9 ms). Vì vậy **Skew
  phải báo theo cửa sổ** (trung bình hoặc trung vị của nhiều mẫu), không theo từng frame.
- **Sai số đồng hồ cộng thẳng vào**: mỗi Viewer lệch offset tối đa RTT/2 (*suy ra* từ RFC 5905 [S3]); trên LAN RTT vài
  ms nên cỡ 1 ms. Thêm tới ~1 ms nếu trộn `Date.now()` với `performance.timeOrigin + performance.now()` (đo được).
- **Không đo được bằng code**: âm thanh (không API nào cho lúc âm thanh của `<video>` ra loa [S5]); YouTube chỉ có
  `getCurrentTime()` [S4], đo thô; độ trễ màn hình và loa (cần phần cứng, ngoài phạm vi).
- Không cần ADR: thư viện đo đổi được bất cứ lúc nào, không ràng buộc service khác.

## Phương án

### A. rVFC, khớp từng frame (dùng cho lab và phân tích offline)

Mỗi Viewer ghi `(mediaTime, expectedDisplayTime)` cho **mọi** frame; ghép hai Viewer theo `mediaTime` trùng nhau
(`matchedFrameSkewMs`).

- **Ưu**: không nội suy; mỗi cặp là một số đo trực tiếp.
- **Nhược**: dữ liệu theo fps (24 tới 60 mẫu/s/Viewer); rVFC có thể bỏ callback ("might not get a callback for every
  frame" [S1]), nên chỉ ghép được những frame cả hai bên cùng được báo. Ở 60 fps trên 144 Hz, khoảng 35% frame không
  có callback (số đo).

### B. rVFC, lấy mẫu thưa rồi nội suy (chọn cho app, #20)

Mỗi Viewer chỉ gửi một mẫu mỗi `SKEW_SAMPLE_INTERVAL_MS` (`sampleEvery`); bên phân tích giữ dày Viewer tham chiếu hoặc
nội suy tuyến tính giữa hai mẫu kề nhau của nó (`interpolatedSkewMs`), không nội suy qua khoảng hở lớn hơn
`MAX_INTERPOLATION_GAP_MS`.

- **Ưu**: lưu lượng cố định, không theo fps; sai số trung bình gần bằng phương án A (số đo).
- **Nhược**: nội suy giả định tốc độ phát đều giữa hai mẫu; lúc seek hay đổi tốc độ phát thì cắt cửa sổ.

### C. Đọc `currentTime` / `getCurrentTime()` theo chu kỳ

So vị trí phát với đồng hồ server mỗi lần đọc.

- **Ưu**: chạy được ở mọi nơi, kể cả YouTube iframe, nơi chỉ có `getCurrentTime()` [S4].
- **Nhược**: không biết frame nào đang **hiện**: `currentTime` là vị trí phát, không gắn với lúc frame lên màn hình
  (rVFC sinh ra để giải quyết đúng điều này [S1]); YouTube không công bố độ chính xác của `getCurrentTime()` [S4], đi qua
  `postMessage` nên có thêm độ trễ chưa biết. Chỉ dùng khi không có rVFC.

### D. Phần cứng (photodiode, audio interface)

Đo ánh sáng hoặc tiếng ở đầu ra thật. Chính xác nhất, gồm cả độ trễ màn hình và loa, nhưng **ngoài phạm vi** issue này.
Xem "Giới hạn và hướng mở rộng".

### So sánh

| | A. khớp frame | B. thưa + nội suy | C. `currentTime` | D. phần cứng |
|---|---|---|---|---|
| Sai số trung bình (số đo) | ≤ 1 ms | ≤ 3,7 ms | chưa đo | không đo |
| Mẫu/s mỗi Viewer | 24 tới 60 | 10 | tuỳ chọn | - |
| Cần rVFC | có | có | không | không |
| Gồm độ trễ màn hình, loa | không | không | không | có |

## Đo được gì, theo (Delivery Mode, Source)

| Delivery Mode | Source | "Cùng một frame" | Đo được | Không đo được |
|---|---|---|---|---|
| Client Playback | Media File | `mediaTime` (PTS) [S1] | Skew hình theo cửa sổ, sai số như mục Số đo | Âm thanh; độ trễ màn hình |
| Client Playback | External URL (YouTube) | không có | Chỉ thô: `getCurrentTime()` so với đồng hồ server (phương án C) | Lúc hiện frame; độ chính xác chưa biết, để [#81](https://github.com/vantai162/Beko/issues/81) đo |
| Client Playback | External URL (file video trực tiếp) | `mediaTime` | Như Media File, vì phát bằng `<video>` | Như Media File |
| Server Stream | Media File | `rtpTimestamp` [S1] | Skew hình; cùng frame khớp được giữa các Variant nếu RTP timestamp suy từ PTS ([sfu-anatomy](sfu-anatomy.md), phương án C) | Chưa đo: media server chưa có WebRTC, để [#5](https://github.com/vantai162/Beko/issues/5) |
| Server Stream | Virtual Browser, Host Screen | `rtpTimestamp` | Như trên; nguồn không có PTS nên `rtpTimestamp` đánh từ lúc chụp | Như trên |

Với WebRTC, `mediaTime` có thể không có nghĩa; `rtpTimestamp`, `receiveTime`, `captureTime` là các trường SHOULD có
cho video từ WebRTC [S1]. `frameSampler.ts` hiện đọc `mediaTime`; thêm `rtpTimestamp` khi làm #5.

**Âm thanh**: không đo được bằng code. `AudioContext.getOutputTimestamp()` và `outputLatency` chỉ áp cho âm thanh đi qua
Web Audio, và `outputLatency` là ước lượng có thể thay đổi [S5]; `<video>` không có API nào báo lúc âm thanh của nó ra
loa. Beko giả định trình duyệt giữ khớp tiếng–hình trong một phần tử, nên Skew âm thanh ≈ Skew hình cộng độ trễ thiết
bị âm thanh (thứ chỉ đo được bằng phần cứng, xem [skew-budget](skew-budget.md) mục 4).

## Sai số của phép đo

Skew đo được = Skew thật + các sai số sau.

1. **Lúc hiện frame là dự kiến, không phải lúc photon ra**: `expectedDisplayTime` là ước lượng của trình duyệt [S1],
   rVFC không có đảm bảo thời gian chặt [S1]. Hai máy khác màn hình thì phần trễ màn hình không triệt tiêu; chỉ phần
   cứng đo được (ngoài phạm vi).
2. **Nhịp hiện frame của trình duyệt**: số đo cho thấy từng frame lệch tới vài chục ms so với Skew đặt, trung bình
   vẫn ≈ 0. Đây có thể là lệch hiện frame **thật** của Chrome (frame hiện sớm hoặc muộn một vài vsync) chứ không chỉ là
   lỗi đo; thí nghiệm không tách được hai thứ này. Hệ quả cho app như nhau: báo theo cửa sổ.
3. **Sai số clock offset**: offset ước lượng theo công thức NTP θ = ½[(T2−T1)+(T3−T4)], RTT δ = (T4−T1)−(T3−T2)
   [S3 mục 8]; khoảng đúng của offset là θ ± λ với λ chứa δ/2 [S3 mục 10, 11.2.1]. Từ đó *suy ra* mỗi Viewer sai tối
   đa RTT/2 (khi đường đi và về lệch nhau hoàn toàn), và Skew giữa hai Viewer sai tối đa RTT_A/2 + RTT_B/2. Trình
   duyệt ↔ coordinator trên máy dev đo RTT 2 ms (`scripts/dev-smoke.sh`, #31), nên cỡ ±1 ms mỗi bên. Chọn mẫu có RTT
   nhỏ nhất làm sai số này nhỏ hơn; việc của [#8](https://github.com/vantai162/Beko/issues/8).
4. **Hai đồng hồ trong trình duyệt**: rVFC trả thời điểm theo `performance.now()` (đồng hồ đơn điệu, không bị chỉnh giờ
   hệ thống [S2]); `performance.timeOrigin + now` có thể khác `Date.now()` [S2] và có thể trôi [S2 mục 11.2]. Đo được
   chênh nhau 0,1 tới 0,9 ms (p50), lớn nhất 1,1 ms. `web/src/lib/clock.ts` hiện đo offset bằng `Date.now()` trong khi
   `frameSampler.ts` quy đổi từ `performance`; #8 nên đo offset bằng cùng miền `performance.timeOrigin + now`.
5. **Độ phân giải đồng hồ**: `performance.now()` bị làm thô tới tối đa 100 µs, 5 µs nếu cross-origin isolated [S2].
   Nhỏ hơn mọi sai số trên.

Tổng giữa hai máy (*suy ra*, chưa đo): Skew theo cửa sổ sai cỡ ±(1 + RTT_A/2 + RTT_B/2 + 1) ms, cộng phần trễ màn hình
không đo được.

## Số đo

### Thí nghiệm

Không thể có hai máy biết trước Skew thật, nên thí nghiệm đặt hai `<video>` cùng một file trong **một trang**: cùng
đồng hồ, cùng màn hình, sai số clock = 0. Viewer "trễ" seek lùi đúng N frame so với reference rồi cả hai `play()` trong
cùng một task. Sai số của phép đo = Skew đo được − N × thời lượng frame. Trễ tính bằng frame (không phải ms) vì Chrome
hiện từ đầu một frame, nên chỉ trễ nguyên frame mới biết chính xác giá trị thật; cả hai seek vào giữa frame để cùng
phần lẻ.

- Video: `testsrc2` 320×180, H.264, GOP 1 s, 60 s, tạo bằng ffmpeg trong script.
- Mỗi cặp: seek tới 2 s, phát 2 s khởi động (bỏ), đo 10 s. Trễ 0, 1, 2, 3, 6, 12 frame.
- "Thưa": lấy một mẫu mỗi 100 ms từ Viewer trễ, nội suy reference.
- Máy: Ubuntu 26.04, Chrome 156 (cửa sổ hiện trên màn hình), màn 144 Hz (vsync đo được 6,9 ms).

Chạy lại:

```bash
docs/research/scripts/skew-lab.sh /tmp/skew-lab headless 10
```

Chế độ headless chạy được trong CI nhưng **không đại diện** (xem dưới). Số trong bảng lấy bằng cách mở trang lab trong
một cửa sổ Chrome đang hiện trên màn hình (cửa sổ bị che hoặc ở nền thì Chrome ngừng báo frame xen kẽ, kể cả với các
cờ tắt throttling, nên chế độ `headed` của script không ổn định trên máy đo):

```bash
docs/research/scripts/skew-lab.sh /tmp/skew-lab headless 1   # chỉ để tạo video thử
cd web && npx vite --port 5199
# mở http://localhost:5199/lab/skew.html?video=/lab/media/testsrc-24fps.mp4&fps=24&durationS=10, chờ JSON hiện ra
```

### Kết quả (sai số = đo − đặt, ms)

Cột: trễ đặt (frame, ms) · số frame của Viewer trễ · frame không có callback · khớp frame: trung bình, p50, p99,
|lớn nhất| · thưa 10 Hz: số mẫu, trung bình, p99, |lớn nhất|.

**24 fps** (frame 41,7 ms):

| Trễ | Frame | Bỏ | TB | p50 | p99 | Max | Mẫu thưa | TB | p99 | Max |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 239 | 2 | 0,00 | 0,00 | 0,00 | 0,00 | 81 | 0,00 | 0,00 | 0,00 |
| 1 · 41,7 | 235 | 8 | 0,78 | −2,17 | 37,83 | 47,73 | 81 | 3,72 | 43,13 | 47,73 |
| 2 · 83,3 | 241 | 0 | −0,21 | −5,33 | 45,37 | 53,17 | 82 | 1,09 | 42,97 | 45,37 |
| 3 · 125 | 233 | 12 | 0,50 | −0,70 | 47,90 | 76,50 | 80 | −0,20 | 47,90 | 76,50 |
| 6 · 250 | 239 | 4 | 0,35 | −3,00 | 59,30 | 72,20 | 80 | 0,05 | 58,70 | 72,20 |
| 12 · 500 | 237 | 4 | 0,99 | −0,60 | 67,20 | 77,80 | 78 | −0,14 | 67,20 | 67,40 |

**30 fps** (frame 33,3 ms):

| Trễ | Frame | Bỏ | TB | p50 | p99 | Max | Mẫu thưa | TB | p99 | Max |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 301 | 0 | 0,00 | 0,00 | 0,00 | 0,00 | 87 | 0,00 | 0,00 | 0,00 |
| 1 · 33,3 | 299 | 4 | 0,13 | 1,17 | 15,77 | 19,57 | 83 | 1,87 | 15,27 | 17,27 |
| 2 · 66,7 | 301 | 0 | 0,01 | −2,07 | 17,53 | 22,93 | 84 | 1,36 | 18,13 | 22,93 |
| 3 · 100 | 300 | 0 | −0,03 | 0,00 | 21,80 | 28,60 | 84 | 1,71 | 15,80 | 23,00 |
| 6 · 200 | 300 | 0 | −0,04 | 0,20 | 34,20 | 36,90 | 84 | 2,03 | 27,50 | 34,20 |
| 12 · 400 | 299 | 2 | 0,67 | 0,60 | 32,90 | 40,30 | 81 | 0,74 | 28,30 | 36,10 |

**60 fps** (frame 16,7 ms):

| Trễ | Frame | Bỏ | TB | p50 | p99 | Max | Mẫu thưa | TB | p99 | Max |
|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 519 | 186 | 0,00 | 0,00 | 0,00 | 0,00 | 89 | 0,17 | 3,85 | 6,65 |
| 1 · 16,7 | 503 | 194 | 0,93 | −2,67 | 18,43 | 19,83 | 90 | 1,44 | 19,63 | 19,83 |
| 2 · 33,3 | 505 | 175 | 0,10 | 1,17 | 17,97 | 19,87 | 89 | 0,14 | 18,67 | 19,27 |
| 3 · 50 | 508 | 175 | 0,37 | −0,90 | 22,50 | 31,30 | 88 | 1,12 | 26,10 | 31,30 |
| 6 · 100 | 506 | 178 | 0,26 | −1,30 | 23,30 | 29,30 | 88 | 1,62 | 20,60 | 23,90 |
| 12 · 200 | 514 | 191 | 0,27 | 0,00 | 25,80 | 32,80 | 87 | 0,56 | 25,80 | 28,75 |

Đo kèm trong cùng các lượt:

- `expectedDisplayTime − presentationTime` p50: 12,9 tới 13,4 ms (≈ 2 vsync ở 144 Hz). Dùng `expectedDisplayTime` vì
  gần lúc hiện hơn; hai Viewer khác máy có thể khác phần này.
- `performance.timeOrigin + now − Date.now()`: p50 0,1 tới 0,9 ms, lớn nhất 1,1 ms.

### Đọc kết quả

- **Không lệch**: trung bình sai số khớp frame trong ±1 ms ở mọi fps và mọi độ trễ; lấy mẫu thưa trong ±3,7 ms. Trễ
  0 cho đúng 0: hai phần tử cùng timeline hiện cùng frame ở cùng vsync.
- **Nhiễu từng mẫu lớn**: p99 tới 67 ms ở 24 fps, khoảng 16 tới 34 ms ở 30 và 60 fps; tăng theo độ trễ. Vượt xa một
  vsync (6,9 ms), nên không phải do lượng tử vsync. Hệ quả: một mẫu đơn lẻ không nói được Skew đang là 0 hay 60 ms; cần
  trung bình nhiều mẫu.
- **rVFC bỏ callback**: ở 60 fps trên 144 Hz khoảng 35% frame không được báo (144/60 không nguyên); 24 và 30 fps gần
  như đủ. Khớp frame vẫn dùng được trên phần còn lại.
- **Headless không dùng được để đo**: cùng thí nghiệm ở `--headless=new` cho vsync 16,7 ms, 30 tới 50 frame bỏ mỗi lượt
  5 s, `expectedDisplayTime − presentationTime` 33 ms, và sai số có lượt lệch cả chục ms. CI chỉ chạy unit test của
  `skew.ts`, không chạy lab.

### Chi phí

Một callback rVFC mỗi frame được hiện (≤ fps), mỗi lần ghi một object nhỏ; không đo CPU riêng vì quá nhỏ so với giải
mã video. Gửi lên server ở 10 Hz: 5 Viewer × 10 mẫu/s = 50 bản tin/s mỗi Room (*suy ra*); mỗi mẫu hai số. Khớp với ước
lượng lưu `telemetry` ở [state-persistence](state-persistence.md).

## Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Ai đặt | Trade-off |
|---|---|---|---|
| Phương án đo | B (thưa + nội suy) | Code | A chính xác hơn chút, gửi nhiều gấp 2,4 tới 6 lần |
| `SKEW_SAMPLE_INTERVAL_MS` | 100 ms | Code | Ngắn: cửa sổ đủ mẫu nhanh hơn, gửi nhiều hơn; dài: ít tải, cửa sổ phải dài hơn |
| Cửa sổ báo Skew | 500 ms, trung bình (#20 chốt, xem "Độ dài cửa sổ") | Code | Ngắn: phản ứng nhanh, nhiễu hơn; dài: che mất lệch ngắn sau lệnh |
| Bật telemetry | Bật | Instance (env) | Máy yếu: tắt hoặc giãn chu kỳ; rVFC vẫn chạy vì Drift Correction cần |

Không có tuỳ chọn cho người dùng cuối.

## Đề xuất

- Dùng **phương án B** trong app, A trong lab. Thư viện đã có: `startFrameSampler` (ghi mẫu),
  `sampleEvery`, `interpolatedSkewMs`, `matchedFrameSkewMs`, `summarize`.
- Báo Skew theo cửa sổ (trung bình, kèm p50 và p99 của cửa sổ), không theo từng frame.
- Mọi thời điểm quy về đồng hồ server bằng `performanceToEpochMs(p, offset)`; offset đo trong cùng miền `performance`.
- Với YouTube, đo thô bằng `getCurrentTime()` và ghi rõ trên telemetry là "thô".

Named constant:

| Tên | Giá trị | Nguồn |
|---|---|---|
| `MAX_INTERPOLATION_GAP_MS` (`skew.ts`) | 250 ms | *Lựa chọn*: 2,5 chu kỳ lấy mẫu; cho phép mất một mẫu, không nội suy qua lúc tua hay đứng hình |
| `SKEW_SAMPLE_INTERVAL_MS` (`web/src/lib/skew/telemetry.ts`) | 100 ms | *Lựa chọn*: 10 mẫu/s, sai số trung bình ≤ 3,7 ms (số đo); cùng ước lượng ở [state-persistence](state-persistence.md) |
| `FRAME_TIMING_BATCH_MS` (`telemetry.ts`) | 1000 ms | *Lựa chọn*: gửi lô mỗi giây, 5 bản tin/s mỗi Room thay vì 50 |
| `Skew.SkewWindowMs` (coordinator) | 500 ms | Cùng cửa sổ với mục tiêu Skew của #4; sai số so với Skew thật ≤ 16,3 ms p99 lúc ổn định (mục "Độ dài cửa sổ") |
| `Skew.MinSamplesPerPairWindow` | 3 | *Lựa chọn*: dưới 3 mẫu (mất ≥ 2/5 mẫu trong 500 ms) thì bỏ cặp đó khỏi cửa sổ thay vì báo số nhiễu |
| `TelemetryService.SkewWindowLatenessMs` | 4000 ms | `MaxCommandLeadMs` (3 s) + một lô (1 s): chờ đủ mẫu của mọi Viewer trước khi tính cửa sổ |

Không cập nhật `docs/scenarios.md`: đây là phương pháp đo, không phải cơ chế cho một cặp (Delivery Mode, Source).

## Độ dài cửa sổ (#20)

Đo bằng lab hub (`playout-lab.sh <outdir> hub 3`): 5 Viewer Chrome thật trên một máy, lệnh qua coordinator thật, mỗi
Viewer gửi telemetry như app. `telemetry-vs-lab.mjs` so Skew của cặp xấu nhất mà telemetry đo (mẫu 10 Hz, giờ server
đã sync, nội suy theo `mediaTime`) với Skew thật của lab (mọi frame, giờ thật, nhận frame theo số in trong hình), trên
cùng cửa sổ. "Ổn định": cửa sổ nằm trọn sau lệnh hoặc stall gần nhất ≥ 5 s và Room đang phát.

| Cửa sổ | Số cửa sổ ổn định (3 lượt) | \|telemetry − thật\| p50 | p99 | Lệch trung bình theo lượt |
|---|---|---|---|---|
| 500 ms | 60 / 60 / 60 | 7,0 / 5,7 / 11,5 ms | 15,1 / 15,7 / 16,3 ms | +4,9 / +1,0 / −5,0 ms |
| 1 s | 28 / 28 / 28 | 7,0 / 3,5 / 8,9 ms | 14,2 / 16,1 / 16,1 ms | +5,4 / −0,1 / −5,0 ms |
| 2 s | 12 / 12 / 12 | 7,4 / 4,1 / 11,9 ms | 13,9 / 13,3 / 16,1 ms | +6,3 / +1,8 / −4,9 ms |
| 5 s | 3 / 4 / 3 | 3,3 / 1,6 / 9,6 ms | 7,9 / 3,2 / 14,3 ms | +3,6 / +1,4 / −9,6 ms |

Đọc:

- Kéo dài cửa sổ không làm sai số nhỏ đi đáng kể (500 ms và 2 s cùng ~16 ms p99). Phần lớn sai số là lệch cố định
  theo lượt (+4,9, +1,0, −5,0 ms), tức sai số clock sync của từng Viewer, không phải nhiễu lấy mẫu mà trung bình dài
  hơn khử được. Nó nằm trong sai số clock của #4 (≤ 45 ms).
- Vì vậy chọn **500 ms**: cùng cửa sổ với mục tiêu Skew của #4, thấy được lệch ngắn sau lệnh, sai số ≤ 16,3 ms p99,
  nhỏ so với mục tiêu p99 90 ms. Báo cáo dài hơn (p50/p99 cả buổi) lấy từ phân bố các cửa sổ 500 ms.
- Ngay sau seek hoặc stall, hai cách đo khác nhau tới hàng trăm ms: `mediaTime` báo vị trí mới trước khi hình đổi
  hẳn. Cửa sổ đó telemetry vẫn ghi (là lệch thật Viewer thấy, chỉ kém chính xác); timeline có sự kiện `command` để
  tách khi phân tích.
- Coordinator tính trong lúc phát và `skew-report.sh` tính lại từ timeline cho cùng kết quả (103/103 cửa sổ, cùng
  p50 và p99): báo cáo offline tái lập được.

## Câu hỏi còn mở

1. ~~Cửa sổ dài bao nhiêu thì đủ?~~ Trả lời ở "Độ dài cửa sổ": 500 ms.
2. **Nhiễu từng frame là thật hay lỗi đo?** Thí nghiệm một trang không tách được. Không đổi cách báo; chỉ phần cứng
   (photodiode) trả lời được.
3. **Hai máy khác nhau**: sai số clock và trễ hiện khác nhau chưa đo; [#21](https://github.com/vantai162/Beko/issues/21)
   chạy lab nhiều trình duyệt với clock sync thật.
4. **Edge**: chỉ đo trên Chrome; Edge cùng engine, hỗ trợ rVFC từ cùng phiên bản [S6]. Mặc định coi như Chrome.

## Giới hạn và hướng mở rộng

Không đo được bằng code: độ trễ màn hình (từ `expectedDisplayTime` tới photon), độ trễ âm thanh ra loa, Bluetooth. Cần
photodiode và audio interface; ngoài phạm vi.

## Story tiếp theo

- [#20](https://github.com/vantai162/Beko/issues/20) Skew telemetry: gửi mẫu 10 Hz (`sampleEvery`) lên coordinator,
  lưu bảng `telemetry`, tính Skew theo cửa sổ bằng `interpolatedSkewMs` + `summarize`; trả lời câu hỏi mở 1.
- [#8](https://github.com/vantai162/Beko/issues/8) Clock chung: đo offset trong miền `performance.timeOrigin + now`,
  chọn mẫu RTT nhỏ nhất.
- [#4](https://github.com/vantai162/Beko/issues/4) Client Playback: dùng thư viện này để báo Skew của Drift Correction.
- [#5](https://github.com/vantai162/Beko/issues/5) Server Stream: thêm `rtpTimestamp` vào `frameSampler.ts`, kiểm cùng
  frame khớp được giữa các Variant.
- [#81](https://github.com/vantai162/Beko/issues/81) YouTube: đo độ chính xác của `getCurrentTime()` so với rVFC trên
  cùng nội dung nếu có thể; nếu không, ghi telemetry là "thô".
- [#21](https://github.com/vantai162/Beko/issues/21) Lab nhiều Viewer: chạy `web/lab` trên nhiều trình duyệt hoặc máy
  với clock sync thật (câu hỏi mở 3).

## Nguồn

- [S1] WICG. *HTMLVideoElement.requestVideoFrameCallback()*. Draft Community Group Report.
  <https://wicg.github.io/video-rvfc/> (`VideoFrameCallbackMetadata`: `presentationTime`, `expectedDisplayTime`,
  `mediaTime`, `presentedFrames`, `rtpTimestamp`).
- [S2] W3C. *High Resolution Time*. <https://w3c.github.io/hr-time/> (coarsen time; monotonic clock; `timeOrigin`;
  mục 11.2 clock drift).
- [S3] Mills D. et al. *RFC 5905: Network Time Protocol Version 4*. <https://www.rfc-editor.org/rfc/rfc5905> (mục 8,
  10, 11.2.1).
- [S4] Google. *YouTube IFrame Player API Reference*, `getCurrentTime()`.
  <https://developers.google.com/youtube/iframe_api_reference>
- [S5] W3C. *Web Audio API*, `getOutputTimestamp()`, `outputLatency`. <https://webaudio.github.io/web-audio-api/>
- [S6] caniuse. *HTMLVideoElement.requestVideoFrameCallback*.
  <https://caniuse.com/mdn-api_htmlvideoelement_requestvideoframecallback>
