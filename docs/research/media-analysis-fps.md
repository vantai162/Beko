# Media Analysis: fps thật, VFR, telecine

> Research cho [#53](https://github.com/vantai162/Beko/issues/53) (Epic [#49](https://github.com/vantai162/Beko/issues/49)), đính chính kỹ thuật và đo lại ở [#128](https://github.com/vantai162/Beko/issues/128). Mở khoá #55.
> Số đo tái hiện bằng [`scripts/fps-detection.mjs`](scripts/fps-detection.mjs) trên bộ file test #50 (`[F1]`–`[F3]` ở §4, nguồn ở §12).

## 1. Câu hỏi

Phát hiện fps thật của nội dung (CFR, VFR, telecine, container khai sai) như thế nào? Và Media Analysis phải cảnh báo gì về chi phí phát?

Ràng buộc nghiệp vụ ([quality.md](../product/quality.md) mục 12, 13): fps "gốc" là fps **thật** của nội dung, không phải con số file tự khai; Host được báo trước những gì sẽ nặng.

## 2. Tóm tắt kết luận

1. **Không cách nào một mình đúng cả bốn trường hợp (`cfr`, `vfr`, `telecine`, `interlaced` thật).** Đo trên 14 file của bộ test #50: metadata container đúng **13/14 (93%)**, phân tích PTS từ `packet=pts_time` đúng **13/14 (93%)**, `idet`/`pullup` đúng **1/14 (7%)** `[F1]`–`[F3]`. Kết hợp theo tầng đạt **14/14**.
2. **Metadata container sai đúng ở file telecine**: nó khai 29.97 (`30000/1001`) nhưng không phân biệt được nội dung thật 23.976 với 2:3 pulldown `[F1]`. Đây chính là trường hợp `quality.md` mục 12 nói tới ("container khai sai").
3. **Phải kết hợp `idet` với `pullup` (`-fps_mode passthrough`) để tách telecine khỏi video interlaced thật (29.97i/25i)** `[F3]`: cả telecine lẫn interlaced thật đều cho `(TFF+BFF) > 50%` trên `idet`. Tuy nhiên, `pullup` bỏ **~20–42%** số frame ở 2:3 telecine nhưng chỉ bỏ **~1,7%** (biên lookahead) ở video interlaced thật 29.97i/25i. Gán mọi luồng `(TFF+BFF) > 50%` là telecine và nhân `fps × 4/5` sẽ làm sai mọi video interlaced chuẩn.
4. **Tầng B dùng `ffprobe -show_entries packet=pts_time` (đọc index gói, sắp theo thứ tự hiển thị cho B-frame), không dùng `frame=pts_time`** (giải mã toàn bộ khung hình bằng CPU). Với file dài (> 2 phút), lấy mẫu 3 cửa sổ 20 s bằng `-read_intervals`; thời gian chạy tầng A+B thực tế trong `media/internal/analysis` chỉ **0,17–0,18 s/file** (kể cả 4K HEVC HDR10).
5. **`vfrdet` không dùng trực tiếp được**: nó báo VFR cho cả file CFR vì timebase MKV 1/1000 làm khoảng PTS xen kẽ 41/42 ms `[F2]`. Phải lọc theo ngưỡng tương đối (`10%` lệch trung vị, tối thiểu `5%` số khoảng) mới có nghĩa.
6. **PTS trên MKV có sai số làm tròn timebase ~0,001–0,002 fps (`23.977` thay vì `23.976`)** `[F1]`: với nội dung không phải VFR, làm tròn `trueFps` về chuẩn danh định (`23.976`, `24`, `25`, `29.97`, `30`, `50`, `59.94`, `60`) khi sai lệch nằm trong dung sai `0,01 fps` (vẫn tách rạch ròi `23.976` với `24`).

## 3. Phạm vi

**Trong phạm vi:** thuật toán dò fps thật, VFR, telecine, interlace; tỉ lệ đúng và thời gian chạy trên bộ file #50; danh sách cảnh báo chi phí.

**Ngoài phạm vi:** giao diện hiện kết quả cho Host (#55); HDR và track phụ đề (đã có ở [playback-method.md](playback-method.md) và các research khác); đo Skew khi phát file VFR/telecine (#68).

## 4. Số đo

Môi trường đo lại `[M0-2026-12-21]` (đính chính sau khi sửa lỗi `scripts/test-media.sh` — độ dài `anime`/`multi-track` về đúng 10 s, chuyển màu HDR10 bằng `zscale` — và sửa `fps-detection.mjs` sang `packet=pts_time` + `trim=end_frame=300,pullup -fps_mode passthrough`, lấy dòng `frame=` cuối cùng): Linux 7.3.8 (Fedora 44), Intel Core i5-11400H (12 luồng logic), FFmpeg 8.1.4, Node 22.23.4.

> **Đính chính đợt đo cũ (2026-12-20)**: bảng cũ chạy `ffprobe -show_entries frame=pts_time` (giải mã CPU toàn bộ frame thay vì đọc index gói), chạy `pullup` không giới hạn frame và lấy dòng `frame=` đầu tiên, đồng thời `anime-23.976-ass.mkv` và `multi-track.mkv` bị kéo dài 52,2 s do đặt sai vị trí `-t "$duration"`. Các lỗi này đã được vá trong [#128](https://github.com/vantai162/Beko/issues/128).

Tái hiện: `bash scripts/test-media.sh --duration 10 --force`, rồi `node docs/research/scripts/fps-detection.mjs` (và `go test -v -run TestRunMatchesManifest ./internal/analysis` trong `media/`). Mỗi phép chạy **một lần**; cột `ms (A+B+C)` là tổng cả ba cách trên một file khi ép chạy C cho mọi file; cột `Go A→C` là thời gian chạy thực tế theo tầng của `media/internal/analysis.Run`.

Ba cách đo:

- **A. Metadata** `[F1]`: `ffprobe` đọc `r_frame_rate`, `avg_frame_rate`, `field_order`; coi là VFR khi `avg < r × 0.95`.
- **B. PTS gói (`packet=pts_time`)** `[F2]`: đọc `packet=pts_time` từ index gói (không giải mã frame), sắp tăng dần để về thứ tự hiển thị cho B-frame; với file dài (> 2 phút) lấy mẫu 3 cửa sổ 20 s qua `-read_intervals`; VFR khi hơn 5% khoảng lệch quá 10% trung vị; fps = `(n-1) / (pts cuối − pts đầu)`, sau đó làm tròn CFR về chuẩn danh định trong `0,01 fps`.
- **C. `idet` + `pullup`** `[F3]`: chạy `trim=end_frame=300,idet` và `trim=end_frame=300,pullup` (`-fps_mode passthrough`, lấy dòng `frame=` cuối cùng). Khi `(TFF+BFF) > 50%`: nếu `pullup` bỏ ≥ 12% số frame → `telecine`, ngược lại → `interlaced` thật (không nhân `4/5`).

| File (10 s) | Đáp án (#50) | A metadata | B packet PTS | C idet/pullup | ms (A+B+C) | Go A→C (s) |
| --- | --- | --- | --- | --- | --- | --- |
| 1080p-h264-sdr | 23.976 cfr | đúng cfr 23.976 | đúng cfr 23.976 | progressive | 1 121 | 0,19 |
| 2160p-hevc-hdr10 | 23.976 cfr | đúng cfr 23.976 | đúng cfr 23.977 → 23.976 | progressive | 7 130 | 0,17 |
| av1-1080p | 23.976 cfr | đúng cfr 23.976 | đúng cfr 23.977 → 23.976 | progressive | 1 066 | 0,17 |
| anime-23.976-ass | 23.976 cfr | đúng cfr 23.976 | đúng cfr 23.977 → 23.976 | progressive | 1 148 | 0,18 |
| **vfr** | **23.976 vfr** | đúng vfr 23.976 | đúng vfr 19.161 | progressive | 968 | 0,46 |
| **telecine-29.97** | **23.976 telecine** | **SAI cfr 29.970** | **SAI cfr 29.969** | **đúng telecine** | 1 201 | 1,18 |
| truehd-5.1 | 23.976 cfr | đúng | đúng 23.977 → 23.976 | progressive | 647 | 0,17 |
| flac-7.1 | 23.976 cfr | đúng | đúng 23.977 → 23.976 | progressive | 656 | 0,17 |
| dts-5.1 | 23.976 cfr | đúng | đúng 23.977 → 23.976 | progressive | 649 | 0,18 |
| ac3-5.1 | 23.976 cfr | đúng | đúng 23.977 → 23.976 | progressive | 679 | 0,18 |
| eac3-5.1 | 23.976 cfr | đúng | đúng 23.977 → 23.976 | progressive | 659 | 0,18 |
| aac-stereo | 23.976 cfr | đúng | đúng 23.976 | progressive | 651 | 0,18 |
| multi-track | 23.976 cfr | đúng | đúng 23.977 → 23.976 | progressive | 664 | 0,18 |
| external-subs | 23.976 cfr | đúng | đúng 23.976 | progressive | 650 | 0,18 |

Tổng hợp `[F1]`–`[F3]`: A đúng kiểu **13/14**, B đúng kiểu **13/14**, C đúng kiểu **1/14**; kết hợp theo tầng A→B→C trong `media/internal/analysis` (`TestRunMatchesManifest`) đạt **14/14** với thời gian chỉ **0,17–0,19 s/file** cho mọi file progressive (kể cả 4K HEVC HDR10).

Đối chứng tách **2:3 telecine** khỏi **interlaced thật (29.97i / 25i)** (tạo bằng `tinterlace=interleave_top` từ 59.94p/50p, đo 120 frame):

| Nguồn thử nghiệm | `idet` (TFF/tổng) | `pullup` (`-fps_mode passthrough`) | Kết luận tầng C | `trueFps` |
| --- | --- | --- | --- | --- |
| 2:3 Telecine (23.976 → 29.97) | 120/120 (100%) | 70/120 (bỏ **41,7%**; Sintel bỏ ~28,9%) | `telecine` | **23.976** (`× 4/5` + snap) |
| Interlaced thật 29.97i (NTSC) | 120/120 (100%) | 118/120 (bỏ **1,7%**) | `interlaced` | **29.970** (giữ nguyên) |
| Interlaced thật 25i (PAL) | 120/120 (100%) | 118/120 (bỏ **1,7%**) | `interlaced` | **25.000** (giữ nguyên) |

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
2. Chạy B bằng `packet=pts_time` (lấy mẫu 3 cửa sổ 20 s nếu file > 2 phút, sắp PTS tăng dần để xử lý B-frame). Lấy `fpsMeasured` và cờ VFR.
3. Chạy C (giới hạn `IdetMaxFrames = 300`) nếu **bất kỳ** điều nào sau đây đúng: `field_order` khác `progressive`; `fpsClaimed` ≈ 29.97 hoặc 59.94; A và B lệch nhau quá 1%; hoặc ép chạy (`forceIdet`).
4. Kết luận: nếu C thấy `(TFF+BFF) > 50%` → chạy `trim=end_frame=300,pullup` với `-fps_mode passthrough` và lấy dòng `frame=` cuối cùng:
   - Nếu `pullup` bỏ ≥ `12%` frame → `kind = telecine`, `trueFps = snapToStandardFps(fpsMeasured × 4/5)`.
   - Ngược lại → `kind = interlaced` (video interlaced thật 25i/29.97i), giữ nguyên `trueFps = snapToStandardFps(fpsMeasured)`, **không** nhân `4/5`.
   - Nếu không vào nhánh trên → `kind = VFR ? vfr : cfr`; với CFR làm tròn `trueFps = snapToStandardFps(fpsMeasured)` trong dung sai `0,01 fps`.
5. Mặc định chỉ cảnh báo Host cho cả `telecine` và `interlaced`, không tự động khử pulldown hay deinterlace khi phát.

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
| `FpsTelecineFieldRatio` | 50% | `[F3]`: > 50% ở cả telecine lẫn interlaced thật, 0% ở progressive |
| `FpsPullupMinRemovedRatio` | 12% | `[F3]` (#128): `pullup` bỏ ~20–42% ở 2:3 telecine, chỉ ~1,7% ở interlaced thật 29.97i/25i |
| `IdetMaxFrames` | 300 | giới hạn giải mã tầng C (~10 s ở 29.97 fps, đủ 60 chu kỳ 2:3) |
| `PtsLongFileThresholdMs` | 120 000 | lựa chọn UX: file > 2 phút chuyển sang lấy mẫu `-read_intervals` |
| `PtsSampleWindowS` | 20 | lựa chọn UX: mỗi cửa sổ mẫu 20 s ở 10%, 50%, 85% độ dài phim |
| `FpsClaimMismatchRatio` | 1% | ngưỡng cảnh báo "container khai sai" |
| `FpsHighThreshold` | 50 | lựa chọn UX: mốc cảnh báo chi phí giải mã |
| `FpsMatchTolerance` | 0.01 | dung sai làm tròn `trueFps` về chuẩn danh định (tách được 23.976 với 24) |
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
