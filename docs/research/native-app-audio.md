# Research: App native — codec âm thanh và lợi ích so với web

Glossary: [`CONTEXT.md`](../../CONTEXT.md) · Ngày: 2026-12-12 · Dựa trên:
[audio-quality-model](audio-quality-model.md) (gọi tắt **R10**), [skew-budget](skew-budget.md) (**R01**), [drift-and-resync](drift-and-resync.md) (**R02**)

Câu hỏi: Một epic **ưu tiên cuối** là app native Windows/Linux (player kiểu libmpv/FFmpeg) có mang lại gì **thật sự**
so với việc ở lại web (React trên Chrome/Edge desktop) cộng server transcode DTS/TrueHD sang FLAC nhiều kênh? Và nếu
làm thì Synchronized Playout có còn làm được như trên web không?

Quy ước trong file:

- Mỗi khẳng định có nguồn `[Sx]` (URL ở cuối). Ưu tiên: mã nguồn FFmpeg/mpv/Chromium/Electron, manual mpv, Microsoft
  Learn, repo chính thức của Jellyfin/Kodi/VLC, trang chính thức của Dolby/DTS.
- Kết quả về Chrome/Edge **không làm lại**: lấy từ R10 (bảng mục 2, đo M0). Mục này chỉ thêm cột native và cột transcode.
- Nguồn **không** phải primary được đánh dấu *(thứ cấp)*. Con số hoặc kết luận do file này tự rút ra ghi là *suy ra*.
- **N0** là phép đo tự làm trong lúc viết file (mục 9). Các phép đo khác đặt tên **N1, N2...** (không dùng M1, M2... để
  khỏi trùng với R10).
- "Bản phát hành" = tag release. Một số tính năng chỉ có trên nhánh `master` (ghi rõ), chưa nằm trong release nào tại
  ngày viết.

---

## TL;DR

1. **Về giải mã ra PCM, native không hơn web + transcode FLAC.** mpv dùng libavcodec của FFmpeg [S9]; server Beko cũng
   sẽ dùng FFmpeg để transcode. FFmpeg giải mã **DTS-HD MA lossless** (XLL) [S1], **TrueHD lossless tới 8 kênh** [S3],
   AC-3/E-AC-3 [S4]. Nhưng **không render object**: TrueHD Atmos bỏ substream thứ 4 ("non-audio data" của Atmos) [S3];
   E-AC-3 Atmos chỉ được gắn nhãn profile, không có mã giải JOC [S4][S7]; DTS:X chỉ có lớp 7.1 bed, riêng `master`
   (sau n9.1) giải thêm 4 kênh height của "standard presentation" thành 7.1.4, còn presentation có object (IMAX) không
   đụng tới [S2]. → *Suy ra*: PCM mà native mpv phát ra **giống** PCM mà server giải mã rồi đóng FLAC, trừ khi nguồn
   cần > 8 kênh (FLAC tối đa 8 kênh [S5]).
2. **Thứ duy nhất chỉ native làm được là passthrough (bitstream) sang AV receiver**, và đó cũng là **cách duy nhất giữ
   được object Atmos/DTS:X**: Dolby ghi Atmos được receiver giải mã khi player nối HDMI "with the bitstream output
   function engaged" [S34]. mpv đẩy `ac3, dts, dts-hd, eac3, truehd` qua `--audio-spdif` [S9]; WASAPI có GUID IEC 61937
   cho AC-3, E-AC-3 (kể cả Atmos), DTS, DTS-HD, DTS:X, Dolby MAT (TrueHD) [S19]. Trên Windows, non-PCM **bắt buộc**
   exclusive mode [S17], mpv tự chuyển sang exclusive khi passthrough [S15]. Chromium chỉ có đường bitstream trên
   Android, và DTS trên Windows khi tự bật cờ build [S24] (R10 mục 5).
3. **Electron/CEF/WebView2 không thoát được giới hạn codec của Chromium.** Electron bật `proprietary_codecs=true`,
   `ffmpeg_branding="Chrome"` nhưng không bật cờ AC-3/DTS [S26] → bằng Chrome. CEF mặc định **tắt** cả H.264/AAC [S27].
   Qt WebEngine cũng phải build lại với `-webengine-proprietary-codecs` [S28]. WebView2 dùng runtime Edge, Microsoft
   **không có tài liệu** về codec của nó [S29] → cần đo (N1). TrueHD không có trong enum codec của Chromium (R10 [S12]),
   nên **không shell Chromium nào phát được TrueHD**.
4. **Passthrough làm Synchronized Playout khó hơn**: (a) không đổi tốc độ mịn được trên bitstream — mpv thay
   `scaletempo2` bằng filter `drop` (bỏ/lặp nguyên frame nén, "extremely low quality") [S14][S15], display-sync kiểu
   resample bị tắt khi passthrough [S15], Kodi cũng tắt passthrough khi "Sync playback to display" [S32]; (b) độ trễ
   giải mã trong receiver không lộ ra qua WASAPI (*suy ra* từ [S20]); (c) exclusive mode "can block crucial system
   sounds, prevent interoperability with other applications" [S18] → Discord/Meet trên **cùng thiết bị ra** có thể mất
   tiếng.
5. **mpv có đủ "núm" cho Synchronized Playout khi phát PCM**: `speed` 0.01–100 với `scaletempo2` giữ cao độ [S9];
   `audio-pts` đã trừ độ trễ driver [S10][S15]; WASAPI AO tính độ trễ từ `IAudioClock::GetPosition` + QPC [S15][S20];
   đồng hồ nội bộ của mpv trên Windows là QPC [S15]; libmpv render API cho `target_time` của frame kế tiếp [S12];
   `vo-presentation-delay` (độ trễ thật tới màn hình, từ presentation feedback) **chỉ có trên `master`**, sau v0.42.0
   [S10][S11]. Điều khiển được từ ngoài qua JSON IPC (named pipe trên Windows) [S13] — Syncplay cũng điều khiển mpv như một player ngoài (R02 mục 5);
   Jellyfin Desktop thì nhúng libmpv và map `playbackRate` của SyncPlay sang `speed` [S30].
