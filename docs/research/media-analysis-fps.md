# Media Analysis: fps thật, VFR, telecine

> Research cho [#53](https://github.com/vantai162/Beko/issues/53) (Epic [#49](https://github.com/vantai162/Beko/issues/49)). Mở khoá #55.
> Số đo tái hiện bằng [`scripts/fps-detection.mjs`](scripts/fps-detection.mjs) trên bộ file test #50 (`[F1]`–`[F3]` ở §4, nguồn ở §11).

## 1. Câu hỏi

Phát hiện fps thật của nội dung (CFR, VFR, telecine, container khai sai) như thế nào? Và Media Analysis phải cảnh báo gì về chi phí phát?

Ràng buộc nghiệp vụ ([quality.md](../product/quality.md) mục 12, 13): fps "gốc" là fps **thật** của nội dung, không phải con số file tự khai; Host được báo trước những gì sẽ nặng.

## 2. Tóm tắt kết luận

1. **Không cách nào một mình đúng cả bốn trường hợp.** Đo trên 14 file có đáp án biết trước: metadata container đúng **13/14 (93%)**, phân tích PTS từng frame đúng **13/14 (93%)**, `idet`/`pullup` đúng **1/14 (7%)** `[F1]`–`[F3]`.
2. **Metadata container sai đúng ở file telecine**: nó khai 29.97 và `field_order=progressive`, trong khi nội dung thật là 23.976 với 2:3 pulldown `[F1]`. Đây chính là trường hợp `quality.md` mục 12 nói tới ("container khai sai").
3. **Chỉ `idet` bắt được telecine** `[F3]`: 71 frame TFF trên 90 frame ở file telecine, so với 0 TFF ở mọi file progressive. `pullup` bỏ 26/90 frame (28.9%) ở file này nhưng chỉ bỏ 2/72 (2.8%) ở file CFR.
4. **`vfrdet` không dùng trực tiếp được**: nó báo VFR cho cả file CFR vì timebase MKV 1/1000 làm khoảng PTS xen kẽ 41/42 ms `[F2]`. Phải lọc theo ngưỡng tương đối mới có nghĩa.
5. **Đề xuất: chạy theo tầng, rẻ trước, đắt sau** (§5). Metadata + PTS cho mọi file; `idet`/`pullup` chỉ khi metadata nghi ngờ interlace hoặc fps khai không nguyên thuỷ. Chi phí `idet` là phần lớn thời gian đo (6.2 s cho file anime 52 s) `[F1]`.
6. **PTS cho fps chính xác tới ~0.002 fps trên MKV** (timebase 1/1000), đủ phân biệt 23.976 với 24 nhưng không đủ để phân biệt 23.976 với 23.978 `[F1]`.

## 3. Phạm vi

**Trong phạm vi:** thuật toán dò fps thật, VFR, telecine, interlace; tỉ lệ đúng và thời gian chạy trên bộ file #50; danh sách cảnh báo chi phí.

**Ngoài phạm vi:** giao diện hiện kết quả cho Host (#55); HDR và track phụ đề (đã có ở [playback-method.md](playback-method.md) và các research khác); đo Skew khi phát file VFR/telecine (#68).

## 4. Số đo

Môi trường `[M0]`: Windows 11, Intel Core i9-12900H, 20 luồng logic, FFmpeg 9.1 (gyan.dev), Node 22.20.

Tái hiện: `bash scripts/test-media.sh` (bộ file #50), rồi `node docs/research/scripts/fps-detection.mjs`. Mỗi phép chạy **một lần**; thời gian là tổng của cả ba cách trên một file. Sai số chính của phép đo là làm tròn timebase (±1 ms mỗi mốc PTS) và nhiệt độ CPU; tỉ lệ đúng là số nguyên nên không có sai số.

Ba cách đo:

- **A. Metadata** `[F1]`: `ffprobe` đọc `r_frame_rate`, `avg_frame_rate`, `field_order`; coi là VFR khi `avg < r × 0.95` (đúng tiêu chí đáp án #50 dùng).
- **B. PTS từng frame** `[F2]`: đọc toàn bộ `pts_time`, tính khoảng cách; VFR khi hơn 5% khoảng cách lệch quá 10% so với trung vị; fps = `(n-1) / (pts cuối − pts đầu)`.
- **C. `idet` + `pullup`** `[F3]`: đếm frame có field lặp; telecine khi tỉ lệ (TFF+BFF) trên 50%; kèm phần trăm frame `pullup` bỏ.

| File | Đáp án (#50) | A metadata | B PTS | C idet/pullup | ms |
| --- | --- | --- | --- | --- | --- |
| 1080p-h264-sdr | 23.976 cfr | đúng cfr 23.976 | đúng cfr 23.976 | sai progressive | 699 |
| 2160p-hevc-hdr10 | 23.976 cfr | đúng cfr 23.976 | đúng cfr 23.978 | sai progressive | 3 816 |
| av1-1080p | 23.976 cfr | đúng cfr 23.976 | đúng cfr 23.978 | sai progressive | 522 |
| anime-23.976-ass | 23.976 cfr | đúng cfr 23.976 | đúng cfr 23.976 | sai progressive | 6 174 |
| **vfr** | **23.976 vfr** | đúng vfr 23.976 | đúng vfr 19.161 | sai progressive | 1 301 |
| **telecine-29.97** | **23.976 telecine** | **SAI cfr 29.970** | **SAI cfr 29.966** | **đúng telecine** | 727 |
| truehd-5.1 | 23.976 cfr | đúng | đúng | sai | 374 |
| flac-7.1 | 23.976 cfr | đúng | đúng | sai | 356 |
| dts-5.1 | 23.976 cfr | đúng | đúng | sai | 369 |
| ac3-5.1 | 23.976 cfr | đúng | đúng | sai | 359 |
| eac3-5.1 | 23.976 cfr | đúng | đúng | sai | 374 |
| aac-stereo | 23.976 cfr | đúng | đúng | sai | 363 |
| multi-track | 23.976 cfr | đúng | đúng | sai | 2 504 |
| external-subs | 23.976 cfr | đúng | đúng | sai | 375 |

Tổng hợp `[F1]`–`[F3]`: A đúng kiểu **13/14**, B đúng kiểu **13/14**, C đúng kiểu **1/14**; B đúng fps trong 0.01 **12/14**.

Vài quan sát cụ thể:

- `[F1]` File telecine: `ffprobe` trả `r_frame_rate=30000/1001`, `avg_frame_rate=30000/1001`, `field_order=bt`. Không có dấu hiệu nào cho biết nội dung thật là 23.976.
- `[F3]` `idet` trên telecine: TFF 71, BFF 0, Progressive 4, Undetermined 15. Trên mọi file progressive: TFF 0. `pullup`: 64 frame còn lại từ 90 (bỏ 28.9%) ở telecine, so với 70 từ 72 (2.8%) ở 1080p CFR.
- `[F2]` PTS telecine đều đặn 33/34 ms (`[F2]` khoảng trung vị 33 ms) — tức là **CFR ở 29.97**. Chỉ phân tích field mới thấy pulldown. Đây là lý do B sai ở đúng file này.
- `[F2]` Trên file VFR, B cho 19.161 fps: trung bình có trọng số thời gian, đúng bản chất VFR (một số frame bị bỏ), khác fps danh nghĩa 23.976.

## 5. Phương án

### 5.1 Cách dò fps thật

**A. Chỉ tin metadata container.**
- Pros: nhanh nhất (một lệnh `ffprobe`, dưới 100 ms), đơn giản, đúng 93% trên bộ test.
- Cons: **sai đúng ở telecine và mọi file container khai sai** `[F1]`; trái thẳng `quality.md` mục 12.

**B. Chỉ phân tích PTS từng frame.**
- Pros: không tin lời khai của container; phân biệt được VFR thật với làm tròn timebase; đúng 93%.
- Cons: phải đọc toàn bộ index frame (chậm hơn A nhiều trên file dài); **vẫn sai ở telecine** vì pulldown cho PTS đều `[F2]`.

**C. Chỉ idet/pullup.**
- Pros: cách duy nhất thấy telecine `[F3]`.
- Cons: **7% đúng** vì nó trả lời câu "field có lặp không", không trả lời "fps bao nhiêu"; đắt nhất (giải mã toàn bộ video).

**D. Theo tầng: A → B → C, chỉ đi sâu khi có nghi ngờ (đề xuất).**
- Pros: đúng cả 14 file; rẻ cho đa số file (chỉ A + B); C chỉ chạy khi cần.
- Cons: thêm logic quyết định phải test; ngưỡng "khi nào nghi ngờ" là lựa chọn phải ghi lý do.

Đề xuất **D**. Quy tắc:

1. Chạy A. Lấy `fpsClaimed = r_frame_rate`.
2. Chạy B. Lấy `fpsMeasured` và cờ VFR.
3. Chạy C nếu **bất kỳ** điều nào sau đây đúng: `field_order` khác `progressive`; `fpsClaimed` ≈ 29.97 hoặc 59.94 (hai giá trị phổ biến của telecine từ 23.976/29.97); A và B lệch nhau quá 1%; file là MPEG-TS/MPEG-2 (nơi interlace là mặc định).
4. Kết luận: nếu C báo telecine → `trueFps = fpsMeasured sau pullup` (hoặc `fpsClaimed × 4/5` với 2:3 pulldown), `kind = telecine`. Nếu không → `fps = fpsMeasured`, `kind = VFR ? vfr : cfr`.

Lý do: bước 3 dựa trên quan sát `[F1]` rằng telecine chỉ xuất hiện ở fps khai 29.97/59.94 với field_order interlace, nên không phải giải mã mọi file.

### 5.2 Cảnh báo chi phí đưa cho Host

| Cảnh báo | Điều kiện kích hoạt | Vì sao nặng |
| --- | --- | --- |
| Telecine, cần khử pulldown | C báo telecine | Khử pulldown là bước biến đổi thêm; nếu không khử, playhead phải chạy 29.97 cho nội dung 23.976 |
| VFR | B báo VFR | Playhead và đồng bộ frame không dựa được vào fps cố định; một số trình duyệt phát VFR kém `[F2]` |
| fps cao (≥ 50) | fps thật ≥ 50 | Gấp đôi khối lượng giải mã so với 24/25; rớt frame sớm hơn trên máy yếu |
| fps lạ (không phải 23.976/24/25/29.97/30/50/59.94/60) | fps thật lệch quá 0.1% so với mọi giá trị chuẩn | Có thể là container khai sai hoặc nội dung quay bằng tay; nhịp không khớp màn hình |
| Container khai sai fps | A và B lệch quá 1% | Host nên biết trước vì nhãn chất lượng sẽ khác con số file |
| HDR | `color_transfer` là `smpte2084`/`arib-std-b67` | Tone-map; xem [transcode-variants.md](transcode-variants.md) |
| Codec không phát được trên trình duyệt | Theo [playback-method.md](playback-method.md) | Phải Transcode |

## 6. Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Trade-off | Mitigation |
| --- | --- | --- | --- |
| Chạy `idet` cho mọi file (không chỉ khi nghi ngờ) | tắt | chính xác hơn với file lạ, nhưng tốn 6+ s mỗi file `[F1]` | bật được khi Host import ít file |
| Ngưỡng VFR (tỉ lệ frame lệch) | 5% | thấp → báo VFR nhầm do làm tròn timebase; cao → bỏ sót VFR nhẹ | đo lại trên file thật của Host |
| Dung sai fps khi so chuẩn | 0.01 fps | nhỏ → 23.976 bị coi là "lạ"; lớn → 23.976 lẫn 24 | danh sách fps chuẩn lấy từ SDR/Blu-ray phổ biến |
| Khử pulldown khi phát | tắt (chỉ cảnh báo) | khử thì đúng fps gốc nhưng tốn CPU; không khử thì mượt hơn trên file telecine | Host chọn; hiện cảnh báo trước |
| Chạy Media Analysis lúc import hay lúc mở | lúc import | import chậm hơn nhưng Host biết trước | lúc mở là fallback khi chưa có kết quả |

## 7. Đề xuất

1. **Dò theo tầng A → B → C** (§5.1 D): rẻ cho đa số file, đúng cả bốn trường hợp.
2. **Luôn hiện fps thật kèm fps file khai khi chúng khác nhau**, để Host hiểu vì sao nhãn khác con số trong tên file (quality.md mục 11, 12).
3. **Cảnh báo chi phí theo bảng §5.2**, mỗi cảnh báo kèm lý do cụ thể, không ẩn.

## 8. Ngưỡng đề xuất (named constant)

| Tên | Giá trị | Nguồn |
| --- | --- | --- |
| `FpsVfrOutlierTolerance` | 10% | `[F2]`: dưới ngưỡng này chỉ là làm tròn timebase |
| `FpsVfrMinFraction` | 5% | `[F2]`: 50% ở file VFR, 0% ở CFR |
| `FpsTelecineFieldRatio` | 50% | `[F3]`: 79% (71/90) ở telecine, 0% ở progressive |
| `FpsClaimMismatchRatio` | 1% | ngưỡng cảnh báo "container khai sai" |
| `FpsHighThreshold` | 50 | lựa chọn UX: mốc cảnh báo chi phí giải mã |
| `FpsStandardList` | 23.976, 24, 25, 29.97, 30, 50, 59.94, 60 | fps phổ biến của nội dung phim/truyền hình |

## 9. Câu hỏi còn mở

1. **Ngưỡng nghi ngờ telecine có đủ không với nội dung thật?** Bộ test chỉ có một file telecine ở 29.97; nội dung Blu-ray khai 59.94 hoặc MPEG-2 interlace thật chưa đo.
2. **Chi phí B trên file lớn**: phải đọc toàn bộ index frame (một phim 2 giờ có ~180 000 dòng PTS). Chưa đo thời gian; có thể lấy mẫu ở đoạn đầu và cuối.
3. **Fps thật của VFR**: B cho 19.161 (trung bình thời gian) trong khi fps danh nghĩa là 23.976. Đâu là con số đúng để hiện cho Host? Mặc định đang dùng: hiện cả hai, nhãn ghi rõ "trung bình".
4. **HDR + interlace**: chưa có file test kết hợp; idet trên nội dung HDR 10-bit có thể chậm hơn đáng kể.
5. **fps 120**: bộ test chưa có; chưa biết ngưỡng "fps cao" có nên tách thêm mức.

## 10. Giới hạn và hướng mở rộng

Mỗi phép đo chạy một lần trên một máy, với bộ file test tổng hợp từ một nguồn (Sintel). Tỉ lệ đúng tính trên 14 file nên mỗi sai sót là 7% — đủ để so sánh các cách, không đủ để khẳng định một cách đúng tuyệt đối trên nội dung thật. Chưa đo được: telecine từ Blu-ray thật, MPEG-2 interlace thật, VFR do quay màn hình, nội dung 120 fps, và file rất lớn (ảnh hưởng chủ yếu tới B).

## 11. Story tiếp theo

> **Story: Media Analysis chạy khi import và hiện cảnh báo cho Host**
> - Module thuần `server/Beko.Server/Domain/Media/fps_detection.cs` (hoặc tương đương): nhận ba kết quả thô (metadata, PTS, field analysis) và trả `TrueFps`, `FpsKind` (cfr/vfr/telecine), cùng danh sách cảnh báo. Unit test với dữ liệu của 14 file trong bộ #50.
> - Chạy `ffprobe`/`ffmpeg` ở tầng ngoài (Repository/Client), không trong Domain.
> - UI: thẻ Media Analysis của Host hiện fps thật, fps file khai, và từng cảnh báo kèm lý do (không ẩn, không khoá không lý do).
> - Acceptance criteria: 14 file của bộ #50 cho ra đúng kiểu fps; telecine hiện "23.976 (file khai 29.97)"; cảnh báo chỉ hiện khi điều kiện của nó đúng.

## 12. Nguồn

- `[S1]` FFmpeg filters, `idet` (field detection) và `pullup` (khử pulldown): <https://ffmpeg.org/ffmpeg-filters.html#idet>
- `[S2]` ffprobe documentation, `r_frame_rate` / `avg_frame_rate` / `field_order`: <https://ffmpeg.org/ffprobe.html>
- `[S3]` Đáp án bộ file test dùng chung: [`testdata/media/manifest.json`](../../../testdata/media/manifest.json), sinh bởi [`scripts/test-media.sh`](../../../scripts/test-media.sh)
- Số đo `[F1]`–`[F3]`: [`scripts/fps-detection.mjs`](scripts/fps-detection.mjs), chạy trên môi trường `[M0]` ở §4.
