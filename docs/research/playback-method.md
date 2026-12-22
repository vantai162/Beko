# Research: Playback Method và ma trận codec theo từng Viewer

Glossary: [`CONTEXT.md`](../../CONTEXT.md) · Ngày: 2026-12-13 (đính chính kỹ thuật & bổ sung trade-off: 2026-12-21, [#128](https://github.com/vantai162/Beko/issues/128)) · Issue: [#51](https://github.com/vantai162/Beko/issues/51)

Câu hỏi: với mỗi Viewer và mỗi track, khi nào Direct Play, Remux, Transcode (chỉ âm thanh hay cả hình)? Và dò khả năng
phát thế nào cho đúng?

Quy ước trong file:

- Mỗi khẳng định có nguồn `[Sx]` (danh sách URL ở cuối) hoặc `[R0]` (phép đo tự làm, tái hiện được bằng code trong repo).
- Nguồn không phải primary được đánh dấu *(thứ cấp)*.
- Con số do file này tự tính từ số có nguồn được ghi là *suy ra*.

---

## 1. TL;DR

1. **Ba API không tương đương, và chỉ một cái dùng được để quyết định.** Trong đo [R0] trên Chrome 158 và Edge 159:
   `canPlayType` trả `probably` cho mọi thứ 4 codec hình trong mọi container (kể cả MKV), `MediaSource.isTypeSupported`
   chỉ khác ở MKV (`false`), còn `mediaCapabilities.decodingInfo` là cái duy nhất phân biệt được HDR, Dolby Vision và
   codec âm thanh. → **`decodingInfo` là nguồn chính (`type: "media-source"` cho nhánh MSE / MKV Remux, `type: "file"`
   chỉ cho Direct Play tĩnh MP4/WebM), `isTypeSupported` kiểm khả năng nhận qua MSE, loại bỏ hoàn toàn `canPlayType`
   khỏi nhánh quyết định.**
2. **MKV mặc định Remux → fMP4 (MSE).** MKV không qua MSE ở cả Chrome và Edge [R0][S5], nên phát tĩnh không tách được
   `SourceBuffer` hình/tiếng, không đổi track và seek kém tin cậy trên file 4K lớn. → **Mặc định Remux → fMP4 (MSE) cho
   mọi file MKV**; Direct Play tĩnh chỉ dùng cho MP4/WebM đơn giản (§4.4).
3. **Dolby Vision không phát được** ở cả Chrome và Edge: `decodingInfo` không hỗ trợ cho cả profile 5, profile 8 và
   trong MKV [R0]. → Tự rơi về **Server tone-mapping** (Transcode sang SDR) là đường duy nhất.
4. **HDR cần chuỗi codec đầy đủ tham số màu và chính sách Browser vs Server tone-mapping nhất quán.** Đợt đo `[R0]` cũ
   bị báo âm tính giả với AV1/VP9 HDR do thiếu tham số `colorPrimaries`/`transferCharacteristics`/`matrixCoefficients`
   trong chuỗi `codecs=` (`av01.0.09M.10.0.110.09.16.09.0`, `vp09.02.10.10.01.09.16.09.00`). Trên màn hình SDR (dò bằng
   `matchMedia('(dynamic-range: high)')`), **mặc định dùng Browser tone-mapping** nếu trình duyệt giải mã được 10-bit HDR,
   bày **Server tone-mapping** thành tuỳ chọn tường minh (khoá kèm lý do nếu server không có GPU và chưa tạo trước) (§4.3).
5. **Âm thanh đúng như research trước và `quality.md` mục 15:** AAC/Opus/FLAC tới 8 kênh phát được ở cả hai; AC-3/E-AC-3
   chỉ Edge; DTS/DTS-HD/DTS:X/TrueHD không trình duyệt nào [R0][S4][S6][S8]. Khi phải Transcode âm thanh, ưu tiên **FLAC
   nhiều kênh cho cả nguồn lossless lẫn AC-3/E-AC-3/DTS** khi upload server cho phép, rồi tới AAC nhiều kênh trần 640
   kbit/s hoặc AAC stereo 256 kbit/s khi mạng yếu.
6. **`decodingInfo` không chặn theo tài nguyên trên máy này:** 8K HEVC, 8K AV1 và 120 fps đều trả
   `supported+smooth` [R0]. → Không được dùng nó để quyết định "máy này chịu được 4K không"; việc đó phải đo bằng phát
   thật (rớt frame), thuộc #68.
7. **Đề xuất:** bảng quyết định theo thứ tự Direct Play → Remux → Transcode âm thanh → Transcode hình, dò bằng
   `decodingInfo` per track, và luôn hiện lý do khi không Direct Play (mục 8).

---

## 2. Số đo

`[R0]`: Windows 11, Chrome 158 (`Chromium 158`), Edge 159 (`Microsoft Edge 159`), headless, máy dev. Trang
[`web/lab/codec.html`](../../../web/lab/codec.html) gọi cả ba API trên cùng danh sách tổ hợp; script
[`scripts/codec-matrix.sh`](scripts/codec-matrix.sh) chạy cả hai trình duyệt và in bảng. Đây là đo **một máy**, không phải
nguồn công bố; chạy lại trên máy khác có thể ra khác (đó chính là lý do phải dò per Viewer).

### 2.1 Hình: codec × container

| probe | contentType | Chrome canPlayType | Chrome MSE | Chrome decodingInfo | Edge canPlayType | Edge MSE | Edge decodingInfo |
| --- | --- | --- | --- | --- | --- | --- | --- |
| h264-mp4 | `video/mp4; codecs="avc1.640028"` | probably | có | supported+smooth | probably | có | supported+smooth |
| h264-mkv | `video/x-matroska; codecs="avc1.640028"` | probably | **không** | supported+smooth | probably | **không** | supported+smooth |
| hevc-mp4 | `video/mp4; codecs="hvc1.2.4.L120.B0"` | probably | có | supported+smooth | probably | có | supported+smooth |
| hevc-mkv | `video/x-matroska; codecs="hvc1.2.4.L120.B0"` | probably | **không** | supported+smooth | probably | **không** | supported+smooth |
| av1-mp4 | `video/mp4; codecs="av01.0.08M.08"` | probably | có | supported+smooth | probably | có | supported+smooth |
| av1-webm | `video/webm; codecs="av01.0.08M.08"` | probably | có | supported+smooth | probably | có | supported+smooth |
| av1-mkv | `video/x-matroska; codecs="av01.0.08M.08"` | probably | **không** | supported+smooth | probably | **không** | supported+smooth |
| vp9-mp4 | `video/mp4; codecs="vp09.00.10.08"` | probably | có | supported+smooth | probably | có | supported+smooth |
| vp9-webm | `video/webm; codecs="vp09.00.10.08"` | probably | có | supported+smooth | probably | có | supported+smooth |
| vp9-mkv | `video/x-matroska; codecs="vp09.00.10.08"` | probably | **không** | supported+smooth | probably | **không** | supported+smooth |

Đọc bảng: `canPlayType` không phân biệt được container nào đi qua MSE. `isTypeSupported` trả lời đúng câu đó. Với MKV,
cả hai trình duyệt vẫn phát được như `<video src>` (file tĩnh) nhưng **không** nhận qua MSE [R0][S5].

### 2.2 Hình: HDR và Dolby Vision

| probe | contentType | Chrome cPT | Chrome MSE | Chrome dI | Edge cPT | Edge MSE | Edge dI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| hevc-hdr10-pq-bt2020 | `video/mp4; codecs="hvc1.2.4.L150.B0"` | probably | có | supported+smooth | probably | có | supported+smooth |
| hevc-hlg-bt2020 | `video/mp4; codecs="hvc1.2.4.L150.B0"` | probably | có | supported+smooth | probably | có | supported+smooth |
| av1-hdr10-pq-bt2020 | `video/mp4; codecs="av01.0.09M.10"` | probably | có | **không** | probably | có | **không** |
| av1-hlg-bt2020 | `video/mp4; codecs="av01.0.09M.10"` | probably | có | **không** | probably | có | **không** |
| vp9-hdr10-pq-bt2020 | `video/mp4; codecs="vp09.02.10.10"` | probably | có | **không** | probably | có | **không** |
| vp9-hlg-bt2020 | `video/mp4; codecs="vp09.02.10.10"` | probably | có | **không** | probably | có | **không** |
| dolby-vision-profile5 | `video/mp4; codecs="dvhe.05.07"` | **rỗng** | không | không | **rỗng** | không | không |
| dolby-vision-profile8 | `video/mp4; codecs="dvh1.08.07"` | **rỗng** | không | không | **rỗng** | không | không |
| dolby-vision-mkv | `video/x-matroska; codecs="dvh1.08.07"` | **rỗng** | không | không | **rỗng** | không | không |

> **Đính chính chuỗi codec HDR & `type: "media-source"` (#128)**: trong bảng `[R0]` bên trên, hai cặp probe
> `av1-hdr10/hlg` (`av01.0.09M.10`) và `vp9-hdr10/hlg` (`vp09.02.10.10`) thiếu bộ tham số màu
> `colorPrimaries` (`09` = BT.2020), `transferCharacteristics` (`16` = PQ / `18` = HLG), `matrixCoefficients` (`09` =
> BT.2020 NCL) và chỉ gọi `decodingInfo({ type: "file" })`. Theo đặc tả ISOBMFF/WebM và Chromium `MediaCapabilities`,
> việc truyền chuỗi codec rút gọn (mặc định hiểu là BT.709/SDR) kèm `transferFunction: "pq"`/`colorGamut: "rec2020"` dẫn
> tới xung đột và bị từ chối nhầm. Trong `web/src/lib/playback/probe.ts` và `web/lab/codecLab.ts`, chuỗi codec HDR đã được
> chuẩn hoá thành `av01.0.09M.10.0.110.09.16.09.0` (PQ) / `.18.09.0` (HLG) và `vp09.02.10.10.01.09.16.09.00` (PQ) /
> `.18.09.00` (HLG), đồng thời gọi `type: "media-source"` cho mọi nhánh MSE/Remux.

Ba kết luận (đã đính chính):

- **HEVC HDR10/HLG phát được**, cả hai trình duyệt.
- **AV1 và VP9 HDR bắt buộc phải truyền đủ tham số màu trong chuỗi `codecs=`** kết hợp `transferFunction`/`colorGamut`
  và `type: "media-source"` khi phát qua MSE để `decodingInfo` phản ánh đúng khả năng giải mã 10-bit của máy Viewer
  (không dựa vào `canPlayType`).
- **Dolby Vision không có đường nào** ở dạng web thường. Chromium không có decoder DV trong đường phát tiêu chuẩn
  [R0]; profile 5 (không tương thích ngược HDR10) và profile 8 (tương thích) đều không hỗ trợ → tự rơi về Server
  tone-mapping.

### 2.3 Hình: tài nguyên (độ phân giải, fps)

| probe | Chrome dI | Edge dI |
| --- | --- | --- |
| hevc-4k (3840×2160) | supported+smooth | supported+smooth |
| hevc-8k (7680×4320) | supported+smooth | supported+smooth |
| av1-8k (7680×4320) | supported+smooth | supported+smooth |
| h264-120fps | supported+smooth | supported+smooth |

→ Trên máy này `decodingInfo` **không** trả `false` vì tài nguyên. Nó trả lời "codec này có decoder không", không trả
lời "máy này phát mượt được không". *Suy ra*: quyết định hạ độ phân giải/fps vì hiệu năng phải đến từ đo rớt frame
(#68), không từ API này.

### 2.4 Âm thanh: codec × số kênh

| codec (`codecs=`) | Chrome 2ch | Chrome 6ch | Chrome 8ch | Edge 2ch | Edge 6ch | Edge 8ch |
| --- | --- | --- | --- | --- | --- | --- |
| AAC (`mp4a.40.2`) | supported+smooth | supported+smooth | supported+smooth | supported+smooth | supported+smooth | supported+smooth |
| Opus (`opus`) | supported+smooth | supported+smooth | supported+smooth | supported+smooth | supported+smooth | supported+smooth |
| FLAC (`flac`) | supported+smooth | supported+smooth | supported+smooth | supported+smooth | supported+smooth | supported+smooth |
| AC-3 (`ac-3`) | **không** | **không** | **không** | supported+smooth | supported+smooth | supported+smooth |
| E-AC-3 (`ec-3`) | **không** | **không** | **không** | supported+smooth | supported+smooth | supported+smooth |
| DTS (`dtsc`) | không | không | không | không | không | không |
| DTS-HD (`dtsh`) | không | không | không | không | không | không |
| DTS:X (`dtsx`) | không | không | không | không | không | không |
| TrueHD (`mlpa`) | không | không | không | không | không | không |

(Cột 8 kênh của TrueHD ghi nguyên kết quả đo; không có ý nghĩa kỹ thuật vì cả ba cột đều không hỗ trợ.)

Khớp với research trước [S4][S6][S8]: Chrome tắt cờ AC-3/E-AC-3 trên Windows, Edge dùng decoder của Windows
[Dolby Audio Decoder, S14]; DTS và TrueHD không có decoder trong cả hai [S4][S6].

**Điểm quan trọng cho Beko:** FLAC 8 kênh phát được ở cả hai [R0][S11]. Đó là lý do đường "giữ chất lượng" cho
TrueHD/DTS-HD MA là **giải mã rồi mã hoá FLAC nhiều kênh**, không phải hạ xuống AAC.

---

## 3. Ba API: độ tin cậy từng cái

| API | Trả lời được | Không trả lời được | Dùng để |
| --- | --- | --- | --- |
| `canPlayType` | "Trình duyệt này có biết chuỗi MIME không" (rất thô) | Container có qua MSE không; HDR; số kênh; tài nguyên | **Loại bỏ hoàn toàn khỏi nhánh quyết định** (#128). Chỉ giữ trong trang lab đối chiếu lịch sử |
| `MediaSource.isTypeSupported` | "MSE có nhận mime đích (fMP4/WebM) không" | Codec có giải mã cứng mượt không; HDR; số kênh | Kiểm khả năng phát qua đường **MSE** (đặc biệt fMP4 đích khi Remux MKV) |
| `mediaCapabilities.decodingInfo` | Codec + container + độ phân giải + fps + bitrate + HDR + số kênh + samplerate, phân biệt `type: "media-source"` và `type: "file"` | Tài nguyên thật của máy (mục 2.3); màn hình HDR hay SDR | **Nguồn quyết định duy nhất cho Playback Method** per track (`matchMedia('(dynamic-range: high)')` bổ sung thông tin màn hình HDR) |

Vì sao `decodingInfo` đáng tin hơn: nó là API duy nhất nhận mô tả đầy đủ (spec Media Capabilities, [S12]) và là cái duy
nhất phân biệt được HDR và Dolby Vision trong đo [R0]. Jellyfin cũng dò như vậy nhưng vẫn dựa nhiều vào
`canPlayType` cho âm thanh [S9] — đó là chỗ Beko nên làm khác.

Một bẫy: `decodingInfo` **ném** `TypeError` khi `contentType` sai cú pháp. Phải bọc try/catch và phân biệt "không hỗ
trợ" với "khai sai" (trang lab làm việc này, ghi `error` vào JSON).

---

## 4. Bảng quyết định Playback Method

Áp cho **từng track** (hình và âm thanh riêng), cho một Viewer, với một Media File.

Thứ tự xét (dừng ở bước đầu tiên chạy được):

| # | Điều kiện | Playback Method | Ghi chú |
| --- | --- | --- | --- |
| 1 | Hình **không** `supported` (hoặc Dolby Vision, hoặc Viewer chọn Server tone-mapping hợp lệ) | **Transcode hình** (+ âm thanh nếu cần) | Bắt buộc Server tone-mapping nếu nguồn là HDR/Dolby Vision không giải mã được |
| 2 | Hình `supported` · âm thanh **không** `supported` | **Transcode âm thanh** (chỉ âm thanh) | Ưu tiên **FLAC nhiều kênh** cho cả nguồn lossless lẫn AC-3/E-AC-3/DTS khi upload cho phép (`quality.md` mục 15); nếu không → AAC nhiều kênh 640 kbit/s, hoặc AAC stereo 256 kbit/s khi mạng yếu |
| 3 | Container MP4/WebM · hình + âm thanh `supported` | **Direct Play** | Direct Play tĩnh (`type: "file"`) cho MP4/WebM đơn giản không cần tách track; `type: "media-source"` khi cần MSE |
| 4 | Container MKV · hình + âm thanh `supported` · fMP4 qua MSE (`isTypeSupported` = true) | **Remux → fragmented MP4 (MSE)** | **Mặc định cho mọi MKV** (§4.4); đổi vỏ, giữ nguyên bitstream hình/tiếng |
| 5 | Container MKV · fMP4 đích không qua được MSE | **Transcode hình** | Dự phòng khi trình duyệt không nhận fMP4 qua MSE |

### 4.1 Âm thanh: bảng chọn codec đích

| Nguồn | Chrome | Edge | Đích (theo `quality.md` mục 15) |
| --- | --- | --- | --- |
| AAC/Opus/FLAC (≤ 8 kênh) | giữ | giữ | Original (Direct Play / Remux) |
| AC-3/E-AC-3 | Transcode | giữ | Edge: Original. Chrome: **FLAC nhiều kênh** khi upload cho phép (không mất thêm chất lượng sau bước giải mã), hoặc AAC nhiều kênh trần 640 kbit/s / AAC stereo 256 kbit/s khi mạng yếu |
| DTS / DTS-HD MA / DTS:X | Transcode | Transcode | **FLAC nhiều kênh** (tới 8 kênh) khi upload cho phép [S1][S3], rồi mới tới AAC 640 kbit/s / stereo |
| TrueHD (kể cả Atmos) | Transcode | Transcode | **FLAC nhiều kênh** [S2][S3]; mất object Atmos (không trình duyệt nào giữ được) |

Trần bitrate: AAC nhiều kênh **640 kbit/s** khi nguồn ≥ 6 kênh và đích ≥ 6 kênh [S10] (`docs/product/quality.md` mục 15);
AAC stereo **256 kbit/s** khi mạng yếu (`audio-quality-model.md` [S17]: 128 kbit/s × 2 kênh). FLAC không có trần tương
tự vì là lossless; bitrate thực phải đo (N3 của [native-app-audio](native-app-audio.md)).

### 4.2 Remux: container nào, MSE hay tĩnh, seek thế nào

- **Container đích: fragmented MP4 (fMP4).** Đây là container duy nhất qua MSE ở cả hai trình duyệt mà chở được
  H.264/HEVC/AV1/VP9 + AAC/Opus/FLAC [R0][S5]. WebM cũng qua MSE nhưng chỉ với VP8/VP9/AV1 + Vorbis/Opus; không chở
  được H.264/HEVC/AAC.
- **Tách riêng đường phát:** Direct Play tĩnh qua HTTP Range cho MP4/WebM đơn giản khi cả hình và tiếng phát được và
  không cần tách track; **Remux → segmented fMP4 (MSE)** mặc định cho MKV và mọi trường hợp cần tách `SourceBuffer`
  hình/tiếng hoặc Transcode riêng âm thanh.
- **Seek file lớn 4K (> 50 GB):** dùng `-ss` trước `-i` theo keyframe / ranh giới đoạn fMP4 (`-movflags
  frag_keyframe+empty_moov+default_base_moof`) để khởi chạy/nhảy FFmpeg ngay tại điểm seek thay vì đọc lại từ đầu.

### 4.3 Phân tích trade-off nghiên cứu: Browser tone-mapping vs Server tone-mapping cho HDR trên màn SDR

Khi một Viewer mở phim 4K HDR10/HLG trên màn hình SDR (`matchMedia('(dynamic-range: high)').matches === false`), có
hai chiến lược xử lý dải sáng động:

| Tiêu chí | Browser tone-mapping (mặc định khi giải mã được 10-bit HDR) | Server tone-mapping (tuỳ chọn tường minh / fallback bắt buộc) |
| --- | --- | --- |
| **Giữ bitstream Original (`quality.md` mục 11)** | **Giữ nguyên** 10-bit HDR10/HLG gốc (Direct Play / Remux); không re-encode video | **Phá Original**: buộc Video Transcode xuống 8-bit SDR và chiếm 1 Encode Slot |
| **Tải CPU/GPU server (`[M6]` trong `transcode-variants.md`)** | **0%** chi phí xử lý màu trên server (chạy trên GPU/compositor máy Viewer) | **Rất nặng**: 4K HDR→SDR trên CPU chỉ đạt **0,53–0,57× realtime** (`zscale+hable` 3 753 ms / 2 s, `libplacebo` 3 497 ms / 2 s) → không phát nổi nếu thiếu GPU hoặc chưa tạo trước |
| **Độ trễ khởi động & ảnh hưởng `Skew`** | **Không thêm độ trễ encoder** (~0 ms pipeline transcode), không gây drift từ encode tụt nhịp | Thêm ít nhất **482–747 ms** độ trễ khởi động `[M3]` + nguy cơ tụt nhịp/rớt frame khi nhiều Viewer tranh GPU |
| **Độ đồng nhất màu sắc** | Phụ thuộc trình duyệt/OS/driver màn hình của từng Viewer (Chromium/Skia tone-map tự động, khó tinh chỉnh tham số Hable/BT.2446a) | **Đồng nhất tuyệt đối** giữa các Viewer và kiểm soát được thuật toán (Hable, BT.2446a; SSIM giữa hai thuật toán đạt `0,974` `[M6]`) |
| **Khả năng tương thích codec** | Chỉ hoạt động khi trình duyệt giải mã được 10-bit HDR (HEVC/AV1/VP9 HDR); **không** chạy được với Dolby Vision | Bắt buộc dùng làm fallback cho **Dolby Vision** và máy không giải mã được 10-bit HDR |

**Quyết định kiến trúc (chốt 2026-12-20):**
1. Dò màn hình HDR bằng `matchMedia('(dynamic-range: high)')` và khả năng giải mã bằng `decodingInfo` đủ tham số màu.
2. Màn hình HDR + giải mã được 10-bit HDR → giữ nguyên HDR passthrough (`mode: "none"`).
3. Màn hình SDR + giải mã được 10-bit HDR → **mặc định Browser tone-mapping** (`mode: "browser"`): bảo vệ mục tiêu lõi
   `Skew` thấp nhất và lời hứa giữ Original, tránh đánh sập server tự host không GPU `[M6]`. Đồng thời bày **Server
   tone-mapping** dạng tuỳ chọn tường minh cho Viewer nếu họ muốn màu chuẩn hơn — **khoá kèm lý do** khi server không có
   GPU và chưa tạo trước bản SDR (`quality.md` mục 10).
4. Trình duyệt không giải mã được HDR hoặc nguồn là **Dolby Vision** → tự rơi về **Server tone-mapping** (`mode:
   "server"`). Mọi trường hợp đều ghi rõ trạng thái thực tế trên bảng "Nguồn và đang phát".

### 4.4 Phân tích trade-off nghiên cứu: MKV Remux → fMP4 (MSE) vs Direct Play tĩnh

Phần lớn phim Blu-ray remux và anime fansub dùng container MKV. Vì Chromium không hỗ trợ MKV qua MSE (`isTypeSupported`
= `false` `[R0][S5]`), câu hỏi đặt ra là nên phát MKV như file tĩnh (`<video src>`) hay mặc định **Remux → fMP4 (MSE)**:

| Tiêu chí | Direct Play tĩnh MKV (`<video src>` + HTTP Range) | Remux → segmented fMP4 qua MSE (**mặc định cho MKV**) |
| --- | --- | --- |
| **Tách riêng hình và tiếng (`quality.md` mục 14)** | **Không tách được**: một file đơn nên nếu chỉ âm thanh là AC-3/DTS/TrueHD (rất phổ biến trong MKV) vẫn phải bỏ Direct Play | **Tách hoàn toàn** qua 2 `SourceBuffer` độc lập (`video` + `audio`): giữ nguyên hình gốc (copy) khi chỉ Transcode âm thanh sang FLAC/AAC |
| **Đổi track âm thanh & chia sẻ encoder** | Trình duyệt desktop không hỗ trợ ổn định `audioTracks` API trên `<video src>` cho MKV đa track | Đổi track âm thanh không gián đoạn và hai Viewer xem khác track tiếng vẫn dùng chung 1 `VideoVariantKey` |
| **Seek trên file 4K lớn (> 50 GB) & `Skew`** | Phụ thuộc Cues/SeekHead của MKV và cách trình duyệt ước lượng byte-range; dễ tạo vọt tải hoặc khựng làm lệch `Skew` khi cả phòng seek | Server nhảy thẳng bằng `-ss` trước `-i` theo mốc keyframe/segment, nạp đúng đoạn fMP4 ngắn tại điểm seek → kiểm soát được thời điểm hội tụ playhead |
| **Phụ đề ASS/SRT động** | Phụ đề nhúng trong MKV không trích được trực tiếp qua `<video src>` | Tách riêng phụ đề ASS/SRT phía server, vẽ độc lập bằng renderer trên trình duyệt không làm lệch `Skew` |
| **Chi phí CPU server** | 0% (chỉ I/O đĩa + mạng) | **Rất nhẹ** (chỉ `-c copy` đổi vỏ, không giải mã hay mã hoá lại; không chiếm Encode Slot) |

**Quyết định kiến trúc (chốt 2026-12-20):**
- **MKV mặc định Remux → fMP4 (MSE)** để đáp ứng đồng thời tách hình/tiếng (`quality.md` mục 14), đổi track, phụ đề ASS
  và seek tin cậy trên file 4K lớn với chi phí CPU gần như không đáng kể (không chiếm Encode Slot).
- **Direct Play tĩnh** giữ cho **MP4/WebM** đơn giản khi cả hình và tiếng đều phát trực tiếp được và không cần tách track.
- Loại bỏ hoàn toàn `canPlayType` khỏi nhánh quyết định để tránh sự thiếu nhất quán giữa `canPlayType("video/x-matroska")`
  và khả năng giải mã/MSE thực tế `[R0]`.

---

## 5. Phương án

### A. Dò per track bằng `decodingInfo`, quyết định theo bảng mục 4

- Pros: đúng nguyên tắc "per Viewer, per track, không theo tên trình duyệt" (`quality.md` mục 10); API duy nhất thấy
  HDR và Dolby Vision [R0]; không phụ thuộc User-Agent (dễ vỡ khi trình duyệt đổi).
- Cons: `decodingInfo` bất đồng bộ (mỗi track một promise); không nói gì về tài nguyên thật [R0]; cần fallback khi
  `mediaCapabilities` không có (rất cũ, ngoài phạm vi Chrome/Edge desktop).

### B. Dò bằng `canPlayType` như Jellyfin web

- Pros: đồng bộ, đơn giản, đã có tiền lệ [S9].
- Cons: **không thấy HDR, không thấy Dolby Vision** [R0]; không phân biệt được container qua MSE; `probably` không có
  nghĩa là phát được. Đã chứng minh sai bằng [R0].

### C. Đoán theo User-Agent / tên trình duyệt

- Pros: không cần chạy gì.
- Cons: vi phạm trực tiếp `quality.md` mục 10 ("không theo tên trình duyệt"); Edge có AC-3 chỉ khi Windows còn codec
  [S7], cùng một Edge trên máy khác lại không; Chrome/Edge cùng Chromium nhưng khác codec [R0].

### D. Không dò, luôn transcode về một định dạng chung (H.264 + AAC stereo)

- Pros: một đường duy nhất, không có nhánh nào vỡ; dễ test.
- Cons: mất "giữ nguyên bản gốc" (`quality.md` mục 11), mất surround, tốn CPU server cho mọi Viewer dù máy họ phát
  được; ngược nguyên tắc "chất lượng tốt nhất".

### Đề xuất

**A**, với hai bổ sung: (i) dùng `decodingInfo({ type: "media-source" })` + `isTypeSupported` cho nhánh MSE/Remux (và
`type: "file"` chỉ cho Direct Play tĩnh MP4/WebM), (ii) dùng `matchMedia('(dynamic-range: high)')` để quyết định Browser
vs Server tone-mapping, loại bỏ hoàn toàn `canPlayType` khỏi nhánh quyết định. Lý do: A là phương án duy nhất đúng được
dữ liệu [R0] ở cả ba điểm khó (HDR đủ tham số màu, Dolby Vision, âm thanh nhiều kênh), và là phương án duy nhất không dựa
vào tên trình duyệt.

---

## 6. Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Trade-off | Mitigation |
| --- | --- | --- | --- |
| Remux MKV → fMP4 (MSE) | bật (mặc định cho mọi MKV) | thêm bước đổi vỏ nhẹ phía server (không chiếm Encode Slot) | Direct Play tĩnh giữ cho MP4/WebM đơn giản (§4.4) |
| Âm thanh lossless (FLAC nhiều kênh) cho cả nguồn lossless lẫn AC-3/E-AC-3/DTS | bật khi upload server cho phép | FLAC 8 kênh tới ~9.2 Mbit/s thô *suy ra* [S3] | hạ xuống AAC 640 kbit/s nhiều kênh hoặc AAC stereo 256 kbit/s khi mạng yếu |
| Server tone-mapping cho HDR trên màn SDR | tắt (mặc định Browser tone-mapping) | tốn GPU (4K CPU chỉ đạt 0,53–0,57× realtime `[M6]`), phá Original | bày dạng tuỳ chọn tường minh (khoá kèm lý do nếu thiếu GPU và chưa tạo trước); tự bật khi trình duyệt không giải mã được HDR/Dolby Vision (§4.3) |
| Cho Viewer ép Transcode | tắt | tốn CPU server vô ích | khoá kèm lý do |

---

## 7. Ngưỡng đề xuất (named constant)

| Hằng số | Giá trị | Nguồn |
| --- | --- | --- |
| `AAC_MULTICHANNEL_MAX_BITRATE_BPS` | 640 kbit/s | [S10], `quality.md` mục 15 |
| `AAC_STEREO_MAX_BITRATE_BPS` | 256 kbit/s | `audio-quality-model.md` [S17] (128 kbit/s × 2 kênh) |
| `LOSSLESS_MAX_CHANNELS` | 8 | [S3][S11], đo [R0] |
| `DIRECT_PLAY_PROBE_TIMEOUT_MS` | 2000 (lựa chọn UX) | `decodingInfo` trả gần như tức thì [R0]; timeout chỉ để không treo UI khi trình duyệt treo |
| `REMUX_TARGET_CONTAINER` | `fragmented MP4` | [R0][S5] |

`DIRECT_PLAY_PROBE_TIMEOUT_MS` là **lựa chọn UX**, không phải số đo.

---

## 8. Câu hỏi còn mở

1. **Đánh giá cảm quan màu sắc trên màn HDR/SDR thật:** [R0] chạy headless; mặc định đã chốt là dò `matchMedia('(dynamic-range: high)')` và ưu tiên **Browser tone-mapping** trên màn SDR (bày **Server tone-mapping** dạng tuỳ chọn tường minh, khoá kèm lý do nếu thiếu GPU/bản tạo trước — §4.3). Cần thử nghiệm mắt người với các cảnh HDR 1000 nit thật để tinh chỉnh thông điệp gợi ý.
2. **Chi phí Remux MKV → fMP4:** chưa đo thời gian tới byte đầu tiên và khả năng seek. Thuộc #54 (đổi Variant giữa
   chừng) và #52 (transcode).
3. **`powerEfficient`:** đo [R0] không có probe nào trả `supported && !powerEfficient`, nên chưa biết nó có ích gì.
   Giữ nguyên, không dùng để quyết định.
4. **Dolby Vision profile 8 (tương thích HDR10):** về lý thuyết có thể phát như HDR10 nếu bỏ lớp DV. Chưa có nguồn
   chính thức nào cho Chromium; mặc định đang dùng: **coi là không phát được**, Transcode.

---

## 9. Giới hạn và hướng mở rộng

- [R0] đo **một máy**, headless. Không đại diện cho máy yếu, laptop pin, hay màn hình HDR thật. Lặp lại trên máy của
  từng Viewer là việc của app (dò lúc chạy), không phải của research này.
- Không đo được **âm thanh ra loa thật** (kênh nào ra loa nào, downmix có đúng không) vì cần người nghe và thiết bị
  loa. Thuộc M1 của [audio-quality-model](audio-quality-model.md).
- Không đo được **HDR lên màn hình HDR thật** vì cần phần cứng. Ngưỡng tone-map và độ chính xác màu phải đo trong lab
  có màn HDR.
- Không đo **Dolby Vision** trên thiết bị có hỗ trợ DV; kết luận "không phát được" chỉ đúng cho đường web tiêu chuẩn.

---

## 10. Story tiếp theo

Đề xuất tạo story (chưa tạo được vì không có quyền tạo issue trong môi trường này; ghi ở đây để người có quyền tạo):

> **Story: dò khả năng phát và chọn Playback Method cho từng Viewer**
> - Module thuần `web/src/lib/playback/capability.ts`: nhận một `TrackProbe` (codec, container, HDR, kênh) và trả một
>   `PlaybackMethod` theo bảng mục 4, có unit test cho từng nhánh.
> - Hook `useViewerCapabilities` trong `web/src/modules/player/player.hooks.ts`: chạy `decodingInfo` cho các track của
>   Source đang mở, cache theo phiên.
> - UI: thẻ "Nguồn và đang phát" hiện lý do khi không Direct Play (khoá kèm lý do, không ẩn).
> - Acceptance criteria: cùng file, Chrome và Edge cho ra Playback Method khác nhau đúng như [R0]; không đọc
>   User-Agent ở bất kỳ đâu.

---

## Nguồn

- [S1] FFmpeg, `libavcodec/dca*` (DTS/DTS-HD MA). https://ffmpeg.org/doxygen/trunk/
- [S2] FFmpeg, `libavcodec/mlpdec.c` (TrueHD, `MAX_CHANNELS 8`).
  https://ffmpeg.org/doxygen/trunk/mlpdec_8c_source.html
- [S3] xiph.org, *FLAC format specification* (tối đa 8 kênh).
  https://xiph.org/flac/format.html
- [S4] Chromium, `media/media_options.gni` (`enable_platform_ac3_eac3_audio`, `enable_platform_dts_audio`).
  https://chromium.googlesource.com/chromium/src/+/main/media/media_options.gni
- [S5] Chromium, `media/base/mime_util_internal.cc` (codec theo container MP4/Matroska/WebM).
  https://chromium.googlesource.com/chromium/src/+/main/media/base/mime_util_internal.cc
- [S6] Chromium, `media/base/audio_codecs.h` (enum `AudioCodec`, không có TrueHD).
  https://chromium.googlesource.com/chromium/src/+/main/media/base/audio_codecs.h
- [S7] Microsoft Learn, *Dolby Audio Decoder* (Media Foundation).
  https://learn.microsoft.com/en-us/windows/win32/medfound/dolby-audio-decoder
- [S8] Jellyfin Docs, *Codec Support*. https://jellyfin.org/docs/general/clients/codec-support/
- [S9] jellyfin-web, `src/scripts/browserDeviceProfile.js`.
  https://github.com/jellyfin/jellyfin-web/blob/master/src/scripts/browserDeviceProfile.js
- [S10] Jellyfin server, `EncodingHelper.cs` (`GetAudioBitrateParam`).
  https://github.com/jellyfin/jellyfin/blob/master/MediaBrowser.Controller/MediaEncoding/EncodingHelper.cs
- [S11] MDN, *Web audio codec guide*. https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/Audio_codecs
- [S12] W3C, *Media Capabilities* (`decodingInfo`, `MediaDecodingConfiguration`).
  https://w3c.github.io/media-capabilities/
- [R0] Tự đo trong repo, 2026-12-13: Windows 11, Chrome 158, Edge 159, headless; `web/lab/codec.html` +
  `docs/research/scripts/codec-matrix.sh`. Không phải nguồn công bố.