6. **Kết luận (suy ra)**: app native chỉ đáng làm cho nhóm Viewer **có AV receiver và muốn Atmos/DTS:X object**. Với tai
   nghe, loa TV, loa máy tính, web + transcode FLAC cho cùng chất lượng. Nếu làm, hướng rẻ nhất là **helper cục bộ điều
   khiển mpv qua IPC**, giữ UI web (phương án D, mục 8); hướng đầy đủ là **shell + libmpv** kiểu Jellyfin Desktop (C).
   Không nên làm "shell Chromium" chỉ để có codec (B).

---

## 1. Player native giải mã được gì (FFmpeg/libmpv)

### 1.1 Từng codec

| Codec | Decoder FFmpeg | Giải mã tới đâu | Nguồn |
| --- | --- | --- | --- |
| DTS (core) | `dca` | Đủ (lossy, bản thân DTS core là lossy) | [S1] |
| DTS-HD MA | `dca` (gốc từ libdcadec của foo86) | **Lossless**: parse core + EXSS + **XLL**, lọc XLL nếu có; lỗi XLL thì lùi về core. Có option `core_only` để chỉ giải lõi | [S1]; mpv: "lossless DTS-HD decoding via FFmpeg's new DCA decoder (based on libdcadec)" [S9] |
| DTS:X | `dca` | Bản phát hành (≤ n9.1): xuất **7.1 bed**, 4 kênh height đã bị encoder "fold" vào bed ở −3 dB [S2]. `master` (commit 2026-10-26, **không** có trong n9.1): giải height channel set của **standard presentation** → **7.1.4**, gỡ phần fold khỏi bed. Presentation thay thế mang **object** (syncword `XLL_X_IMAX`) "are not touched" | [S2] |
| Dolby TrueHD | `truehd` (mlpdec) | **Lossless**, có kiểm "Lossless check"; tối đa 8 kênh (`MAX_CHANNELS 8`) | [S3] |
| TrueHD + Atmos | `truehd` | Nhận diện profile "Dolby TrueHD + Dolby Atmos" khi có substream thứ 4; **chỉ giải tối đa 3 substream**, "the 4th is used by Dolby Atmos for non-audio data" → ra 7.1 lossless, **mất object** | [S3][S7] |
| AC-3 | `ac3` | Đủ (lossy). Không phụ thuộc codec của Windows | [S4] |
| E-AC-3 | `eac3` | Đủ; chỉ giải independent substream id 0 + dependent frame của nó, substream khác bị bỏ ("Additional substreams") | [S4] |
| E-AC-3 + Atmos (JOC) | `eac3` | Chỉ đặt `AV_PROFILE_EAC3_DDP_ATMOS` khi thấy `eac3_extension_type_a`; **không có mã giải JOC** (grep "joc" trong ac3dec/eac3dec: không có) → ra bed 5.1/7.1 | [S4][S7], *suy ra* phần "không có mã" |

Phía Dolby/DTS xác nhận cơ chế "lùi về kênh": Atmos "fully compatible for playback on conventional stereo" và hệ 5.1/7.1,
object được receiver đặt theo "descriptive metadata" (tới 128 object) [S34]; "DTS:X content is backward compatible with
the DTS-HD decoder" [S36]. TrueHD "100 percent lossless", tới 7.1 (Blu-ray: 8 kênh 24-bit/96 kHz) [S35].

### 1.2 Hệ quả (suy ra)

- Mọi player dựa trên libavcodec (mpv, Jellyfin Desktop, Plex HTPC đời mpv) có **cùng giới hạn** ở bảng trên khi giải mã
  ra PCM. Native **không** cho "Atmos thật" qua giải mã; chỉ cho 7.1 (hoặc 7.1.4 với DTS:X trên FFmpeg `master`).
- Server Beko chạy cùng FFmpeg → nếu transcode DTS-HD MA/TrueHD sang FLAC thì PCM trong FLAC **giống bit** với PCM mà mpv
  phát (cùng decoder, FLAC lossless). Cần xác nhận bằng N4.

---

## 2. Bảng codec × đường phát

Ký hiệu: **Gốc** = phát track gốc không transcode; **PT** = passthrough bitstream sang receiver.

| Codec nguồn | Chrome (Windows) | Edge (Windows) | Web + server transcode FLAC nhiều kênh | Native mpv: giải mã ra PCM | Native mpv: passthrough |
| --- | --- | --- | --- | --- | --- |
| AC-3 | Không (R10, N0) | **Gốc**, nhưng dựa vào codec AC-3 của Windows: từ Windows 11 24H2 "no longer included", chỉ còn nếu nâng cấp từ bản cũ hoặc OEM cài sẵn [S22] | FLAC của PCM đã giải (lossless *so với output decoder*, không thêm lần nén mất mát; *suy ra*) | Có [S4] | Có (`ac3`) [S9][S19] |
| E-AC-3 | Không | **Gốc** (cùng phụ thuộc như AC-3) | Như AC-3 | Có [S4] | Có (`eac3`) [S9][S19] |
| E-AC-3 + Atmos | Không | Gốc, nhưng decoder Windows chỉ giải substream 0 (R10 [S14]); object: *không có nguồn* | Bed 5.1/7.1, **mất object** [S4] | Bed, mất object [S4] | **Giữ object** nếu receiver hỗ trợ: GUID `IEC61937_DOLBY_DIGITAL_PLUS_ATMOS` [S19][S34] |
| DTS (core) | Không | Không | FLAC lossless so với output decoder | Có [S1] | Có (`dts`) [S9] |
| DTS-HD MA | Không | Không | **FLAC lossless tới 8 kênh** [S1][S5] | Lossless [S1] | Có (`dts-hd`, "receiver and OS support varies") [S9]; class driver HD Audio của Microsoft **không** liệt kê DTS-HD trong danh sách tự hỗ trợ [S19] |
| DTS:X | Không | Không | 7.1 (bản phát hành FFmpeg); 7.1.4 trên `master` nhưng FLAC chỉ 8 kênh → phải gập về 7.1 [S2][S5]; **mất object** | 7.1 hoặc 7.1.4 (`master`) [S2]; mất object | **Giữ** (nằm trong bitstream DTS-HD MA [S36]); Windows có GUID `IEC61937_DTSX_E1/E2` [S19], mpv gửi dạng DTS-HD [S15] |
| TrueHD | Không (không có trong enum Chromium, R10 [S12]) | Không | **FLAC lossless 7.1** [S3][S5] | Lossless 7.1 [S3] | Có (`truehd`), đóng gói **Dolby MAT** [S6][S19] |
| TrueHD + Atmos | Không | Không | 7.1, **mất object** [S3] | 7.1, mất object [S3] | **Giữ object**: MAT 1.0/2.0/2.1 qua IEC 61937 [S19][S34] |
| AAC / Opus / FLAC / MP3 | Gốc (R10) | Gốc (R10) | Không cần | Có | Không cần (PCM) |

