# Transcode và Variant: tạo trước hay khi cần, GPU trong Docker, HDR

> Research cho [#52](https://github.com/vantai162/Beko/issues/52) (Epic [#49](https://github.com/vantai162/Beko/issues/49)), đính chính kỹ thuật và đo lại M1–M4, M6 ở [#128](https://github.com/vantai162/Beko/issues/128). Mở khoá #56, #57, #72.
> Số đo tái hiện bằng [`scripts/transcode-variants.sh`](scripts/transcode-variants.sh); ký hiệu `[Mn]` ở §4, nguồn ở §13.

## 1. Câu hỏi

1. Tạo Variant **trước** hay **khi cần**? Đo dung lượng, thời gian, và độ trễ khởi động encoder.
2. GPU trong Docker: NVENC, QSV, VAAPI, AMF — cái nào chạy trong `docker compose`, cấu hình gì, trên Windows host và Linux host?
3. Tone-map HDR ở server hay để trình duyệt?
4. Làm sao nhiều Viewer **dùng chung** một Variant đang chạy?

Ràng buộc nghiệp vụ đã chốt ([quality.md](../product/quality.md)): mục 6 (tạo trước hay không là lựa chọn của Host/admin, hệ quả phải nói ra), 11 (giữ gốc, không giữ được thì nói rõ đổi gì), 24 (không bắt Viewer chờ vì server bận; hết sức mã hoá thì dùng chung Variant đang chạy).

## 2. Tóm tắt kết luận

1. **Tạo khi cần là mặc định; tạo trước là tuỳ chọn của Host.** Độ trễ tới byte đầu tiên khi tạo khi cần đo được **173–380 ms** (1080p SDR) và **482–747 ms** (4K HEVC HDR10) `[M3]` — đủ nhỏ để Viewer không phải chờ nếu Sync Policy giữ họ ở trạng thái Joining trong lúc đó. Tạo trước chỉ thắng ở chỗ triệt tiêu độ trễ đó và ổn định khi seek nhiều lần.
2. **GPU giữ thông lượng tốt hơn CPU khi có nhiều luồng mã hoá đồng thời và không tốn gấp 4× dung lượng như đợt đo CBR cũ.** Ở cùng mức chất lượng không đổi (`-crf 23` / `-cq 23`), 4 luồng 720p trên `libx264` bão hoà (3 219 ms, chỉ đạt **1,17×** thông lượng 1 luồng) trong khi `h264_nvenc` (2 427 ms, **1,58×**) và `h264_qsv` (2 346 ms) nhanh hơn rõ rệt `[M4]`. Về dung lượng, `nvenc -rc vbr -cq 23 -b:v 0` chỉ lớn **~2,0–2,2×** `libx264` và `qsv -global_quality 23` chỉ **~1,0–1,35×** `[M1][M2]` (con số 4× ở đợt đo đầu là do so sánh khập khiễng giữa CRF 23 và CBR 4 Mbit/s cố định).
3. **GPU trong Docker**: trên Windows host chỉ dùng được NVENC (NVIDIA Container Toolkit qua `/dev/dxg`) `[M5]`; QSV/VAAPI cần `/dev/dri` của Linux host `[M5][S3][S4]`; AMF không chạy trong container Linux `[S5]`. Trên Linux host, cả NVENC (khi có NVIDIA Container Toolkit) lẫn VAAPI/QSV (`/dev/dri/renderD*`) đều khả dụng.
4. **Tone-map 4K HDR10 → SDR trên CPU chậm hơn realtime rất rõ** (**3 753 ms** cho 2 s = **0,53× realtime** với `zscale+hable`; **3 497 ms** = **0,57×** với `libplacebo`, SSIM = **0,974**) `[M6]` → không dùng được cho phát trực tiếp một luồng; chỉ dùng được khi tạo trước hoặc khi server có GPU.
5. **Mặc định dùng Browser tone-mapping trên màn SDR nếu trình duyệt giải mã được 10-bit HDR; bày Server tone-mapping dạng tuỳ chọn tường minh** (khoá kèm lý do nếu server không có GPU và chưa tạo trước; tự rơi về Server tone-mapping nếu trình duyệt không giải mã được HDR/Dolby Vision), đồng nhất với [playback-method.md](playback-method.md) §4.3.
6. **Variant dùng chung tách khoá hình và tiếng (`VideoVariantKey` có `fps` và `AudioVariantKey` riêng)**, chỉ Video Transcode chiếm Encode Slot; **Coordinator** suy slot từ playback ticket ([ADR 0004](../adr/0004-encode-slots-from-playback-tickets.md)) và nắm năng lực từng Viewer để khi hết slot trả Variant sẵn có **cao nhất ≤ năng lực Viewer** phát nền làm mờ kèm hộp thoại lựa chọn, không bao giờ bắt Viewer chờ (§6).

## 3. Phạm vi

**Trong phạm vi:** đo chi phí tạo Variant (thời gian, dung lượng, độ trễ, song song), khả năng GPU trong Docker, chi phí và chất lượng tone-map, thiết kế cơ chế dùng chung Variant.

**Ngoài phạm vi:** chọn encoder/preset cuối cùng và tuning chất lượng (thuộc story cấu hình); đổi Variant giữa chừng mượt (#54); Media Analysis fps/VFR/telecine (#53); đo Skew khi phát (#68); mạng và upload khi self-host.

## 4. Số đo

Môi trường đo lại M1–M4, M6 `[M0-2026-12-21]` (đính chính sau khi vá `scripts/test-media.sh` và `scripts/transcode-variants.sh` ở [#128](https://github.com/vantai162/Beko/issues/128)): Linux 7.3.8 (Fedora 44), Intel Core i5-11400H (12 luồng logic, Intel Iris/UHD QSV `iHD`), NVIDIA GeForce RTX 3050 Laptop GPU (4 096 MiB, driver 620.85.02), FFmpeg 8.1.4. Riêng M5 (Docker GPU trên Windows host) giữ nguyên log đối chứng `[M0-win]` (Windows 11, RTX 3060 Laptop, Docker 29.9.3).

> **Đính chính lỗi ở đợt đo cũ (2026-12-20)**:
> 1. `M1–M2` cũ so sánh `libx264 -crf 23` (~0,8 Mbit/s) với `h264_nvenc -b:v 4M` cố định rồi kết luận GPU tốn dung lượng gấp 4 lần; bảng mới so đồng nhất chất lượng không đổi (`-crf 23` vs `-rc vbr -cq 23 -b:v 0` vs `-global_quality 23`) và giữ thêm cột `-b:v 4M` làm đối chứng.
> 2. `M3` cũ thiếu `format=yuv420p` cho `h264_nvenc` trên nguồn 10-bit `2160p-hevc-hdr10.mkv` và nuốt lỗi bằng `|| true` → con số `382 ms` là thời gian FFmpeg crash. Đã thêm `format=yuv420p` và kiểm byte đọc thật.
> 3. `M4` cũ báo cáo "10 s nguồn 1080p" nhưng bộ file sinh với `--duration 3` nên thực tế chỉ mã hoá 3 s/luồng; bảng mới đo trên clip đúng **10,00 s**.
> 4. `M6` cũ chạy trên file `2160p-hevc-hdr10.mkv` chỉ gắn nhãn HDR10 lên pixel SDR (YAVG = 27,4); bảng mới chạy trên file đã chuyển không gian màu BT.709 → BT.2020 PQ bằng `zscale` (YAVG = 63,72).

Tái hiện: chạy `bash scripts/test-media.sh --duration 10 --force`, rồi `LIBVA_MESSAGING_LEVEL=0 bash docs/research/scripts/transcode-variants.sh all`. Mỗi phép đo chạy **một lần**; sai số chung là thời gian khởi động tiến trình ffmpeg (~150–300 ms).

### M1–M2: tạo trước, 720p, một luồng (đồng nhất chất lượng không đổi)

`[M1]` `libx264 -preset veryfast -crf 23`; `[M2]` `h264_nvenc -preset p5 -rc vbr -cq 23 -b:v 0` (kèm đối chứng `-b:v 4M`); `h264_qsv -preset veryfast -global_quality 23`.

| File | Thời lượng | `libx264 -crf 23` | `nvenc -cq 23` | `nvenc -b:v 4M` (đối chứng cũ) | `qsv -global_quality 23` |
| --- | --- | --- | --- | --- | --- |
| source.mp4 (1080p) | 52,2 s | 3 909 ms · 5,31 MB (13,4×) | 2 776 ms · 11,73 MB (18,8×) | 2 529 ms · 21,51 MB (20,6×) | 2 592 ms · 7,19 MB (20,1×) |
| 1080p-h264-sdr.mp4 | 10,0 s | 924 ms · 0,96 MB (10,8×) | 1 025 ms · 1,97 MB (9,8×) | 835 ms · 4,52 MB (12,0×) | 632 ms · 0,94 MB (15,8×) |
| anime-23.976-ass.mkv | 10,0 s | 1 097 ms · 0,96 MB (9,1×) | 1 056 ms · 1,97 MB (9,5×) | 875 ms · 4,52 MB (11,5×) | 695 ms · 0,94 MB (14,4×) |
| multi-track.mkv | 10,0 s | 762 ms · 0,97 MB (13,2×) | 960 ms · 1,56 MB (10,4×) | 784 ms · 3,59 MB (12,8×) | 527 ms · 0,83 MB (19,0×) |
| 2160p-hevc-hdr10.mkv | 10,0 s | 2 585 ms · 0,63 MB (3,9×) | 2 741 ms · 1,30 MB (3,7×) | 2 658 ms · 3,74 MB (3,8×) | 2 527 ms · 0,63 MB (4,0×) |

Đọc bảng:
- **NVENC/QSV nhanh hơn 1,4–1,5× trên nội dung 1080p dài** (`source.mp4` 52,2 s: 2,59–2,78 s so với 3,91 s của `libx264`). Trên nguồn 4K HEVC 10-bit 10 s, thời gian bị chi phối bởi decode 4K + `scale` trên CPU nên cả ba backend đều ~2,5–2,7 s (~4× realtime).
- **Chênh lệch dung lượng thật ở cùng chất lượng không đổi nhỏ hơn nhiều so với 4×**: `nvenc -cq 23` chỉ lớn ~**2,0–2,2×** `libx264 -crf 23` (11,7 MB vs 5,3 MB trên 52,2 s), còn `qsv -global_quality 23` chỉ ~**1,0–1,35×** (7,2 MB vs 5,3 MB; thậm chí nhỏ hơn trên một số clip 10 s). Cột `nvenc -b:v 4M` (21,5 MB = 4,0×) chứng minh con số 4× trước đây là hệ quả của CBR cố định.
- **Suy ra** cho một phim 2 giờ (720p): `libx264 -crf 23` ≈ 0,73 GB (~9 phút ở 13,4×); `qsv -global_quality 23` ≈ 0,99 GB (~6 phút); `nvenc -cq 23` ≈ 1,62 GB (~6,4 phút).

### M3: tạo khi cần — độ trễ tới byte đầu tiên

| File | `libx264 -crf 23` | `h264_nvenc -cq 23` | `h264_qsv -global_quality 23` |
| --- | --- | --- | --- |
| 1080p-h264-sdr.mp4 | 218 ms | 380 ms | 173 ms |
| 2160p-hevc-hdr10.mkv | 656 ms | 747 ms | 482 ms |

`[M3]` Đo bằng cách đọc byte đầu tiên từ pipe của ffmpeg (có `format=yuv420p` cho nguồn 10-bit, kiểm lỗi chặt không nuốt lỗi). Đây là **cận dưới** của độ trễ tạo khi cần (chưa tính demux tới điểm seek, cấp segment đầu qua MSE). Với cả 1080p lẫn 4K HDR10, khởi động encoder đều dưới 1 giây (`173–747 ms`).

### M4: số luồng mã hoá cùng lúc

Đúng **10,00 s** nguồn `1080p-h264-sdr.mp4` mỗi luồng, ra 720p, ghi ra `null`, N luồng chạy đồng thời.

| Encoder | 1 luồng | 2 luồng | 4 luồng | Thông lượng 4 luồng / 1 luồng |
| --- | --- | --- | --- | --- |
| `libx264 -crf 23` | 939 ms (10,6×) | 1 676 ms (11,9×) | 3 219 ms (12,4×) | **1,17×** |
| `h264_nvenc -cq 23` | 958 ms (10,4×) | 1 342 ms (14,9×) | 2 427 ms (16,5×) | **1,58×** |
| `h264_qsv -global_quality 23` | 620 ms (16,1×) | 1 068 ms (18,7×) | 2 346 ms (17,1×) | **1,06×** (đỉnh 18,7× ở 2 luồng) |

`[M4]` Đọc: `libx264` bão hoà CPU ngay từ 1–2 luồng nên 4 luồng cùng lúc chỉ tăng thông lượng **1,17×** (tốn 3,22 s cho 10 s video). `h264_nvenc` và `h264_qsv` vẫn đạt tổng thông lượng **16,5–18,7× realtime** dù decode/scale vẫn chạy trên CPU. **Với phòng 4–5 Viewer cần nhiều mức khác nhau, GPU giúp tách tải encode khỏi CPU; CPU thuần nên giới hạn `MaxEncodeSlotsCpu = 2`.**

### M5: GPU trong Docker

Giữ nguyên log đối chứng `[M0-win]` trên Windows 11 host (RTX 3060, Docker 29.9.3; máy đo Linux hiện không cài NVIDIA Container Toolkit, nhưng đã xác nhận có sẵn `/dev/dri/renderD128` cho VAAPI/QSV).

| Backend | Windows host (Docker Desktop) | Linux host | Ghi chú |
| --- | --- | --- | --- |
| NVENC | **chạy** | **chạy** (khi có NVIDIA Container Toolkit) | `docker run --gpus all`; `nvidia-smi` trong container thấy GPU `[M5]` |
| QSV | **không** | **chạy** (mount `/dev/dri`) | Windows: `MFX session -9` vì thiếu `/dev/dri` `[M5]`; Linux host có `/dev/dri/renderD128` |
| VAAPI | **không** | **chạy** (mount `/dev/dri`) | Cần `/dev/dri/renderD*`, chỉ có trên Linux host `[S3][S4]` |
| AMF | **không** | **không** | API của driver Windows host, không có trong container Linux `[S5]` |

`[M5]` Bằng chứng đối chứng cho NVENC trên Windows host: cùng image, cùng lệnh, **có** `--gpus all` thì `h264_nvenc` mã hoá được; **không** có thì `Cannot load libcuda.so.1` và encoder mở thất bại. Trong container có `--gpus all`: `/dev/dxg` xuất hiện và `libcuda.so.1`/`libnvidia-ml.so.1` được mount `[S1]`.

### M6: tone-map HDR10 → SDR (4K)

Nguồn `2160p-hevc-hdr10.mkv` (3840×2160, HEVC 10-bit, BT.2020/PQ chuyển đổi chuẩn bằng `zscale` từ nguồn SDR 100 nit), lấy đoạn 2 s ở 40% độ dài (tránh fade-in đen ở đầu clip).

| Cách | Thời gian cho 2 s nội dung | So với realtime |
| --- | --- | --- |
| CPU: `zscale` + `tonemap=hable` | 3 753 ms | **0,53×** |
| `libplacebo` (bt2446a) | 3 497 ms | **0,57×** |
| `tonemap_opencl` | không mở được thiết bị OpenCL | — |

`[M6]` Chất lượng: SSIM giữa frame của CPU `zscale+hable` và `libplacebo` = **0,974**. Độ sáng trung bình của nguồn PQ chuẩn (không tone-map) là `YAVG = 63,72` (tăng từ 27,4 khi file cũ gắn nhãn HDR10 giả lên pixel SDR).

Kết luận: **tone-map 4K trên CPU (~0,53–0,57× realtime) chậm hơn realtime gần gấp đôi**, tức là tuyệt đối không thể phát trực tiếp một luồng 4K HDR → SDR bằng CPU. Đây là cơ sở định lượng bắt buộc cho chính sách mặc định **Browser tone-mapping** và khoá **Server tone-mapping** kèm lý do nếu server không có GPU và chưa tạo trước bản SDR (xem thêm phân tích trade-off chi tiết tại [playback-method.md](playback-method.md) §4.3).

## 5. Phương án

### 5.1 Tạo trước hay tạo khi cần

**A. Chỉ tạo khi cần (mặc định).**
- Pros: không tốn ổ đĩa, không tốn thời gian chờ; luôn khớp nhu cầu thật; máy không GPU vẫn dùng được (CPU chậm nhưng đúng).
- Cons: độ trễ 173–747 ms cho mỗi lần bắt đầu hoặc seek `[M3]`; khi server không có GPU và hết Encode Slot, Viewer đến sau phải dùng chung Variant sẵn có (hoặc bị Skip khi lag theo `quality.md` mục 6, 24 — **không bao giờ bắt Viewer chờ**).

**B. Tạo trước toàn bộ ladder.**
- Pros: độ trễ gần 0, seek rẻ, chất lượng ổn định, không phụ thuộc GPU lúc phát.
- Cons: dung lượng × số mức (~0,73 GB/phim/720p bằng `libx264 -crf 23`, ~0,99 GB bằng `qsv`, ~1,62 GB bằng `nvenc -cq 23` — *suy ra* từ `[M1][M2]`); phải chạy hàng đợi nền; mức thừa thì vô ích.

**C. Tạo trước các mức hay dùng + tạo khi cần phần còn lại (đề xuất).**
- Pros: mức phổ biến có sẵn, mức hiếm vẫn phục vụ được; dung lượng chỉ trả cho cái thật sự dùng.
- Cons: hai đường code phải cùng cho ra Variant giống hệt nhau (cùng khoá cache) để không tạo trùng.

Đề xuất **C**, với lựa chọn ở Host là "tạo trước cho file này / cho cả library / không" (đúng mục 6 của quality.md).

### 5.2 Tone-map ở đâu

**A. Luôn để trình duyệt.**
- Pros: miễn phí cho Host, dùng GPU của Viewer, không thêm bước vào pipeline server; HDR10 HEVC phát được ở cả Chrome và Edge ([playback-method.md](playback-method.md) §2.2).
- Cons: chất lượng phụ thuộc trình duyệt và màn hình; màn SDR có thể ra sai màu ([playback-method.md](playback-method.md) §8 câu hỏi 1); Viewer không biết "đang được xử lý thế nào".

**B. Luôn tone-map ở server.**
- Pros: một kết quả duy nhất cho mọi Viewer, kiểm soát được chất lượng.
- Cons: **4K trên CPU chậm hơn realtime** `[M6]` → không phát nổi; tốn GPU của Host cho việc Viewer làm được miễn phí; phá nguyên tắc "giữ bản gốc khi giữ được" (quality.md mục 11).

**C. Mặc định Browser tone-mapping trên màn SDR khi trình duyệt giải mã được 10-bit HDR; bày Server tone-mapping dạng tuỳ chọn tường minh (đề xuất, chốt 2026-12-20).**
- Pros: giữ nguyên bitstream Original (`quality.md` mục 11), không tốn GPU server và không thêm độ trễ/drift; vẫn bày tuỳ chọn Server tone-mapping cho Viewer (khoá kèm lý do nếu server không có GPU và chưa tạo trước bản SDR) và tự rơi về Server tone-mapping khi trình duyệt không giải mã được HDR/Dolby Vision.
- Cons: hai đường, phải ghi rõ trạng thái tone-mapping trong bảng "Nguồn và đang phát" (xem bảng so sánh trade-off chi tiết tại [playback-method.md](playback-method.md) §4.3).

### 5.3 GPU trong Docker

**A. Chỉ CPU trong container.**
- Pros: chạy mọi nơi, không cấu hình gì.
- Cons: 1 luồng 720p đã gần hết CPU `[M4]`; phòng 4–5 người không kham nổi; 4K HDR không tone-map nổi `[M6]`.

**B. GPU tuỳ chọn qua profile compose (đề xuất).**
- Pros: `docker compose` mặc định vẫn chạy được ở máy không GPU; Host có GPU thì bật; đúng mô hình "tài nguyên của Host".
- Cons: hai cấu hình phải test; Windows host chỉ có NVENC, Linux host có VAAPI/QSV `[M5]`.

**C. Bắt buộc GPU.**
- Pros: hiệu năng dự đoán được.
- Cons: loại bỏ phần lớn máy self-host; trái tinh thần self-host của dự án.

Đề xuất **B**, cấu hình:

```yaml
services:
  media:
    # Chỉ khai báo khi Host có GPU NVIDIA; `--profile gpu` hoặc file override riêng.
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu, video]
```

`capabilities: [video]` là phần cần cho NVENC (`[S1]`): chỉ `gpu` (compute) là không đủ cho encoder. Trên Linux host, dùng `devices: ["/dev/dri:/dev/dri"]` cho VAAPI/QSV thay vì block trên.

## 6. Cơ chế dùng chung một Variant đang chạy

> Đã làm ở #47, theo [ADR 0004](../adr/0004-encode-slots-from-playback-tickets.md). Phần "ref-count ở `media/`" bên dưới không còn đúng:
> coordinator suy slot từ playback ticket, `VariantRegistry` đã xoá. Hành vi Viewer thấy thì giữ nguyên.

Mục 11, 14, 17, 24 của [quality.md](../product/quality.md) và [ADR 0001](../adr/0001-coordinator-owns-room-state.md): tách riêng hình và tiếng, bảo toàn `fps` gốc, không bắt Viewer chờ vì server bận; khi hết Encode Slot thì dùng chung Variant sẵn có tốt nhất mà máy họ phát được.

**Tách riêng khoá hình và khoá tiếng** (đính chính lỗi gộp chung âm thanh và thiếu `fps` ở bản cũ):

```
VideoVariantKey = (sourceId, height, fps, videoCodec, hdrMode)
  // fps chuẩn hoá ("24000/1001", "60", ...); hdrMode ∈ { passthrough, server-tonemap-sdr }
  // videoCodec = "copy" khi Direct Play / Remux

AudioVariantKey = (sourceId, trackIndex, audioCodec, channels, bitrateKbps)
  // audioCodec ∈ { copy, flac, aac }
```

- Không đưa `viewerId` vào khoá: hai Viewer cùng mức hình nhưng khác track/codec âm thanh vẫn **dùng chung đúng một video encoder** (nhờ MSE dùng `SourceBuffer` độc lập cho hình và tiếng).
- **Quy tắc tính Encode Slot**: **chỉ Video Transcode** (mã hoá lại hình: hạ độ phân giải/fps, đổi codec hình, hoặc Server tone-mapping) mới chiếm 1 slot trong `MaxConcurrentEncodeSlots`. **Remux** và **Audio-only Transcode** vẫn ref-count để dùng chung nhưng **không chiếm Encode Slot** (chỉ tính vào ngân sách upload).

**Ranh giới service (`ADR 0001`) và vòng đời**:

1. **`media/` (`VariantRegistry`)**: chỉ làm việc kỹ thuật — ref-count theo `VideoVariantKey` và `AudioVariantKey`, chia sẻ segmented fMP4 qua ring buffer (GOP 1 s khi tạo khi cần), giữ grace period **15 s** khi người cuối rời đi, và trả trạng thái `{ usedEncodeSlots, maxConcurrentEncodeSlots, activeVideoVariants }`. `media/` không nắm năng lực Viewer và không tự chọn thay Viewer.
2. **Coordinator (`server/`)**: nắm năng lực của từng Viewer và quyết định cấp phát Variant:
   - Nếu `VideoVariantKey` đã chạy → gắn Viewer vào ngay (ref-count tăng).
   - Nếu chưa chạy và còn Encode Slot → yêu cầu `media/` khởi chạy encoder mới.
   - Nếu **hết Encode Slot** → không trả `409 Conflict` và không ép im lặng: Coordinator tìm `previewVariant` là **Variant đang chạy cao nhất ≤ năng lực Viewer** (đính chính bản cũ chọn "thấp nhất" trái `quality.md` mục 7, 24), trả `status: "slot_exhausted"` kèm danh sách Variant sẵn có + lý do khoá các mức khác, đồng thời báo Host (`server quá tải`, `quality.md` mục 21).
   - **UX trên Web**: phát ngay `previewVariant` ở nền làm mờ kèm hộp thoại lựa chọn (chọn trong các Variant đang chạy hoặc `Chỉ âm thanh`). **Biên cạnh `previewVariant = null`** (không có Variant đang chạy nào ≤ năng lực Viewer): không tự tắt hình (`quality.md` mục 18) và không ép vào Variant quá sức máy (`quality.md` mục 24); giữ Viewer ở trạng thái chưa sẵn sàng phát hình (không kéo Room vào `Wait for All`), mở ngay hộp thoại để Viewer tự chọn `Chỉ âm thanh` hoặc chờ có slot trống.

**Hai chi tiết quyết định chất lượng trải nghiệm:**

- **Keyframe interval (GOP 1 s)** khi tạo khi cần: người mới chỉ vào được từ keyframe kế tiếp, và seek trên file lớn 4K (> 50 GB) nhảy theo segment boundary (`-ss` trước `-i`) để không tải lại từ đầu và giữ ổn định `Skew`.
- **Variant đang chạy không cao hơn mức Viewer xem được**: nếu Viewer chỉ giải mã được 720p mà Variant đang chạy là 1080p, không được gắn họ vào (sẽ rớt frame).

## 7. Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Trade-off | Mitigation |
| --- | --- | --- | --- |
| Tạo trước Variant | tắt (tạo khi cần) | tốn ổ đĩa, hàng đợi nền | bật theo file hoặc library; hiện ước tính dung lượng và thời gian trước khi bật |
| Encoder khi có GPU | NVENC / QSV (VBR CQ) | dung lượng NVENC CQ 23 lớn hơn libx264 ~2,0–2,2×; QSV ~1,0–1,35× `[M1][M2]` | không dùng CBR cố định 4M; hiện bitrate thật trên nhãn |
| GPU trong Docker | tắt (profile riêng) | cần cấu hình Host | compose mặc định chạy CPU; ghi rõ trong log khi không thấy GPU |
| Server tone-mapping cho HDR | tắt (mặc định Browser tone-mapping) | tốn GPU, 4K CPU chỉ đạt 0,53–0,57× realtime `[M6]` | bày tuỳ chọn tường minh (khoá kèm lý do nếu thiếu GPU và chưa tạo trước); tự bật nếu trình duyệt không giải mã được HDR/DV |
| Số luồng mã hoá tối đa | 2 trên CPU, 4 trên GPU | hết slot thì Coordinator trả Variant sẵn có cao nhất ≤ năng lực Viewer kèm hộp thoại | báo Host (quality.md mục 21), nhãn kèm lý do |
| GOP khi tạo khi cần | 1 s | bitrate cao hơn | đổi được ở cấu hình nâng cao |
| Grace period giữ encoder | 15 s | tốn tài nguyên nếu phòng rỗng | dừng ngay khi phòng không còn ai |

## 8. Đề xuất

1. **Tạo khi cần là mặc định, tạo trước là tuỳ chọn** (§5.1 C).
2. **GPU là tuỳ chọn qua profile compose**, NVENC trên Windows, VAAPI/QSV trên Linux (§5.3 B).
3. **Tone-map ở trình duyệt trước**, server sau (§5.2 C).
4. **VariantRegistry đếm tham chiếu theo `VariantKey`**, ring buffer segment, GOP 1 s, grace 15 s (§6).

## 9. Ngưỡng đề xuất (named constant)

| Tên | Giá trị | Nguồn |
| --- | --- | --- |
| `VariantJoinGopSeconds` | 1 | độ trễ vào giữa chừng; lựa chọn UX đổi bitrate lấy join nhanh |
| `VariantGracePeriodMs` | 15 000 | tránh dựng lại encoder khi Viewer chuyển/seek; lựa chọn UX |
| `MaxEncodeSlotsCpu` | 2 | `[M4]`: 4 luồng libx264 chỉ nhanh hơn 1,31× |
| `MaxEncodeSlotsGpu` | 4 | `[M4]`: 4 luồng NVENC vẫn gần tuyến tính; đo lại trên GPU khác |
| `ServerToneMapMinGpu` | có GPU + Viewer không tone-map được | `[M6]`: 4K CPU chậm hơn realtime |
| `PreEncodeDefaultHeight` | 720 | dưới gốc, không upscale (quality.md mục 4); *lựa chọn UX* |

## 10. Câu hỏi còn mở

1. **Chất lượng NVENC so với libx264 ở cùng bitrate** chưa đo (cần VMAF/SSIM trên nội dung dài, và mắt người). Hiện chỉ biết dung lượng khác 4× ở cấu hình đo được.
2. **GPU thật cho tone-map**: `tonemap_opencl` và `libplacebo` GPU chưa chạy được trên máy này `[M6]`; cần đo lại trên máy có OpenCL/Vulkan hoạt động.
3. **Màn HDR thật**: chưa đo được việc trình duyệt tone-map HDR10 ra màn SDR đúng hay sai màu (cần màn hình và người xem).
4. **VAAPI/QSV trong Docker trên Linux host** chưa đo được (máy này là Windows host) `[M5]`.
5. **Độ trễ đầy đủ** của tạo khi cần (tới frame đầu tiên trên màn Viewer) chưa đo — thuộc #54 và #68.

## 11. Giới hạn và hướng mở rộng

Mỗi phép đo chạy một lần trên một máy; thời gian khởi động tiến trình ffmpeg (~300 ms) là sai số chung, nên chỉ tin chênh lệch lớn. Kết quả GPU phụ thuộc model GPU và driver; phải đo lại trên máy của từng Host và ghi vào log khởi động. Phần Linux host (VAAPI/QSV) và màn HDR thật chỉ đo được trên phần cứng khác.

## 12. Story tiếp theo

> **Story: VariantRegistry dùng chung encoder giữa các Viewer**
> - `media/internal/stream/variant_registry.go`: `VariantKey`, đếm tham chiếu, slot mã hoá, grace period, chọn Variant không cao hơn khả năng Viewer.
> - Ring buffer segment + gắn Viewer mới vào segment mới nhất.
> - Unit test: hai Viewer cùng khoá dùng chung một encoder; hết slot thì Viewer yếu nhận Variant thấp hơn kèm lý do; người cuối rời đi thì encoder dừng sau grace period.
> - Acceptance criteria: không bao giờ có hai encoder cho cùng `VariantKey`; không bao giờ gắn Viewer vào Variant cao hơn mức họ xem được.

## 13. Nguồn

- `[S1]` NVIDIA Container Toolkit, *Docker specialized configuration* (dùng `--gpus`, `capabilities: [gpu, video]` cho NVENC): <https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/docker-specialized.html>
- `[S2]` FFmpeg filters, `zscale`, `tonemap`, `tonemap_opencl`, `libplacebo`: <https://ffmpeg.org/ffmpeg-filters.html>
- `[S3]` Jellyfin, *Hardware acceleration* (VAAPI/QSV cần `/dev/dri`, NVENC, cấu hình Docker): <https://jellyfin.org/docs/general/post-install/transcoding/hardware-acceleration/>
- `[S4]` Docker, *GPU access in Compose*: <https://docs.docker.com/compose/how-tos/gpu-support/>
- `[S5]` AMD AMF là API của driver Windows (không có trong container Linux): <https://github.com/GPUOpen-LibrariesAndSDKs/AMF>
- Số đo `[M0]`–`[M6]`: [`scripts/transcode-variants.sh`](scripts/transcode-variants.sh), chạy `all` trên máy ở §4.
