# Transcode và Variant: tạo trước hay khi cần, GPU trong Docker, HDR

> Research cho [#52](https://github.com/vantai162/Beko/issues/52) (Epic [#49](https://github.com/vantai162/Beko/issues/49)). Mở khoá #56, #57, #72.
> Số đo tái hiện bằng [`scripts/transcode-variants.sh`](scripts/transcode-variants.sh); ký hiệu `[Mn]` ở §4, nguồn ở §11.

## 1. Câu hỏi

1. Tạo Variant **trước** hay **khi cần**? Đo dung lượng, thời gian, và độ trễ khởi động encoder.
2. GPU trong Docker: NVENC, QSV, VAAPI, AMF — cái nào chạy trong `docker compose`, cấu hình gì, trên Windows host và Linux host?
3. Tone-map HDR ở server hay để trình duyệt?
4. Làm sao nhiều Viewer **dùng chung** một Variant đang chạy?

Ràng buộc nghiệp vụ đã chốt ([quality.md](../product/quality.md)): mục 6 (tạo trước hay không là lựa chọn của Host/admin, hệ quả phải nói ra), 11 (giữ gốc, không giữ được thì nói rõ đổi gì), 24 (không bắt Viewer chờ vì server bận; hết sức mã hoá thì dùng chung Variant đang chạy).

## 2. Tóm tắt kết luận

1. **Tạo khi cần là mặc định; tạo trước là tuỳ chọn của Host.** Độ trễ tới byte đầu tiên khi tạo khi cần đo được **277–631 ms** `[M3]` — đủ nhỏ để Viewer không phải chờ nếu Sync Policy giữ họ ở trạng thái Joining trong lúc đó. Tạo trước chỉ thắng ở chỗ triệt tiêu độ trễ đó và ổn định khi seek nhiều lần.
2. **GPU nhanh hơn CPU khi có nhiều luồng cùng lúc, không hơn khi chỉ một luồng.** Một luồng 720p: libx264 nhanh hơn NVENC (434 ms so với 812 ms cho 10 s nội dung) `[M4]`. Bốn luồng cùng lúc: NVENC gần như tuyến tính (1 139 ms cho 4 luồng) còn libx264 bão hoà (1 325 ms cho 4 luồng, chỉ 1,31× thông lượng của một luồng) `[M4]`. Phòng 4–5 người xem cùng một file là trường hợp nhiều luồng → GPU là tài nguyên đúng để dành.
3. **GPU trong Docker chỉ được NVENC trên Windows host** (NVIDIA Container Toolkit qua `/dev/dxg`) `[M5]`. QSV/VAAPI cần `/dev/dri` của Linux, không có trên Docker Desktop Windows `[M5][S3][S4]`; AMF là API của Windows host nên không dùng được trong container Linux `[S5]`. Trên Linux host thì VAAPI/QSV là đường chính `[S3]`.
4. **Tone-map 4K HDR10 → SDR trên CPU chậm hơn realtime** (2 436 ms cho 2 s nội dung ở 4K) `[M6]` → không dùng được cho phát trực tiếp một luồng; chỉ dùng được khi tạo trước, hoặc khi có GPU. `tonemap_opencl` không mở được thiết bị OpenCL trên máy này `[M6]`.
5. **Nên để trình duyệt tone-map trước, server tone-map sau**, và luôn ghi rõ đang dùng cách nào (đúng gợi ý trong [quality.md](../product/quality.md)). Lý do: trình duyệt tone-map được miễn phí trên GPU của Viewer và không tốn tài nguyên Host; server tone-map chỉ nên bật khi Host có GPU **và** Viewer không tự làm được.
6. **Variant dùng chung = một encoder, nhiều Viewer**: khoá theo (Source, độ phân giải, codec hình, track âm thanh, chế độ HDR), đếm tham chiếu, chia sẻ qua segment ring buffer. Người đến sau nhận Variant đang chạy nếu nó không cao hơn mức máy họ xem được, kèm lý do (§8).

## 3. Phạm vi

**Trong phạm vi:** đo chi phí tạo Variant (thời gian, dung lượng, độ trễ, song song), khả năng GPU trong Docker, chi phí và chất lượng tone-map, thiết kế cơ chế dùng chung Variant.

**Ngoài phạm vi:** chọn encoder/preset cuối cùng và tuning chất lượng (thuộc story cấu hình); đổi Variant giữa chừng mượt (#54); Media Analysis fps/VFR/telecine (#53); đo Skew khi phát (#68); mạng và upload khi self-host.

## 4. Số đo

Môi trường `[M0]`: Windows 11 (win32 10.0.26300), Intel Core i9-12900H (20 luồng logic), NVIDIA GeForce RTX 3060 Laptop (6 144 MiB, driver 621.47), Intel Iris Xe (driver 31.0.101.4502), Docker 29.9.3 + Compose v5.7.1, FFmpeg 9.1 (build gyan.dev).

Tái hiện: chạy `scripts/test-media.sh` để có bộ file #50, rồi `docs/research/scripts/transcode-variants.sh all`. Mỗi phép đo chạy **một lần**; sai số lớn nhất là thời gian khởi động tiến trình ffmpeg (~300 ms, thấy rõ ở các file ngắn: mọi file ~3 s đều ra 350–600 ms bất kể encoder). Các so sánh dưới đây đều giữa các phép đo có cùng sai số đó, nên chênh lệch nhiều lần là thật, chênh lệch vài chục ms thì không.

### M1–M2: tạo trước, 720p, một luồng

`[M1]` libx264 `-preset veryfast -crf 23`, `[M2]` h264_nvenc `-preset p5 -b:v 4M`.

| File | Thời lượng | libx264 | h264_nvenc | h264_qsv |
| --- | --- | --- | --- | --- |
| source.mp4 (1080p) | 52,2 s | 5 227 ms · 5,3 MB | 2 686 ms · 21,5 MB | 3 743 ms · 20,3 MB |
| anime-23.976-ass.mkv | 52,2 s | 5 758 ms · 5,2 MB | 3 145 ms · 21,5 MB | 5 189 ms · 20,3 MB |
| multi-track.mkv | 52,2 s | 3 432 ms · 5,2 MB | 2 867 ms · 21,1 MB | 4 459 ms · 20,0 MB |
| 2160p-hevc-hdr10.mkv | 3,0 s | 760 ms · 174 KB | 1 116 ms · 870 KB | 3 493 ms · 855 KB |
| 1080p-h264-sdr.mp4 | 3,0 s | 498 ms · 179 KB | 581 ms · 769 KB | 2 221 ms · 732 KB |

Đọc bảng:
- **NVENC nhanh hơn 1,5–2× trên nội dung 1080p dài**, nhưng chậm hơn libx264 trên file 4K HDR ngắn `[M1][M2]`.
- **Dung lượng NVENC/QSV lớn 4× libx264** ở cùng 720p (CBR 4 Mbit/s so với CRF 23 ≈ 0,8 Mbit/s trên nội dung này). Đây là trade-off thật, không phải chi tiết: tạo trước bằng GPU tốn ổ đĩa gấp 4 lần.
- **Suy ra** cho một phim 2 giờ: libx264 ≈ 0,73 GB, NVENC 4 Mbit/s ≈ 2,96 GB cho mỗi mức 720p; thời gian tạo trước ≈ 12 phút (libx264, 10× realtime) hoặc ≈ 6 phút (NVENC, 19× realtime).
- QSV **chạy được trên host** nhưng chậm nhất (1–14× realtime, không ổn định giữa các file) `[M1]`.

### M3: tạo khi cần — độ trễ tới byte đầu tiên

| File | libx264 | h264_nvenc |
| --- | --- | --- |
| 1080p-h264-sdr.mp4 | 277 ms | 397 ms |
| 2160p-hevc-hdr10.mkv | 631 ms | 382 ms |

`[M3]` Đo bằng cách đọc byte đầu tiên từ pipe của ffmpeg (đã khởi động tiến trình, mở file, khởi tạo encoder, xuất frame đầu). Đây là **cận dưới** của độ trễ tạo khi cần: chưa tính demux tới điểm seek, cấp segment đầu cho trình duyệt, và bắt tay WebRTC/MSE. Nhưng nó cho biết phần "khởi động encoder" không phải nút cổ chai lớn: dù 4K HDR hay 1080p, dưới 1 giây.

### M4: số luồng mã hoá cùng lúc

10 s nguồn 1080p, ra 720p, ghi ra `null`, N luồng chạy đồng thời.

| Encoder | 1 luồng | 2 luồng | 4 luồng | Thông lượng 4 luồng / 1 luồng |
| --- | --- | --- | --- | --- |
| libx264 | 434 ms | 675 ms | 1 325 ms | **1,31×** |
| h264_nvenc | 812 ms | 843 ms | 1 139 ms | **2,85×** |

`[M4]` Đọc: libx264 đã dùng hết 20 luồng CPU cho một luồng, nên chạy 4 cùng lúc chỉ nhanh hơn 1,31× tổng cộng. NVENC gần như không tăng thời gian khi thêm luồng — đúng bản chất ASIC chuyên dụng. **Với phòng 4–5 Viewer xem cùng lúc, GPU là tài nguyên quyết định; CPU chỉ kham được 1–2 luồng 720p.**

### M5: GPU trong Docker

| Backend | Windows host | Ghi chú |
| --- | --- | --- |
| NVENC | **chạy** | `docker run --gpus all`; `nvidia-smi` trong container thấy RTX 3060 `[M5]` |
| QSV | **không** | `h264_qsv: Error creating a MFX session: -9`; container không có `/dev/dri` `[M5]` |
| VAAPI | **không** | Cần `/dev/dri/renderD*`, chỉ có trên Linux host `[S3][S4]` |
| AMF | **không** | API của driver Windows host, không có trong container Linux `[S5]` |

`[M5]` Bằng chứng đối chứng cho NVENC: cùng image, cùng lệnh, **có** `--gpus all` thì `h264_nvenc` mã hoá được; **không** có thì `Cannot load libcuda.so.1` và encoder mở thất bại. Trong container có `--gpus all`: `/dev/dxg` xuất hiện và `libcuda.so.1`/`libnvidia-ml.so.1` được mount. Đây đúng là cơ chế NVIDIA Container Toolkit mô tả `[S1]`.

Trên host (không qua Docker), cả `h264_nvenc` và `h264_qsv` đều chạy được `[M1]`.

### M6: tone-map HDR10 → SDR (4K)

Nguồn `2160p-hevc-hdr10.mkv` (3840×2160, HEVC 10-bit, PQ/BT.2020), lấy frame ở 40% độ dài (đầu file là khung đen do fade-in, nên đo ở đầu file sẽ ra ảnh đen và SSIM vô nghĩa — đã gặp và sửa khi làm).

| Cách | Thời gian cho 2 s nội dung | So với realtime |
| --- | --- | --- |
| CPU: `zscale` + `tonemap=hable` | 2 436 ms | **0,82×** |
| `libplacebo` (bt2446a) | 3 536 ms | 0,57× |
| `tonemap_opencl` | không mở được thiết bị OpenCL | — |

`[M6]` Chất lượng: SSIM giữa frame của CPU `zscale`+`hable` và `libplacebo` = **0,979** — hai cách cho kết quả gần nhau, khác biệt chủ yếu ở cách nén dải sáng. Độ sáng trung bình của nguồn (không tone-map) là YAVG 27,4.

Kết luận: **tone-map 4K trên CPU chậm hơn realtime**, tức là không thể vừa decode 4K HEVC vừa tone-map 4K vừa encode trên CPU của máy này trong một luồng. Đây là con số quyết định cho mục 3.

## 5. Phương án

### 5.1 Tạo trước hay tạo khi cần

**A. Chỉ tạo khi cần (mặc định).**
- Pros: không tốn ổ đĩa, không tốn thời gian chờ; luôn khớp nhu cầu thật; máy không GPU vẫn dùng được (CPU chậm nhưng đúng).
- Cons: độ trễ 277–631 ms cho mỗi lần bắt đầu hoặc seek `[M3]`; server yếu thì Viewer đến sau phải chờ hoặc bị Skip (đúng hệ quả mà [quality.md](../product/quality.md) mục 6 yêu cầu phải nói ra).

**B. Tạo trước toàn bộ ladder.**
- Pros: độ trễ gần 0, seek rẻ, chất lượng ổn định, không phụ thuộc GPU lúc phát.
- Cons: dung lượng × số mức (0,73 GB/phim/720p bằng libx264, ~3 GB bằng NVENC — *suy ra* từ `[M1][M2]`); phải chạy hàng đợi nền; mức thừa thì vô ích.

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

**C. Trình duyệt trước, server khi Viewer không làm được và Host có GPU (đề xuất).**
- Pros: đúng nguyên tắc giữ gốc; không tốn tài nguyên Host khi không cần; vẫn có đường lui cho máy yếu.
- Cons: hai đường, phải ghi rõ đang dùng đường nào (quality.md yêu cầu).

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

Mục 24 của [quality.md](../product/quality.md): không bắt Viewer chờ vì server bận; hết sức mã hoá thì người đến sau dùng chung Variant đang chạy, không cao hơn mức máy họ xem được, kèm lý do.

**Khoá của một Variant** (`VariantKey`, đề xuất đưa vào contract):

```
VariantKey = (sourceId, videoHeight, videoCodec, audioTrackId, audioCodecChannels, hdrMode)
```

Không đưa Viewer vào khoá: hai Viewer cùng máy xem cùng file phải dùng chung một encoder.

**Vòng đời** (`VariantRegistry` trong `media/internal/stream/`):

1. Viewer yêu cầu một `VariantKey`. Registry tra bảng.
2. **Có** → tăng tham chiếu, gắn Viewer vào ring buffer ở segment mới nhất (không phải segment đã phát qua đầu họ).
3. **Không có** → kiểm tra slot mã hoá còn trống. Còn → khởi động encoder, gán chủ sở hữu. Hết → chọn Variant đang chạy **thấp nhất mà không cao hơn** khả năng của Viewer, trả kèm lý do (`"server đang mã hoá tối đa; bạn đang xem 720p thay vì 1080p"`). Không có Variant nào phù hợp → Skip (quality.md mục 17).
4. Người cuối rời đi → giữ encoder sống thêm **một grace period** (đề xuất 15 s, để chuyển Viewer hoặc seek không phải dựng lại), rồi dừng.

**Hai chi tiết quyết định chất lượng trải nghiệm:**

- **Keyframe interval** quyết định độ trễ vào giữa chừng: người mới chỉ vào được từ keyframe kế tiếp. Đề xuất **GOP 1 s** khi tạo khi cần: đổi 100% bitrate lấy vào ngay, đúng ưu tiên "Skew thấp nhất" của dự án.
- **Variant đang chạy không cao hơn mức Viewer xem được**: nếu Viewer chỉ giải mã được 720p mà Variant đang chạy là 1080p, **không** được gắn họ vào (sẽ rớt frame). Phải có Variant thấp hơn hoặc Skip.

**Vì sao ring buffer chứ không phát lại từ đầu**: Viewer đến sau cần segment gần hiện tại để bám playhead của Room; phát lại từ đầu là việc của seek, không phải join.

## 7. Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Trade-off | Mitigation |
| --- | --- | --- | --- |
| Tạo trước Variant | tắt (tạo khi cần) | tốn ổ đĩa, hàng đợi nền | bật theo file hoặc library; hiện ước tính dung lượng và thời gian trước khi bật |
| Encoder khi có GPU | NVENC (NVIDIA) | dung lượng lớn hơn CRF 4× `[M1][M2]` | cho Host chọn CRF/bitrate; hiện bitrate thật trên nhãn |
| GPU trong Docker | tắt (profile riêng) | cần cấu hình Host | compose mặc định chạy CPU; ghi rõ trong log khi không thấy GPU |
| Tone-map HDR ở server | tắt | tốn GPU, 4K CPU không nổi `[M6]` | chỉ bật khi Viewer không tự tone-map được; nhãn ghi "đã tone-map ở server" |
| Số luồng mã hoá tối đa | 2 trên CPU, 4 trên GPU | hết slot thì Viewer dùng chung Variant thấp hơn | báo Host (quality.md mục 21), nhãn kèm lý do |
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