Ghi chú:

- Cột Chrome/Edge đến từ R10 mục 2; **N0** (mục 9) lặp lại với **8 kênh** trên Chrome 159 và Edge 159: AC-3/E-AC-3
  `probably` + `decodingInfo` supported ở Edge, rỗng ở Chrome; DTS (`dtsc`, `dtsh`, `dtsx`) và TrueHD (`mlpa`) rỗng ở cả
  hai; FLAC/Opus 8 kênh supported ở cả hai.
- FLAC: tối đa 8 kênh, mẫu 16/24 bit, 32 bit chỉ ở chế độ `experimental` [S5]; FFmpeg ghi được FLAC vào MP4 (`fLaC`)
  [S5]; Chromium phát FLAC trong MP4 qua cả `<video>` và MSE (R10 [S11]).
- Edge AC-3 trên máy dev hiện tại là `probably` (N0); máy cài sạch Windows 11 24H2 mà OEM không cài codec có thể khác
  [S22] → server phải dò theo từng Viewer (R10 mục 6A đã đề xuất dò bằng `canPlayType`).

---

## 3. Passthrough / bitstream sang AV receiver

### 3.1 Windows (WASAPI)

- "The audio engine can mix only PCM streams. Thus, only exclusive-mode streams can have non-PCM formats", và chỉ
  non-PCM có data rate cố định [S17].
- Định dạng gửi đi mô tả bằng `WAVEFORMATEXTENSIBLE_IEC61937`, có cả thông số **trước** khi truyền và **sau** khi receiver
  giải mã [S19]. GUID có sẵn: AC-3, DTS, E-AC-3, E-AC-3 Atmos, DTS-HD, DTS:X E1/E2, Dolby MAT 1.0/2.0/2.1 (TrueHD tới
  8 kênh 24-bit/192 kHz, "up to 18 Mbps") [S19]. Class driver HD Audio của Microsoft hỗ trợ "PCM, AC3, DTS, AAC, Dolby
  Digital Plus, WMA Pro, MAT(MLP)" [S19] — **DTS-HD không có trong danh sách này**, *suy ra* phụ thuộc driver hãng.
- mpv (`ao_wasapi`): nếu format không phải PCM thì luôn mở **exclusive**; nếu format passthrough bị từ chối và không phải
  AC-3, mpv thử lại "lying and saying it is AC3"; bảng ánh xạ `S_TRUEHD → IEC61937_DOLBY_MLP`, `S_DTSHD → IEC61937_DTS_HD`
  [S15]. Nếu passthrough mở thất bại, mpv lùi về giải mã PCM [S15].
- `--audio-exclusive`: "the system is usually locked out, and only mpv will be able to output audio" [S9]. Microsoft:
  exclusive mode "can block crucial system sounds, prevent interoperability with other applications" [S18].
- `--audio-stream-silence`: receiver "often ignore initial audio sent over HDMI", lặp lại mỗi khi audio HDMI dừng rồi
  chạy lại; option này phát im lặng khi pause/seek thay vì đóng thiết bị [S9].
- Chính manual mpv cảnh báo "There is not much reason to use this. HDMI supports uncompressed multichannel PCM" [S9] —
  đúng cho kênh, **sai cho object** (object chỉ còn trong bitstream, mục 1).

### 3.2 Linux (ALSA / PipeWire)

- ALSA: mpv mở thiết bị với tham số IEC958 `AES0=NONAUDIO`, bỏ qua channel map khi passthrough [S15].
- PipeWire: enum codec IEC958 gồm PCM, DTS, AC3, MPEG, MPEG2-AAC, EAC3, **TrueHD**, **DTS-HD** [S23]; mpv `ao_pipewire`
  dựng format `audio/iec958` cho passthrough và hỗ trợ cờ exclusive của stream [S15]. Bật codec nào cho thiết bị là cấu
  hình người dùng (`iec958.codecs`); trang chính thức chỉ có enum, hướng dẫn cấu hình chỉ thấy trong issue/forum
  *(thứ cấp, không dùng làm căn cứ)*.

### 3.3 Cái gì chỉ native làm được

| Khả năng | Web (Chrome/Edge) | Native mpv |
| --- | --- | --- |
| Bitstream AC-3/E-AC-3 | Không (Chromium chỉ có đường bitstream AC-3 trên Android [S24]) | Có [S9][S15] |
| Bitstream DTS | Không với Chrome/Edge phát hành; chỉ khi tự build Chromium với `enable_platform_dts_audio` (Android, Windows) [S24] | Có |
| Bitstream DTS-HD / TrueHD (MAT) | Không (TrueHD không có trong Chromium) | Có, tùy driver/receiver [S9][S19] |
| Giữ object Atmos / DTS:X | Không | **Có, chỉ qua bitstream** [S34][S36] |

---

## 4. So với ở lại web + server transcode FLAC: mất gì

Mọi điểm dưới đây là *suy ra* từ mục 1–3 trừ khi có nguồn.

| Mất | Chi tiết | Ai bị ảnh hưởng |
| --- | --- | --- |
| **Object Atmos / DTS:X** | FFmpeg không render object [S2][S3][S4]; FLAC tối đa 8 kênh [S5] → còn 7.1. Native giải mã ra PCM cũng mất y như vậy; chỉ passthrough giữ được | Chỉ Viewer có receiver Atmos/DTS:X và loa trần |
| **Bitstream sang receiver** | Không có ở trình duyệt [S24] | Viewer muốn receiver tự giải mã (đèn "Atmos", "DTS:X" sáng) |
| **Height của DTS:X 7.1.4** | Native PCM với FFmpeg `master` ra được 7.1.4 [S2]; FLAC không chở được 12 kênh [S5]. Opus về định dạng cho tới 255 kênh (R10 [S18]) nhưng Chrome phát > 8 kênh qua `<video>`/MSE **chưa kiểm** | Rất ít Viewer (cần FFmpeg `master` + 7.1.4 PCM qua HDMI) |
| **CPU server** | Mỗi Media File DTS-HD/TrueHD phải giải mã + mã FLAC. Không có số công bố → N3. Một lần cho cả Room nếu mọi Viewer cùng nhận FLAC | Server nhà Host |
| **Độ trễ bắt đầu phát / seek** | Thêm bước transcode trước byte đầu tiên, và lại sau mỗi seek. Không có số công bố → N3 | Mọi Viewer của Media File cần transcode |
| **Băng thông** | FLAC 8 kênh 48 kHz 24 bit thô ≤ ~9.2 Mbit/s (R10); 96 kHz thì gấp đôi (*suy ra*). TrueHD gốc tới 18 Mbit/s [S19]. Tỉ lệ thực → N3 | Viewer ở xa, mạng nhà Host |
| **AC-3/E-AC-3 cho Chrome và cho Edge trên Windows không có codec** | Web cần transcode [S22]; native không (libavcodec) [S4] | Viewer Chrome, Viewer Edge trên máy 24H2 cài sạch |

