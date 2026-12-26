# Ngưỡng ba vùng In sync / Correcting / Lagging và ngưỡng Degrade then Skip

Issue: [#6](https://github.com/vantai162/Beko/issues/6). Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Nền:
[drift-and-resync](drift-and-resync.md) (danh sách 11 điểm cần đo ở mục 7), [client-playback-sync](client-playback-sync.md)
(Drift Correction và lab 5 Viewer), [skew-measurement](skew-measurement.md) (timeline Skew của #20),
[sync-policy](../product/sync-policy.md) mục 1 và 9.

Code: logic thuần có test [`sync/zones.ts`](../../web/src/lib/sync/zones.ts) (ba vùng),
[`sync/degrade.ts`](../../web/src/lib/sync/degrade.ts) (Degrade then Skip); lab
[`playout-lab.sh`](scripts/playout-lab.sh) `zones` / `zones-degraded`; phân tích
[`zone-replay.mjs`](scripts/zone-replay.mjs).

## Câu hỏi

1. Ngưỡng nào chia một Viewer vào In sync, Correcting, Lagging, và làm sao để vùng không nhấp nháy (flapping)?
2. Khi nào Degrade then Skip hạ chất lượng, khi nào nhảy, khi nào lên lại?
3. Ngưỡng có khác theo Delivery Mode không?
4. 11 điểm cần đo của [drift-and-resync](drift-and-resync.md) mục 7 cho ra số gì?

Ngoài phạm vi: nối vùng vào app và hiển thị cho cả phòng ([#9](https://github.com/vantai162/Beko/issues/9)), đổi Variant
thật khi hạ ([#11](https://github.com/vantai162/Beko/issues/11)), vòng điều khiển kín của Server Stream
([#5](https://github.com/vantai162/Beko/issues/5)).

## Tóm tắt kết luận

- **Vùng tính trên lệch của chính Viewer** so với vị trí Room (trung vị 500 ms mà Drift Correction đã đo), cộng một cờ
  "Room đang phát mà video đứng". Không cần số đo mới, không cần coordinator.
- **In sync** khi |lệch| ≤ 30 ms giữ 1 s; **rời In sync** khi |lệch| > 45 ms giữ 500 ms. 45 ms là nửa mục tiêu p99 Skew
  cặp 90 ms của (Client Playback, Media File): hai Viewer cùng In sync thì cặp không vượt mục tiêu. Khoảng 30–45 ms là
  hysteresis.
- **Lagging** khi video đứng ≥ 300 ms lúc Room đang phát, hoặc Correcting quá 5 s mà vẫn chưa về In sync.
- **Không nhấp nháy** trên lab: 27 lượt Viewer không lag mãn tính đổi vùng tổng 104 lần trong 55 s mỗi lượt, gần hết do
  sự kiện có thật (play, đứng hình, resume; sàn ~100 lần). Hạ ngưỡng xuống 20 ms thì 163 lần; bỏ thời gian giữ thì 130 lần.
- **Degrade then Skip hạ** khi trong 20 s có 3 đợt Lagging hoặc tổng 5 s Lagging; chờ 5 s sau mỗi lần đổi mức rồi mới
  xét tiếp; ở mức thấp nhất mà vẫn vậy thì **nhảy**; **lên lại** sau 60 s không Lagging, lên hỏng ngay thì lần sau chờ
  gấp đôi (tối đa 8 phút). Trên lab: phát hiện Viewer lag mãn tính sau 7–12 s, không hạ nhầm ai trong 30 lượt Viewer, và
  bản đã hạ không còn Lagging.
- **Theo Delivery Mode**: Client Playback có số đo. Server Stream **chưa đo được** (media server chưa có WebRTC, #70);
  tạm dùng cùng ngưỡng, trừ hai số suy ra từ cơ chế: thời gian Correcting tối đa 10 s (jitter buffer chỉ đổi ~80 ms/s) và
  chờ sau đổi mức 1 s (đổi layer có frame đầy đủ sau ~0,4 s).
- **11 điểm**: 6 điểm có số đo (3 điểm đo trong issue này), 5 điểm không đo được trên một máy hoặc khi chưa có Server
  Stream, mỗi điểm có lý do và nơi sẽ đo.

## Phương án

### Định nghĩa vùng

| Phương án | Ưu | Nhược |
|---|---|---|
| **A. Vùng = trạng thái của bộ điều khiển** (In sync khi rate = 1, Correcting khi rate ≠ 1 hoặc đang seek; gợi ý cũ của client-playback-sync) | không cần ngưỡng mới | Drift Correction nhích rate gần như liên tục quanh dead zone 15 ms (lệch tự đo p50 4–14 ms), nên chip Correcting bật tắt liên tục mà không ai thấy gì khác |
| **B. Một ngưỡng trên lệch** (rời và về cùng một mức) | đơn giản | nhiễu quanh ngưỡng làm vùng đổi liên tục (sweep: 130 lần ở 45 ms so với 104 khi có hysteresis và thời gian giữ) |
| **C. Hai ngưỡng (hysteresis) + thời gian giữ + đứng hình + hết giờ sửa** (chọn) | vùng phản ánh điều người xem thấy; không nhấp nháy; đúng định nghĩa Lagging của `CONTEXT.md` ("stalled, or Skew stays beyond tolerance even after Drift Correction") | thêm 6 named constant; vùng trễ tối đa 0,5–1 s so với số đo |

Dead zone của vùng (30/45 ms) khác dead zone của bộ điều khiển (15 ms): bộ điều khiển sửa sớm để lệch không lớn lên;
vùng chỉ báo khi lệch đủ lớn để có nghĩa với Skew giữa hai người.

### Ngưỡng hạ của Degrade then Skip

| Phương án | Ưu | Nhược |
|---|---|---|
| **A. Hạ ngay khi Lagging** | phản ứng nhanh nhất | một lần đứng hình tình cờ cũng hạ; trái nguyên tắc "chất lượng tốt nhất là ưu tiên" |
| **B. Đếm đợt Lagging hoặc tổng thời gian Lagging trong cửa sổ trượt** (chọn) | tách lag tạm thời (một đợt) khỏi lag mãn tính (lặp lại); dùng lại vùng đã có | trễ vài giây trước khi hạ |
| **C. Ước lượng băng thông / bộ đệm kiểu ABR** | biết trước khi đứng hình | Client Playback dùng `<video src>` nên không đọc được băng thông từng đoạn; chỉ hợp khi #47 dùng MSE; mỗi Delivery Mode một bộ ước lượng |

Lên lại: **thời gian ổn định cố định** (dễ lên xuống liên tục với máy ở sát ngưỡng) hoặc **thời gian ổn định có
backoff** (chọn: lên hỏng ngay thì lần sau chờ gấp đôi, giống backoff của lần thử lại).

## Số đo

### Môi trường và cách tái hiện

Linux, Chrome 159.0.8154.58, màn 1920×1080 144 Hz, coordinator .NET 10 cùng máy. Lab như
[client-playback-sync](client-playback-sync.md) mục 5 (lệnh qua coordinator thật, Drift Correction rate + seek 250 ms +
preroll, khớp frame theo số in trong hình), mỗi Viewer một loại nhiễu:

| Viewer | Variant | Mạng tới coordinator | Nhiễu |
|---|---|---|---|
| v0 | Direct Play | loopback | không (bấm lệnh) |
| v1 | Remux | lan | đứng hình 3 s lúc 12 s (lag tạm thời, dài) |
| v2 | Transcode VP9 | wan | đồng hồ media nhanh 0,2% (drift) |
| v3 | Transcode H.264 GOP 4 s | wan-asym | đứng hình 600 ms lúc 17 s (lag tạm thời, ngắn) |
| v4 | Direct Play ~900 kbps (`zones`) hoặc Transcode ~470 kbps (`zones-degraded`) | slow4g | tải video giới hạn 650 kbps (DevTools network throttling): lag mãn tính, hoặc đã hạ |

Mỗi Viewer tính vùng trực tiếp bằng `nextZoneState` và ghi số đo thô 10 Hz (`zoneTicks`: lệch trung vị, cờ đứng hình);
`zone-replay.mjs` chạy lại số đo thô qua bộ phân vùng với ngưỡng khác. Kịch bản lệnh như client-playback-sync mục 3: play
từ 2 s lúc 0 s, seek tới 40 s lúc 25 s, pause 35 s, resume 38 s, kết thúc 55 s.

```bash
docs/research/scripts/playout-lab.sh docs/research/scripts/out-zones zones 3
docs/research/scripts/playout-lab.sh docs/research/scripts/out-zones zones-degraded 3
node --experimental-strip-types docs/research/scripts/zone-replay.mjs docs/research/scripts/out-zones/raw-zones-*.json
```

Mỗi lượt khoảng 2 phút, mở 5 cửa sổ Chrome ở mép trên màn hình; đừng che chúng.

### 1. Lệch của từng Viewer lúc ổn định

Lúc ổn định: cách lệnh hoặc nhiễu gần nhất ≥ 5 s, Room đang phát. |lệch| là trung vị 500 ms mà Drift Correction dùng.

| Viewer | p50 (ms), 6 lượt | p99 (ms), 6 lượt |
|---|---|---|
| v0 | 4,3–11,1 | 10,5–26,2 |
| v1 | 3,6–12,7 | 10,4–36,5 |
| v2 (drift 0,2%) | 8,6–14,4 | 21,6–46,8 |
| v3 | 4,0–10,1 | 11,5–57,0 |
| v4 đã hạ (`zones-degraded`) | 8,0–9,3 | 26,6–50,3 |
| v4 lag mãn tính (`zones`) | 6,0–14,0 | 24,8–208 |

Ngưỡng rời In sync 45 ms nằm trên p99 của hầu hết các lượt; vài lượt có p99 tới 57 ms vì một cửa sổ lẻ, thời gian giữ
500 ms lọc được (bảng 3).

### 2. Đứng hình

| Tình huống | Thời lượng từng lần đứng (ms) |
|---|---|
| v1 (đứng 3 s có chủ đích) | 3000 (6/6 lượt) |
| v3 (đứng 600 ms có chủ đích) | 600 (6/6) |
| v4 bản gốc ở 650 kbps (lag mãn tính) | 390–900, cách nhau 1,5–9 s, 9 lần mỗi lượt |
| v4 bản đã hạ ở 650 kbps | 100–200, 0–3 lần mỗi lượt |

Ngưỡng 300 ms tách hai nhóm cuối: đứng vặt khi bản đã hạ vừa sát băng thông không tính là Lagging; mọi lần đứng của lag
thật đều tính. 300 ms cũng trên 200–265 ms Chrome đứng sau mỗi seek ([client-playback-sync](client-playback-sync.md) mục 3).

### 3. Ngưỡng vùng: số lần đổi vùng

Tổng số lần đổi vùng của 27 lượt Viewer không lag mãn tính (v0–v3 ở 6 lượt, v4 đã hạ ở 3 lượt), 55 s mỗi lượt. Sàn do sự
kiện có thật là ~100 lần: mỗi Viewer 2 lần sau play (Correcting rồi về), v1 và v3 thêm 3 lần cho đứng hình, v4 đã hạ thêm
2–4 lần sau seek và resume trên mạng giới hạn.

| Rời / về In sync (ms) | Giữ 0 ms | Giữ 500 ms rời, 1 s về |
|---|---|---|
| 20 / 20 | 290 (một Viewer tới 26) | 163 (13) |
| 20 / 5 | 228 (14) | 138 (9) |
| 30 / 30 | 181 (12) | 120 (9) |
| 30 / 15 | 183 (12) | 123 (9) |
| 45 / 45 | 130 (9) | 104 (7) |
| **45 / 30** | 130 (9) | **104 (7)** |
| 60 / 45 | 106 (7) | 94 (5) |

Trong ngoặc: số lần lớn nhất của một Viewer. 60 ms nhấp nháy ít hơn nhưng hai Viewer cùng lệch 60 ms ngược chiều đã là
120 ms, vượt trần spoil ~100 ms ([skew-targets](../product/skew-targets.md)); chọn 45 / 30 ms, giữ 500 ms / 1 s.

### 4. Vùng theo từng tình huống (ngưỡng đã chọn)

| Tình huống | Chuỗi vùng (6 lượt) |
|---|---|
| Sau play từ trạng thái dừng | Correcting 2,4–3,1 s rồi In sync (mọi Viewer: lệch sau `play()` vượt 45 ms tới khi lead của preroll học xong) |
| Đứng 600 ms (v3) | Lagging 0,7–0,8 s → Correcting 1,3–1,8 s → In sync |
| Đứng 3 s (v1) | Lagging 3,1–3,3 s → Correcting 1,3–1,8 s → In sync |
| Drift 0,2% (v2) | In sync suốt lượt sau lần play |
| Lag mãn tính (v4 bản gốc) | Lagging và Correcting xen nhau từ ~20 s tới hết lượt, 17–21 lần đổi vùng |
| Đã hạ (v4 Transcode) | Không Lagging; Correcting 1,3–4,9 s sau seek và resume |

Đợt Correcting dài nhất khi không lag mãn tính là 4,9 s (sau resume, mạng giới hạn), nên hết giờ sửa đặt 5 s.

### 5. Ngưỡng hạ của Degrade then Skip

Hành động đầu tiên của `nextDegrade` (2 mức: bản gốc, một bản Transcode) trên chuỗi vùng của từng Viewer, 30 lượt
Viewer. Lag mãn tính của v4 bắt đầu ở 19,6–20,8 s.

| Cửa sổ | Số đợt | Tổng Lagging | v4 lag mãn tính hạ lúc (s) | Hạ nhầm |
|---|---|---|---|---|
| 10 / 20 / 30 s | 2 | 3 s | 22,5–27,3 | v1 cả 6 lượt (đứng 3 s) |
| 10 / 20 / 30 s | 2 | 5 s | 22,5–27,3 | không |
| 10 s | 3 | 5 s | 27,3–34,9 | không |
| 20 / 30 s | 3 | 3 s | 27,3–32,3 | v1 cả 6 lượt |
| **20 s** | **3** | **5 s** | **27,3–32,3** | **không** |
| 20 s | 3 | 8 s | 27,3–32,3 | không |
| 10 s | 4 | 5 s | 30,3, hai lượt không hạ | không |
| 20 s | 4 | 5 s | 30,3–34,9 | không |

Cửa sổ 10 s bỏ sót khi cần 4 đợt (các đợt cách nhau tới 9 s); 20 và 30 s cho cùng kết quả. Chọn 3 đợt thay vì 2: nhanh hơn
~5 s không đáng để hai lần đứng tình cờ trong 20 s đã bị hạ. Tổng Lagging 3 s hạ nhầm Viewer đứng một lần 3 s; 5 s thì
không. v4 đã hạ không bị hạ tiếp lần nào (không có đợt Lagging).

### 6. `playbackRate` lớn và âm thanh (điểm 4)

`playout-lab.mjs rate` với rate 0,25–16, 4 s mỗi mức, sine 440 Hz qua `AnalyserNode`:

| `preservesPitch` | Rate | Tốc độ thật | Đỉnh | Mức đỉnh (dBFS) |
|---|---|---|---|---|
| true | 1 | 0,9998 | 440 Hz | −33,7 |
| true | 0,25 / 0,5 / 0,95 / 1,05 / 1,5 / 2 / 4 / 8 / 16 | đúng rate (sai < 0,3%) | 440 Hz | −32,2 |
| false | 0,5 / 2 / 4 | đúng rate | 220 / 880 / 1760 Hz | −33,2 tới −34,0 |

Chrome 159 trên Linux **không tắt tiếng** ở bất kỳ rate nào trong 0,25–16 (khác Gecko, tắt ngoài 0,25–4 theo MDN, xem
drift-and-resync mục 3.1). Khớp với mã Chromium chỉ trả im lặng khi rate = 0 (drift-and-resync [S26]). Drift Correction
dùng tối đa ±5%, xa mọi giới hạn.

### Sai số của phép đo và giới hạn lab

- Lệch tự đo của Viewer là đầu vào của vùng, nên vùng thừa hưởng sai số của nó: lệch clock bất đối xứng (v3 +15 ms cố
  định, client-playback-sync mục 1) làm Viewer đó gần ngưỡng hơn thật. Vùng đo "lệch so với Room", không phải Skew cặp.
- Đứng hình giả bằng `pause()` (v1, v3) và bằng throttling (v4) không giống hệt đứng hình do mạng thật (TCP mất gói,
  Wi-Fi), nhưng cả hai đều là "video không chạy lúc Room phát", đúng thứ bộ phân vùng đọc.
- Một máy: không có drift audio clock thật giữa các máy, nên tình huống "Correcting kéo dài vì drift lớn" chỉ có drift giả
  0,2% (vẫn In sync suốt).
- Replay không đổi được Variant, nên chỉ hành động đầu tiên của Degrade then Skip được kiểm trên dữ liệu thật; các bước
  sau (chờ, nhảy, lên lại, backoff) kiểm bằng unit test.

## 11 điểm cần đo của drift-and-resync

| # | Điểm | Kết quả | Ở đâu |
|---|---|---|---|
| 1 | Độ trôi audio clock giữa các máy | **Không đo được trên một máy** (mọi Viewer chung một card âm thanh). Trên cùng máy: `currentTime` ở rate 1 chạy 1,00004 và 0,9998 so với `performance.now()` (40–200 ppm, gồm sai số phép đo 4 s). Drift giả 0,2% vẫn In sync suốt | client-playback-sync mục 2; bảng 4 ở trên; đo hai máy ở #21 |
| 2 | Độ trôi đồng hồ hệ thống Viewer ↔ server | **Không đo được trên một máy** (cùng đồng hồ). Re-sync 10 s một lần chặn ảnh hưởng: 15 ppm trôi 2,4 ms trong cửa sổ 160 s (suy ra) | client-playback-sync Đề xuất 1; #21 |
| 3 | Độ chính xác clock sync qua SignalR | **Đo**: p99 ≤ 1,4 ms (loopback, LAN), 2,4 ms (WAN), 10,9 ms (Slow 4G); bất đối xứng 40/10 ms lệch cố định 14,6 ms | client-playback-sync mục 1 và 5 |
| 4 | Chrome tắt tiếng ở rate nào; méo WSOLA | **Đo**: không tắt tiếng ở 0,25–16 (mục 6). Méo nghe được ở ±1/2/5% cần người nghe: không đo | mục 6 ở trên; Giới hạn |
| 5 | Tab ẩn: pause, tắt video track, WebRTC | **Đo**: không pause khi có tiếng; tắt video track sau 10 s nếu GOP < 5,5 s; WebRTC không render nhưng vẫn decode | hidden-tab-away |
| 6 | `estimatedPlayoutTimestamp` trong Chrome | **Chưa đo được**: cần media server gửi RTP + Sender Report theo đồng hồ server (#70) | #70, #5 |
| 7 | Chrome khi đổi `jitterBufferTarget` giữa chừng | **Chưa đo được**: cần Server Stream (#70) | #70, #5 |
| 8 | Độ trễ khởi động `play()` và thời gian seek | **Đo**: Chrome đứng 200–265 ms sau `play()` và seek; lead học được 80–137 ms sau play từ dừng; đứng sau seek ≤ 265 ms dùng làm sàn cho ngưỡng đứng hình 300 ms | client-playback-sync mục 3 và 6; mục 2 ở trên |
| 9 | Phục hồi khi đổi mạng | **Đo một phần**: vào lại sau 4 s mất mạng mất 0,19–0,26 s tới mốc nhập vào, cửa sổ đầu ≤ 57 ms. ICE restart của Server Stream chưa đo được (#70) | client-playback-sync mục 6 |
| 10 | Trang Plex, Teleparty, Kodi | **Không đo**: không phải số đo; tài liệu không tải tự động được, giá trị thấp so với Syncplay/Jellyfin/timingsrc đã đọc mã | drift-and-resync mục 7 |
| 11 | Ngưỡng dead zone / rate / seek / vùng cho Beko | **Đo**: dead zone 15 ms, rate ±5%, seek 250 ms (client-playback-sync mục 3); vùng và Degrade then Skip ở tài liệu này | ở trên |

## Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Ai đặt | Trade-off | Khi máy hay mạng không kham nổi |
|---|---|---|---|---|
| Ngưỡng vùng (`*_ZONES`) | 45 / 30 ms, giữ 0,5 / 1 s, đứng 300 ms, sửa tối đa 5 s | Code, theo Delivery Mode | Chặt hơn: báo sớm nhưng nhấp nháy; lỏng hơn: In sync không còn bảo đảm Skew cặp | — |
| Viewer cho phép tạm hạ khi lag | Bật | Viewer (Viewer Settings) | Tắt: giữ chất lượng, lag thì nhảy thẳng (`levels = 1`) | Bật lại nếu nhảy quá nhiều |
| Ngưỡng hạ (`*_DEGRADE`) | 3 đợt hoặc 5 s Lagging trong 20 s | Code, theo Delivery Mode | 2 đợt: hạ sớm hơn ~5 s, dễ hạ nhầm | — |
| Thời gian chờ trước khi lên lại | 60 s, gấp đôi nếu lên hỏng, tối đa 8 phút | Code | Ngắn: về chất lượng cao sớm, dễ lên xuống liên tục | Máy yếu tự ở mức thấp lâu hơn nhờ backoff |

Không thêm tuỳ chọn cho Host: Host không bao giờ ép Viewer lên hay xuống chất lượng (nguyên tắc thường trực).

## Đề xuất

1. Dùng `nextZoneState` trong vòng Drift Correction của app (#9), cùng trung vị 500 ms; tick 100 ms trên ticker của
   Worker ([hidden-tab-away](hidden-tab-away.md)). Báo vùng lên coordinator khi đổi (sự kiện `stateChanged` đã có từ
   #20), không gửi mỗi tick.
2. Đứng hình = Room đang phát, Viewer không đang seek hay Joining, và `video.paused` hoặc `readyState < HAVE_FUTURE_DATA`.
3. Free không có Correcting: không sửa thì không có gì "đang kéo về". Vùng vẫn tính để báo In sync / Lagging.
4. Away và giai đoạn quay lại tab không tính vùng (sync-policy mục 14); Joining cũng không.
5. Degrade then Skip (#11) gọi `nextDegrade` mỗi tick với vùng hiện tại và số mức Viewer cho phép; Wait for All hết hạn
   thì Viewer đó dùng cùng hàm.

Named constant (giá trị đã trong code):

| Tên | Client Playback | Server Stream | Nguồn |
|---|---|---|---|
| `inSyncExitMs` | 45 ms | 45 ms (tạm) | Nửa mục tiêu p99 cặp 90 ms; bảng 1, 3 |
| `inSyncEnterMs` | 30 ms | 30 ms (tạm) | Hysteresis ≥ 3σ lệch tự đo; bảng 3 |
| `leaveDwellMs` | 500 ms | 500 ms (tạm) | Bằng `DRIFT_ERROR_WINDOW_MS`; bảng 3 |
| `settleMs` | 1000 ms | 1000 ms (tạm) | Gấp đôi `leaveDwellMs`; bảng 3 |
| `stallMs` | 300 ms | 300 ms (tạm) | Bảng 2 |
| `correctingTimeoutMs` | 5000 ms | 10 000 ms (suy ra) | Bảng 4; Server Stream: lệch 600 ms ở 80 ms/s ≈ 7,5 s |
| `windowMs` | 20 s | 20 s (tạm) | Bảng 5 |
| `laggingEpisodes` | 3 | 3 (tạm) | Bảng 5 |
| `laggingMs` | 5000 ms | 5000 ms (tạm) | Bảng 5 |
| `settleAfterSwitchMs` | 5000 ms | 1000 ms (suy ra) | Correcting dài nhất 4,9 s (bảng 4); Server Stream: frame đầy đủ đầu tiên sau đổi layer 400–424 ms (hidden-tab-away) |
| `upgradeStableMs` | 60 s | 60 s | _Lựa chọn UX_: 3 cửa sổ |
| `upgradeProbationMs`, `upgradeBackoff`, `maxUpgradeStableMs` | 30 s, ×2, 8 phút | như trái | _Lựa chọn UX_ |

Không cần ADR: ngưỡng là named constant, đổi được bất cứ lúc nào; không đổi contract (vùng đã là `ViewerState` của #20).
Không cập nhật `docs/scenarios.md`: đây không phải cơ chế cho một cặp (Delivery Mode, Source) và không đổi mục tiêu Skew.

## Câu hỏi còn mở

1. **Server Stream chưa có số đo.** Mặc định: ngưỡng tạm ở trên. Đo lại bằng chính `zone-replay.mjs` khi #70 có prototype
   Pion; khi đó lệch của Viewer lấy từ `estimatedPlayoutTimestamp` hoặc rVFC `rtpTimestamp` (#5).
2. **Correcting 2,4–3,1 s sau mỗi lần play** ở mọi Viewer: lệch ngay sau `play()` vượt 45 ms tới khi lead của preroll học
   xong. Mặc định: báo đúng như vậy (cả phòng thấy Correcting một lúc sau play). #9 thử hạ `INITIAL_SEEK_LEAD_MS` về ~100 ms
   (client-playback-sync câu hỏi mở 7) và đo lại chuỗi vùng.
3. **Mức Variant cụ thể khi hạ**: đã trả lời ở [#11](https://github.com/vantai162/Beko/issues/11), xem
   [degrade-then-skip](degrade-then-skip.md). `levels` = số mức server còn cấp được thấp hơn mức Viewer chọn, cộng một.
4. **Lag mãn tính do CPU** (decode không kịp, rớt frame) chưa giả lập; lab chỉ có lag do mạng. Ngưỡng rớt frame thuộc
   [#68](https://github.com/vantai162/Beko/issues/68). Mặc định: rớt frame làm lệch tăng nên vẫn đi qua Correcting rồi
   Lagging theo hết giờ sửa.

## Giới hạn và hướng mở rộng

- Drift audio clock và đồng hồ hệ thống giữa nhiều máy (điểm 1, 2): cần hai máy trở lên (#21).
- Méo nghe được của time-stretch (điểm 4): cần người nghe.
- `estimatedPlayoutTimestamp`, `jitterBufferTarget`, ICE restart (điểm 6, 7, 9): cần Server Stream (#70, #5).

## Story tiếp theo

- [#9](https://github.com/vantai162/Beko/issues/9) Drift Correction và ba vùng: dùng `nextZoneState` và
  `CLIENT_PLAYBACK_ZONES` (đề xuất 1–4); bỏ gợi ý "Correcting khi rate ≠ 1" của client-playback-sync.
- [#11](https://github.com/vantai162/Beko/issues/11) Degrade then Skip: dùng `nextDegrade` và `*_DEGRADE`; đo với
  Variant thật ở [degrade-then-skip](degrade-then-skip.md).
- [#10](https://github.com/vantai162/Beko/issues/10) Wait for All: "người đang lag" là vùng Lagging; hết hạn thì rơi về
  `nextDegrade`.
- [#5](https://github.com/vantai162/Beko/issues/5) / [#70](https://github.com/vantai162/Beko/issues/70): đo ngưỡng Server
  Stream bằng cùng lab và replay.
- [#22](https://github.com/vantai162/Beko/issues/22) Thời gian hồi phục: "về In sync" giờ có định nghĩa bằng code; bảng 4
  là baseline của Client Playback.
