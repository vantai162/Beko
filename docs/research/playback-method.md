# Research: Playback Method và ma trận codec theo từng Viewer

Glossary: [`CONTEXT.md`](../../CONTEXT.md) · Ngày: 2026-12-13 · Issue: [#51](https://github.com/vantai162/Beko/issues/51)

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
   codec âm thanh. → **`decodingInfo` là nguồn chính, `isTypeSupported` chỉ dùng để chọn đường phát (MSE hay file
   tĩnh), `canPlayType` không dùng để quyết định.**
2. **MKV là container duy nhất cần quyết định.** MKV phát được như file tĩnh (`canPlayType` = `probably`) nhưng
   **không** qua MSE ở cả hai trình duyệt [R0][S5]. → Remux sang fragmented MP4 khi cần MSE, hoặc phát tĩnh.
3. **Dolby Vision không phát được** ở cả Chrome và Edge: `canPlayType` rỗng, `decodingInfo` không hỗ trợ, cho cả
   profile 5, profile 8 và trong MKV [R0]. → Transcode (tone-map về HDR10/SDR) là đường duy nhất.
4. **HDR phụ thuộc codec, và chỉ `decodingInfo` thấy.** HEVC + PQ + BT.2020 → supported; AV1 và VP9 cùng transfer/gamut
   → **không** supported dù `canPlayType` vẫn `probably` [R0]. Tin `canPlayType` cho HDR là sai.
5. **Âm thanh đúng như research trước:** AAC/Opus/FLAC tới 8 kênh phát được ở cả hai; AC-3/E-AC-3 chỉ Edge;
   DTS/DTS-HD/DTS:X/TrueHD không trình duyệt nào [R0][S4][S6][S8]. → mọi thứ Blu-ray phải Transcode âm thanh.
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

Ba kết luận:

- **HEVC HDR10/HLG phát được**, cả hai trình duyệt.
- **AV1 và VP9 HDR không phát được** trên máy này dù SDR thì được: `decodingInfo` trả `supported: false` khi khai
  `transferFunction: "pq"/"hlg"` + `colorGamut: "rec2020"`, trong khi `canPlayType` vẫn `probably` và MSE vẫn nhận
  [R0]. Đây là bằng chứng trực tiếp rằng **chỉ `decodingInfo` biết về HDR**.
- **Dolby Vision không có đường nào** ở dạng web thường. Chromium không có decoder DV trong đường phát tiêu chuẩn
  [R0]; profile 5 (không tương thích ngược HDR10) và profile 8 (tương thích) đều rỗng.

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
| `canPlayType` | "Trình duyệt này có biết codec này không, ở mức maybe/probably" | Container có qua MSE không; HDR; số kênh; tài nguyên | **Không dùng để quyết định.** Chỉ hữu ích làm fallback khi `mediaCapabilities` không có |
| `MediaSource.isTypeSupported` | "MSE có nhận mime này không" | Codec có giải mã được không; HDR; số kênh | Chọn **đường phát**: MSE hay file tĩnh (quyết định Remux) |
| `mediaCapabilities.decodingInfo` | Codec + container + độ phân giải + fps + bitrate + HDR + số kênh + samplerate, và `smooth`/`powerEfficient` | Tài nguyên thật của máy (mục 2.3); âm thanh ra loa thật | **Quyết định Playback Method** per track |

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
| 1 | Container MP4/WebM · hình `decodingInfo.supported` · âm thanh `supported` | **Direct Play** | Không đụng tới file |
| 2 | Container MKV · hình + âm thanh `supported` · phát tĩnh được (`canPlayType` khác rỗng) | **Direct Play (file tĩnh)** | Không seek bằng MSE; seek bằng byte-range. Chỉ khi không cần đổi track/ phụ đề động |
| 3 | Container MKV · hình + âm thanh `supported` · cần MSE | **Remux → fragmented MP4** | Cùng codec, đổi vỏ. Rẻ nhất trong các bước có mặt server |
| 4 | Hình `supported` · âm thanh **không** supported | **Transcode âm thanh** (chỉ âm thanh) | FLAC nhiều kênh nếu nguồn lossless; AAC nhiều kênh nếu cần nhẹ |
| 5 | Hình **không** supported | **Transcode hình** (+ âm thanh nếu cần) | Dolby Vision, AV1/VP9 HDR trên máy này, HEVC trên máy không có decoder |

### 4.1 Âm thanh: bảng chọn codec đích

| Nguồn | Chrome | Edge | Đích |
| --- | --- | --- | --- |
| AAC/Opus/FLAC (≤ 8 kênh) | giữ | giữ | Direct Play / Remux |
| AC-3/E-AC-3 | Transcode | giữ | Edge: Direct Play. Chrome: FLAC nhiều kênh (lossless so với output decoder) hoặc AAC nhiều kênh |
| DTS / DTS-HD MA / DTS:X | Transcode | Transcode | **FLAC nhiều kênh** (lossless tới 8 kênh) [S1][S3] |
| TrueHD (kể cả Atmos) | Transcode | Transcode | **FLAC nhiều kênh** [S2][S3]; mất object Atmos (không trình duyệt nào giữ được) |

Trần bitrate: AAC nhiều kênh **640 kbit/s** khi nguồn ≥ 6 kênh và đích ≥ 6 kênh [S10] (`docs/product/quality.md` mục 15
đã chốt con số này). FLAC không có trần tương tự vì là lossless; bitrate thực phải đo (N3 của
[native-app-audio](native-app-audio.md)).

### 4.2 Remux: container nào, MSE hay tĩnh, seek thế nào

- **Container đích: fragmented MP4 (fMP4).** Đây là container duy nhất qua MSE ở cả hai trình duyệt mà chở được
  H.264/HEVC/AV1/VP9 + AAC/Opus/FLAC [R0][S5]. WebM cũng qua MSE nhưng chỉ với VP8/VP9/AV1 + Vorbis/Opus; không chở
  được H.264/HEVC/AAC.
- **MSE hay file tĩnh:** dùng **MSE** khi cần seek chính xác vào giữa chừng, đổi track, hoặc ghép phụ đề động. Dùng
  **tĩnh** khi MKV đã phát được nguyên bản và Viewer không cần đổi gì (ít chuyển động nhất, không tốn CPU server).
- **Seek:** với MSE, seek là `SourceBuffer` + fetch byte-range từ server (theo index của fMP4). Với file tĩnh, seek là
  HTTP Range trên file gốc. Remux phải ghi index đầy đủ (`-movflags frag_keyframe+empty_moov` cho luồng, `+faststart`
  cho file hoàn chỉnh) để seek được.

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

**A**, với hai bổ sung: (i) dùng `isTypeSupported` để chọn MSE hay tĩnh (quyết định Remux), (ii) `canPlayType` chỉ làm
fallback khi `mediaCapabilities` vắng mặt. Lý do: A là phương án duy nhất đúng được dữ liệu [R0] ở cả ba điểm khó
(HDR, Dolby Vision, âm thanh nhiều kênh), và là phương án duy nhất không dựa vào tên trình duyệt.

---

## 6. Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Trade-off | Mitigation |
| --- | --- | --- | --- |
| Ưu tiên Direct Play (file tĩnh MKV) thay vì Remux | bật | seek kém hơn, không đổi track/phụ đề động được | chuyển sang Remux khi Viewer đổi track hoặc seek |
| Âm thanh lossless (FLAC nhiều kênh) thay vì AAC nhiều kênh | bật khi upload server cho phép | FLAC 8 kênh tới ~9.2 Mbit/s thô *suy ra* [S3] | hạ xuống AAC 640 kbit/s khi băng thông thấp |
| Tone-map Dolby Vision/HDR thay vì từ chối phát | bật khi server có GPU | tốn CPU/GPU, có thể sai màu | phát SDR fallback, ghi rõ "đã tone-map" |
| Cho Viewer ép Transcode | tắt | tốn CPU server vô ích | khoá kèm lý do |

---

## 7. Ngưỡng đề xuất (named constant)

| Hằng số | Giá trị | Nguồn |
| --- | --- | --- |
| `AAC_MULTICHANNEL_MAX_BITRATE` | 640 kbit/s | [S10], `quality.md` mục 15 |
| `FLAC_MAX_CHANNELS` | 8 | [S3][S11], đo [R0] |
| `OPUS_FLAC_SUPPORTED_CHANNELS` | 8 | [R0] |
| `DIRECT_PLAY_PROBE_TIMEOUT_MS` | 2000 (lựa chọn UX) | `decodingInfo` trả gần như tức thì [R0]; timeout chỉ để không treo UI khi trình duyệt treo |
| `REMUX_TARGET_CONTAINER` | `fragmented MP4` | [R0][S5] |

`DIRECT_PLAY_PROBE_TIMEOUT_MS` là **lựa chọn UX**, không phải số đo.

---

## 8. Câu hỏi còn mở

1. **HDR trên máy thật:** [R0] chạy headless, nơi API trả lời theo khả năng giải mã chứ không theo màn hình. Viewer có
   màn SDR thì HDR10 "supported" vẫn có thể ra sai màu. Mặc định đang dùng: dò thêm cờ HDR của màn hình nếu trình
   duyệt có, còn không thì tone-map.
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