Không mất (*suy ra*): **kênh và độ phân giải lossless** của DTS-HD MA/TrueHD tới 7.1 — FLAC giữ trọn.

---

## 5. Electron / WebView2 / CEF / Qt WebEngine: có thoát giới hạn codec không

| Shell | Cờ codec | Kết quả | Nguồn |
| --- | --- | --- | --- |
| **Electron** | `ffmpeg_branding = "Chrome"`, `proprietary_codecs = true` (release); ffmpeg build dạng shared để ai muốn LGPL thì thay được; **không** đặt `enable_platform_ac3_eac3_audio` hay `enable_platform_dts_audio`; danh sách patch Chromium của Electron không có patch AC-3/DTS | **Như Chrome**: H.264/AAC có, AC-3/E-AC-3/DTS/TrueHD không | [S26][S24] |
| **CEF** | Maintainer: "By default, CEF/Chromium builds have proprietary codecs (H.264/AAC) disabled", bật bằng `proprietary_codecs=true ffmpeg_branding=Chrome` | **Kém hơn Chrome** nếu dùng bản mặc định; tự build thì bằng Chrome | [S27] |
| **Qt WebEngine** (Jellyfin Desktop dùng) | MP4 chỉ được hỗ trợ khi build với `-webengine-proprietary-codecs`; "you must acquire licenses" khi phân phối | Như CEF | [S28] |
| **WebView2** | Dùng runtime Edge; trang "browser features" của Microsoft **không nói gì về codec** | **Chưa biết**. Có thể giống Edge (AC-3 qua codec Windows) nhưng chưa có nguồn; N0 thử chạy `msedgewebview2.exe` trực tiếp ở chế độ headless thì không ra kết quả → cần host thật (N1) | [S29], N0 |

Tự build Chromium (bất kỳ shell nào) với `enable_platform_dts_audio=true`: DTS có đường demux + "bitstream passthrough on
Android and Windows" [S24], phần giải mã trả về theo cờ build [S25]. AC-3 trên Windows thì vẫn dựa vào decoder của
hệ điều hành (R10 mục 2.2). **TrueHD thì không có đường nào** vì không có trong enum `AudioCodec` (R10 [S12]).
*Suy ra*: shell Chromium chỉ đáng khi chấp nhận **bảo trì bản build Chromium riêng**, và vẫn không có TrueHD → không
đáng cho mục tiêu "âm thanh phim".

---

## 6. Ảnh hưởng tới Synchronized Playout

### 6.1 Ánh xạ API web → mpv

| Nhu cầu | Web (Chrome/Edge) | mpv / libmpv | Nguồn |
| --- | --- | --- | --- |
| Vị trí phát hiện tại | `currentTime` (R02) | `time-pos` (ms qua `time-pos/full`); `audio-pts` "updates more often than once per frame" và "takes into account the audio driver delay" | [S10] |
| Độ trễ âm thanh đầu ra | `AudioContext.outputLatency`, trên Windows lấy từ `IAudioClock::GetPosition` (R01 mục 4.2) | Không có property riêng; `audio-pts = written_pts − speed × ao_get_delay()`; WASAPI AO tính delay từ `IAudioClock::GetPosition` + QPC + phần buffer chưa phát | [S15][S20] |
| Đồng hồ | `performance.now()` (R02) | `mpv_get_time_us()` / IPC `get_time_us`: "basically the system time, with an arbitrary offset"; trên Windows là `QueryPerformanceCounter` — **cùng gốc QPC** với WASAPI và DXGI | [S12][S13][S15][S20][S21] |
| Thời điểm frame lên màn hình | `requestVideoFrameCallback` (R01/R02) | (1) Render API: `mpv_render_frame_info.target_time` — thời điểm **dự định** hiển thị, cùng đơn vị với `mpv_get_time_us()`; app có thể tự chờ rồi gọi `mpv_render_context_report_swap()` lúc vsync. (2) `vo-presentation-delay`: thời điểm màn hình **thật sự** hiện frame trừ pts, từ presentation feedback; chỉ ngoài display-sync và với VO có feedback; **chỉ có trên `master`** (commit 2026-11-19, sau v0.42.0 phát hành 2026-11-05) | [S10][S11][S12] |
| Nguồn presentation feedback trên Windows | — | VO d3d11 đọc `IDXGISwapChain::GetFrameStatistics` (flip model), đổi `SyncQPCTime` ra đồng hồ mpv. Microsoft: thống kê "not reliable in many multiple monitor scenarios" | [S15][S21] |
| Thông tin màn hình | — | `display-fps` (tần số báo bởi hệ thống, không đo); `estimated-display-fps`, `vsync-jitter`, `vsync-ratio`, `mistimed-frame-count`, `vo-delayed-frame-count` (chỉ khi display-sync bật) | [S10] |
| Lệch A/V nội bộ | — | `avsync`, `total-avsync-change`; `--audio-delay` bù tay (dương = trễ audio) | [S9][S10] |
| Chỉnh tốc độ mịn (sửa Drift) | `playbackRate` + WSOLA (R02 mục 3.1) | `speed` 0.01–100; khi khác 1, `--audio-pitch-correction` (mặc định bật) chèn `scaletempo2`; `scaletempo2` tắt tiếng dưới `min-speed` 0.25, trên `max-speed` 8.0 | [S9][S14] |
| Chỉnh tốc độ tự động theo màn hình | — | `--video-sync=display-resample`: đổi tốc độ video tối đa 1% (`video-sync-max-video-change`) và thêm tối đa 0.125% cho audio (`video-sync-max-audio-change`); tốc độ thực = `speed × *-speed-correction` | [S9][S10] |
| Điều khiển từ ngoài | — | JSON IPC qua unix socket / **named pipe** trên Windows; `observe_property`; "explicitly insecure", có lệnh `run` → chỉ dùng cục bộ | [S13][S9] |

*Suy ra*: với âm thanh **PCM**, mpv cho Beko gần như mọi thứ trang web có, cộng thêm ước lượng độ trễ âm thanh trên cùng
đồng hồ QPC. Điểm yếu: thời điểm frame **thật** chỉ có trên `master`; ở bản phát hành chỉ có thời điểm **dự định**
(`target_time`) hoặc `display-fps`.

### 6.2 Passthrough phá các núm trên

- **Không time-stretch được bitstream**: khi format không phải PCM và tốc độ ≠ 1, mpv chọn filter `drop` thay vì
  `scaletempo2` [S15]; `drop` "drops or repeats audio frames", "always operates on full audio frames, because it was
  made to handle SPDIF", "extremely low quality" [S14]. Display-sync ở chế độ resample bị bỏ qua khi đang passthrough
  [S15]. Kodi: "VideoPlayer won't use passthrough audio in this case because resampling may be required" khi bật "Sync
  playback to display" [S32].
- **Bước sửa thô**: một frame AC-3 = 1536 mẫu [S8] → 32 ms ở 48 kHz (*suy ra*). Sửa Drift trên bitstream AC-3 chỉ có
  bước 32 ms, so với sửa liên tục bằng `speed`.
- **Độ trễ trong receiver không đo được bằng code**: `IAudioClock::GetPosition` báo vị trí của endpoint [S20]; phần giải
  mã/xử lý trong receiver nằm sau HDMI (*suy ra*). → Skew giữa Viewer passthrough và Viewer khác là Perceived Skew
  (R01) không bù được bằng phần mềm.
- **Seek làm mất đầu âm thanh**: receiver bỏ qua đoạn đầu sau mỗi lần dừng/chạy lại HDMI audio [S9]. Synchronized Playout
  hay seek nhỏ để sửa lệch → nên bật `--audio-stream-silence` (*suy ra*).
- **Exclusive mode** khóa thiết bị [S9][S18]: nếu Viewer dùng cùng HDMI/receiver cho Discord thì Discord mất tiếng
  (*suy ra*); voice chat của Beko nằm ở app khác (CONTEXT.md) nên đây là rủi ro sản phẩm thật.

*Suy ra cho thiết kế*: Viewer passthrough là một **"Viewer không nhích được"**: chỉ sửa được bằng seek hoặc drop frame.
Hoặc chấp nhận dead zone rộng hơn cho Viewer đó, hoặc dùng Viewer đó làm mốc cho cả Room (người khác nhích theo). Cả hai
cần đo (N6, N8).

---

## 7. Ví dụ thực tế: kiến trúc và license

| Dự án | Kiến trúc | Đồng bộ / passthrough | License | Beko học / tái dùng được gì | Nguồn |
| --- | --- | --- | --- | --- | --- |
| **Jellyfin Desktop** (repo `jellyfin-media-player` nay chuyển hướng về `jellyfin-desktop`) | "built with Qt WebEngine and libmpv"; UI là jellyfin-web chạy trong Qt WebEngine, video do libmpv vẽ | SyncPlay: player mpv khai báo `syncPlayWrapAs = 'htmlvideoplayer'`, `setPlaybackRate` → mpv `speed`; passthrough: setting đổ vào `audio-spdif`, có tùy chọn `audio-exclusive` | **GPL-2.0** | Mẫu "UI web + libmpv" sát nhất với Beko. Đọc thoải mái; chép mã thì sản phẩm phân phối phải theo GPL-2.0 | [S30] |
| **Plex Media Player** (đã ngừng, repo lưu trữ) | Qt 5 + FFmpeg + mpv | — | **GPL-2.0** | Jellyfin Desktop có cùng file `src/KonvergoPCH.h`, `src/player/PlayerComponent.cpp` → *suy ra* là fork từ đây | [S31][S30] |
| **Plex HTPC** | Mã đóng. Chỉ có forum người dùng nói nó dùng `mpv.conf` *(thứ cấp)* | — | Độc quyền | Không tái dùng được | — |
| **Kodi** | App C++ riêng; player "VideoPlayer" là client của "AudioEngine" | Tùy chọn passthrough riêng cho AC-3, E-AC-3, DTS, TrueHD, DTS-HD (+ lùi về lõi DTS); "Sync playback to display" tắt passthrough | **GPL-2.0** | Bằng chứng độc lập rằng sync-to-display và passthrough loại trừ nhau | [S32] |
| **VLC / libVLC** | VLC GPLv2+; libVLC là engine nhúng được | Không kiểm chi tiết trong file này | VLC **GPLv2+**, libVLC **LGPLv2+** ("allows embedding ... under other licenses") | Lựa chọn nếu cần license nhẹ hơn GPL | [S33] |
| **mpv / libmpv** | Lõi player, render API, JSON IPC | Như mục 6 | **GPLv2+** mặc định; build `-Dgpl=false` cho LGPLv2.1+, nhưng chính mpv ghi cờ này "does not in itself create a LGPLv2.1+ license grant" | Gọi mpv như **tiến trình riêng qua IPC** thì code Beko không phải là bản dẫn xuất (*suy ra*, không phải tư vấn pháp lý); link libmpv thì cần xem license kỹ | [S16][S13] |

---

## 8. Phương án cho epic native

Mọi đánh giá độ khó là *suy ra*. Mức: Rẻ / Trung bình / Khó / Rất khó.

### A. Không làm native: web + server transcode — **Rẻ–Trung bình** (đã có trong R10, phương án A/B)

- Pros: một client; cùng PCM với native khi giải mã (mục 1.2); FLAC giữ lossless tới 7.1; giữ được mọi núm Synchronized
  Playout của web (R02).
- Cons: mất object Atmos/DTS:X và bitstream; tốn CPU server, thêm độ trễ bắt đầu/seek (N3); Room hỗn hợp Chrome/Edge cần
  biến thể âm thanh (R10).

### B. Shell Chromium (Electron / CEF / WebView2 / Qt WebEngine) chỉ để có thêm codec — **Rất khó, không đáng**

- Pros: dùng lại nguyên React client.
- Cons: Electron = Chrome [S26]; CEF/Qt mặc định còn kém hơn [S27][S28]; muốn AC-3/DTS phải tự build Chromium [S24];
  TrueHD không thể (R10 [S12]); không passthrough TrueHD/DTS-HD. WebView2 chưa rõ (N1).

### C. Shell + libmpv (mẫu Jellyfin Desktop) — **Khó**

UI React chạy trong Qt WebEngine/CEF/WebView2; video và âm thanh do libmpv (render API) vẽ vào cùng cửa sổ.

- Pros: đủ codec + passthrough; frame timing qua render API (`target_time`, `report_swap`) [S12]; có mẫu GPL để học [S30].
- Cons: hai engine trong một app (web để vẽ UI, mpv để phát); phải tự ghép render API với cửa sổ; đóng gói/cập nhật cho
  Windows + Linux; license GPL nếu link hoặc fork; Server Stream (WebRTC) vẫn phải chạy trong phần web.

### D. Helper cục bộ + mpv điều khiển qua JSON IPC, UI vẫn là web — **Trung bình** (khuyến nghị nếu làm)

Viewer mở web Beko như thường; một helper nhỏ (ví dụ Go, cùng ngôn ngữ media server) chạy trên máy Viewer, nối với
coordinator, mở mpv (cửa sổ riêng) và điều khiển bằng IPC [S13]: `loadfile`, `seek`, `speed`, `observe_property`
`time-pos`/`audio-pts`, `get_time_us`. Syncplay cũng điều khiển mpv như một player ngoài (R02 mục 5); cơ chế cụ thể của Syncplay không kiểm trong file này.

- Pros: không đụng React client; mpv là tiến trình riêng (license nhẹ hơn, *suy ra*); đủ codec + passthrough; làm được
  từng bước (bắt đầu với Client Playback của Media File).
- Cons: cửa sổ video tách khỏi UI web; IPC không xác thực → chỉ bind cục bộ [S13]; chỉ có frame timing dự định ở bản
  phát hành (`vo-presentation-delay` cần mpv `master`) [S11]; không dùng được cho Server Stream / Virtual Browser / Host
  Screen.

### E. Native toàn phần (viết player riêng hoặc client Kodi) — **Rất khó**

Không có lợi ích nào thêm so với C/D cho câu hỏi codec (*suy ra*); bỏ.

### Kết luận: app native mang lại gì thật sự

1. **Passthrough** → receiver tự giải, **giữ object Atmos/DTS:X**. Đây là lợi ích duy nhất web không thể có [S24][S34].
2. **Không phụ thuộc codec AC-3 của Windows và không cần transcode** cho DTS/TrueHD → server nhẹ, bắt đầu phát nhanh hơn
   (độ lớn chưa đo, N3).
3. **7.1.4 PCM từ DTS:X** — chỉ với FFmpeg `master` và thiết bị nhận 12 kênh PCM; nhóm rất nhỏ [S2].

Cái giá: passthrough làm Synchronized Playout thô hơn (mục 6.2), thêm một nền tảng client, rủi ro exclusive mode chặn
voice chat. Với Viewer dùng tai nghe, loa TV hay loa máy tính, native **không** nghe khác web + FLAC (mục 1.2). → Giữ
epic ở **ưu tiên cuối**; nếu làm thì đi D trước, C chỉ khi D chứng minh có người dùng receiver thật.

---

## 9. Đo được bằng code (N0–N8)

| ID | Đo gì | Cách đo | Kết quả cần |
| --- | --- | --- | --- |
| **N0** (đã làm) | Codec 8 kênh trên Chrome/Edge; thử WebView2 runtime | Trang HTML gọi `canPlayType`, `MediaSource.isTypeSupported`, `mediaCapabilities.decodingInfo({type:'file', audio:{contentType, channels:'8'}})` với `mp4a.40.2, ac-3, ec-3, dtsc, dtsh, dtsx, mlpa, flac, opus`; chạy `chrome.exe` / `msedge.exe` / `msedgewebview2.exe` với `--headless=new --dump-dom --virtual-time-budget=5000`. Windows 11, Chrome 159.0.8154.58, Edge 159.0.4402.55, WebView2 runtime 158.0.4370.61 | Chrome: AAC/FLAC/Opus 8 kênh có; AC-3/E-AC-3/DTS*/TrueHD không. Edge: thêm AC-3/E-AC-3 (8 kênh supported). WebView2: exe không chạy độc lập ở headless, **không có kết quả** → N1 |
| N1 | Codec trong WebView2 thật | Host tối thiểu (WinForms/WPF + gói `Microsoft.Web.WebView2`) nạp cùng trang N0 | WebView2 có AC-3/E-AC-3 như Edge không |
| N2 | Codec trong Electron | `electron` bản hiện tại nạp trang N0 | Xác nhận Electron = Chrome (dự đoán từ [S26]) |
| N3 | Chi phí transcode DTS-HD MA / TrueHD (cả Atmos) → FLAC 7.1 trong fragmented MP4 | `ffmpeg -i <mẫu> -map 0:a:0 -c:a flac -f mp4 -movflags frag_keyframe+empty_moov`; ghi tốc độ (× realtime), CPU, thời gian tới fragment đầu, bitrate trung bình/đỉnh; mẫu từ bộ FATE của FFmpeg (`dts/dcadec-suite`, mẫu TrueHD) và vài phim thật của Host | Server nhà Host chịu được bao nhiêu Room; độ trễ bắt đầu/seek thêm bao nhiêu |
| N4 | FLAC có thật bit-exact so với giải mã gốc không | `ffmpeg -i gốc -map 0:a:0 -f md5 -` so với `ffmpeg -i ra.mp4 -f md5 -` (cùng sample format) | Trùng md5 → khẳng định mục 1.2 |
| N5 | Độ ổn định của `audio-pts` / `time-pos` theo đồng hồ | Helper đọc IPC: `observe_property audio-pts/full`, `get_time_us` 100 lần/giây; so sánh `ao=wasapi` shared, `--audio-exclusive=yes`, `ao=null` | Jitter, độ dốc (`d audio-pts / d t` ≈ `speed`); độ trễ AO suy ra |
| N6 | Phản hồi khi chỉnh `speed` (sửa Drift) | Đặt `speed` 1.01 / 0.99 / 1.05 trong 10 s, ghi `time-pos` theo `get_time_us`; bật `-v` xem log "adding scaletempo2" / "adding drop"; lặp lại với `--audio-spdif=ac3` + `ao=null`/thiết bị PCM để thấy nhánh `drop` | Thời gian hội tụ; nhánh filter đúng như [S15] |
| N7 | Frame timing thật trên Windows | Build mpv `master`, `--vo=gpu-next --gpu-api=d3d11`, đọc `vo-presentation-delay` và `display-fps`; so với `target_time` qua render API | Có số trên máy một màn hình không; độ ổn định |
| N8 | Skew giữa hai mpv trên một máy | Hai mpv cùng file, helper lệnh "play tại T" theo `get_time_us`, nhích `speed` theo lệch `audio-pts`; log lệch theo thời gian | Skew đạt được khi PCM; so với R02 |

## 10. Giới hạn và hướng mở rộng (cần phần cứng hoặc người nghe, không bắt buộc)

- Passthrough thật với receiver: đèn Atmos/DTS:X có sáng với AC-3, E-AC-3 JOC, DTS-HD MA, DTS:X, TrueHD Atmos qua mpv
  `ao=wasapi` và PipeWire; driver GPU nào nhận DTS-HD/MAT.
- Độ trễ giải mã trong receiver (máy đo âm thanh hoặc cảm biến ánh sáng + micro) — phần Perceived Skew không bù được.
- Exclusive mode có thật sự làm Discord mất tiếng trên cùng thiết bị HDMI không; có khi Discord dùng tai nghe riêng không.
- Nghe thử `scaletempo2` ở ±1%, ±2%, ±5% và filter `drop` khi passthrough.
- `--audio-stream-silence` có giữ được đầu âm thanh sau seek trên receiver thật không.
- Downmix: 7.1 FLAC qua Chrome/Edge xuống tai nghe so với downmix của mpv (R10 mục 2.3 còn bỏ ngỏ).
- 7.1.4 PCM của DTS:X (FFmpeg `master`) qua HDMI LPCM — cần receiver nhận 12 kênh.
- Linux Edge/Chrome có AC-3 không (Dolby decoder MFT chỉ có trên Windows theo R10 [S14], *suy ra* là không) — chưa đo.

---

## Nguồn

- [S1] FFmpeg, `libavcodec/dcadec.c` (core/EXSS/XLL/LBR, option `core_only`, lùi về core khi XLL lỗi).
  https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/dcadec.c
- [S2] FFmpeg, `libavcodec/dca_xll.c` và commit `1191609d387b` "decode the height channels of the DTS:X standard
  presentation" (2026-10-26; không nằm trong tag n9.1 — GitHub compare n9.1…commit trả "diverged").
  https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/dca_xll.c ;
  https://github.com/FFmpeg/FFmpeg/commit/1191609d387b
- [S3] FFmpeg, `libavcodec/mlpdec.c` (Atmos substream 4, `max_decoded_substream`, lossless check) và `libavcodec/mlp.h`
  (`MAX_CHANNELS 8`, `MAX_SUBSTREAMS 4`). https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/mlpdec.c ;
  https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/mlp.h
- [S4] FFmpeg, `libavcodec/ac3dec.c`, `libavcodec/eac3dec.c`, `libavcodec/ac3_parser.c` (substream 0, profile Atmos từ
  `eac3_extension_type_a`). https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/ac3dec.c ;
  https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/eac3dec.c
- [S5] FFmpeg, `libavcodec/flacenc.c`, `libavcodec/flac.h` (`FLAC_MAX_CHANNELS 8`, 24 bit, 32 bit experimental),
  `libavformat/movenc.c` (tag `fLaC`). https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/flacenc.c ;
  https://github.com/FFmpeg/FFmpeg/blob/master/libavformat/movenc.c
- [S6] FFmpeg, `libavformat/spdifenc.c` (IEC 61937, đóng gói TrueHD vào MAT, DTS-HD).
  https://github.com/FFmpeg/FFmpeg/blob/master/libavformat/spdifenc.c
- [S7] FFmpeg, `libavcodec/profiles.c` ("DTS-HD MA + DTS:X", "Dolby Digital Plus + Dolby Atmos", "Dolby TrueHD + Dolby
  Atmos"). https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/profiles.c
- [S8] FFmpeg, `libavcodec/ac3defs.h` (`AC3_FRAME_SIZE = 6 × 256`).
  https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/ac3defs.h
- [S9] mpv manual, `DOCS/man/options.rst` (`--speed`, `--audio-pitch-correction`, `--audio-exclusive`, `--audio-spdif`,
  `--audio-delay`, `--audio-buffer`, `--audio-stream-silence`, `--video-sync`, `--video-sync-max-*`,
  `--video-timing-offset`, `--display-fps-override`, `--input-ipc-server`).
  https://github.com/mpv-player/mpv/blob/master/DOCS/man/options.rst
- [S10] mpv manual, `DOCS/man/input.rst` (property `time-pos`, `audio-pts`, `avsync`, `total-avsync-change`,
  `display-fps`, `estimated-display-fps`, `vsync-jitter`, `vsync-ratio`, `mistimed-frame-count`,
  `vo-delayed-frame-count`, `audio-speed-correction`, `display-sync-active`, `vo-presentation-delay`).
  https://github.com/mpv-player/mpv/blob/master/DOCS/man/input.rst
- [S11] mpv, commit `f5e41aa1` "vo: expose the presentation delay of timed frames as a property" (2026-11-19), commit
  `dbc10cbb` "vo: time frames at their pts on a display that shows presents exactly" (2026-11-19), release v0.42.0
  (2026-11-05). https://github.com/mpv-player/mpv/commit/f5e41aa18436ad41f7b22e4c6de8ed5ccacdc840 ;
  https://github.com/mpv-player/mpv/commit/dbc10cbb6b9f9409ee8d8301bd6a2abdfc4a45bb ;
  https://github.com/mpv-player/mpv/releases/tag/v0.42.0
- [S12] libmpv, `include/mpv/render.h` (`MPV_RENDER_PARAM_NEXT_FRAME_INFO`, `target_time`,
  `MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME`, `mpv_render_context_report_swap`) và `include/mpv/client.h`
  (`mpv_get_time_us/ns`). https://github.com/mpv-player/mpv/blob/master/include/mpv/render.h ;
  https://github.com/mpv-player/mpv/blob/master/include/mpv/client.h
- [S13] mpv manual, `DOCS/man/ipc.rst` (JSON IPC, named pipe, "explicitly insecure", `get_time_us`, `observe_property`).
  https://github.com/mpv-player/mpv/blob/master/DOCS/man/ipc.rst
- [S14] mpv manual, `DOCS/man/af.rst` (filter `drop`, `scaletempo2` `min-speed`/`max-speed`).
  https://github.com/mpv-player/mpv/blob/master/DOCS/man/af.rst
- [S15] mpv, mã nguồn: `audio/out/ao_wasapi.c` (`get_device_delay`), `audio/out/ao_wasapi_utils.c` (exclusive cho non-PCM,
  GUID IEC 61937, thử lại dạng AC3), `player/audio.c` (`playing_audio_pts`, lùi về PCM khi spdif lỗi), `player/video.c`
  (`using_spdif_passthrough`), `filters/f_auto_filters.c` (chọn `scaletempo2` / `drop`),
  `video/out/d3d11/context.c` (`GetFrameStatistics`), `osdep/timer-win32.c` (QPC), `audio/out/ao_alsa.c`,
  `audio/out/ao_pipewire.c`. https://github.com/mpv-player/mpv/tree/master
- [S16] mpv, `Copyright` (GPLv2+ mặc định, LGPLv2.1+ khi `-Dgpl=false`).
  https://github.com/mpv-player/mpv/blob/master/Copyright
- [S17] Microsoft Learn, *Device Formats* (Core Audio). https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-formats
- [S18] Microsoft Learn, *Exclusive-Mode Streams*.
  https://learn.microsoft.com/en-us/windows/win32/coreaudio/exclusive-mode-streams
- [S19] Microsoft Learn, *Representing Formats for IEC 61937 Transmissions*.
  https://learn.microsoft.com/en-us/windows/win32/coreaudio/representing-formats-for-iec-61937-transmissions
- [S20] Microsoft Learn, *IAudioClock::GetPosition*.
  https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclock-getposition
- [S21] Microsoft Learn, *IDXGISwapChain::GetFrameStatistics*.
  https://learn.microsoft.com/en-us/windows/win32/api/dxgi/nf-dxgi-idxgiswapchain-getframestatistics
- [S22] Microsoft Support, *Codecs in Media Player* (AC-3 không còn đi kèm từ Windows 11 24H2).
  https://support.microsoft.com/en-au/windows/codecs-in-media-player-d5c2cdcd-83a2-4805-abb0-c6888138e456
- [S23] PipeWire, `spa/include/spa/param/audio/iec958.h` và `iec958-types.h` (enum codec IEC958).
  https://gitlab.freedesktop.org/pipewire/pipewire/-/blob/master/spa/include/spa/param/audio/iec958.h ;
  https://docs.pipewire.org/iec958_8h.html
- [S24] Chromium, `media/media_options.gni` (`enable_platform_ac3_eac3_audio`, `enable_platform_dts_audio`,
  `enable_passthrough_audio_codecs`: "Only Android and Windows actually have bitstream output implementations").
  https://chromium.googlesource.com/chromium/src/+/main/media/media_options.gni
- [S25] Chromium, `media/base/supported_types.cc` (DTS trả theo `ENABLE_PLATFORM_DTS_AUDIO`).
  https://chromium.googlesource.com/chromium/src/+/main/media/base/supported_types.cc
- [S26] Electron, `build/args/all.gn` (`ffmpeg_branding = "Chrome"`, `proprietary_codecs = true`),
  `build/args/release.gn` (`is_component_ffmpeg = true`), `build/args/ffmpeg.gn`, `patches/chromium/.patches`.
  https://github.com/electron/electron/blob/main/build/args/all.gn ;
  https://github.com/electron/electron/blob/main/build/args/release.gn
- [S27] CEF, issue #3559 (maintainer magreenblatt: codec độc quyền tắt mặc định, cờ GN để bật).
  https://github.com/chromiumembedded/cef/issues/3559
- [S28] Qt, *Qt WebEngine Features* — Audio and Video Codecs (`-webengine-proprietary-codecs`).
  https://doc.qt.io/qt-6/qtwebengine-features.html
- [S29] Microsoft Learn, *Browser features and WebView2* (không có mục codec).
  https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/browser-features
- [S30] Jellyfin Desktop: `README.md`, `src/player/PlayerComponent.cpp` (`speed`, `audio-spdif`, `audio-exclusive`),
  `native/mpvVideoPlayer.js` (`syncPlayWrapAs`, `setPlaybackRate`), license GPL-2.0.
  https://github.com/jellyfin/jellyfin-desktop
- [S31] Plex Media Player (archived), `README.md` (Qt 5.9.5, FFmpeg, mpv), license GPL-2.0.
  https://github.com/plexinc/plex-media-player
- [S32] Kodi, `system/settings/settings.xml` (`audiooutput.*passthrough`, `videoplayer.usedisplayasclock`),
  `addons/resource.language.en_gb/resources/strings.po` (#13510, #36166, #36368), `LICENSE.md` (GPL-2.0).
  https://github.com/xbmc/xbmc/blob/master/system/settings/settings.xml ;
  https://github.com/xbmc/xbmc/blob/master/addons/resource.language.en_gb/resources/strings.po
- [S33] VideoLAN, VLC `README.md` (VLC GPLv2+, libVLC LGPLv2+). https://code.videolan.org/videolan/vlc
- [S34] Dolby Professional, *Dolby Atmos for the Home*. https://professional.dolby.com/tv/home/dolby-atmos/
- [S35] Dolby Professional, *Dolby TrueHD*. https://professional.dolby.com/tv/dolby-truehd/
- [S36] DTS, *Welcome to DTS:X – Open, Immersive and Flexible Object-Based Audio…* (09/04/2015).
  https://dts.com/insights/welcome-to-dtsx-open-immersive-and-flexible-object-based-audio-coming-to-cinema-and-home/
- [N0] Tự đo trên máy dev, 2026-12-12: Windows 11, Chrome 159.0.8154.58, Edge 159.0.4402.55, WebView2 runtime
  158.0.4370.61, headless. Không phải nguồn công bố.
