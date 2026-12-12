# Research: Mô hình chất lượng âm thanh (tham khảo Spotify, YouTube)

Glossary: [`CONTEXT.md`](../../CONTEXT.md) · Ngày: 2026-12-12

Câu hỏi: Viewer (hoặc Host) có nên chọn được **chất lượng âm thanh** khi xem không? Spotify/YouTube làm thế nào, và với
Beko (Chrome/Edge desktop trên Windows, media server Go + Pion, mô hình Direct Play / Remux / Transcode kiểu Jellyfin)
thì mức nào rẻ, mức nào khó?

Quy ước trong file:

- Mỗi khẳng định có nguồn `[Sx]` (danh sách URL ở cuối). Ưu tiên: trang hỗ trợ chính thức, RFC, mã nguồn
  Chromium/libwebrtc/Pion/Jellyfin, MDN.
- Nguồn **không** phải primary được đánh dấu *(thứ cấp)* hoặc *(wiki cộng đồng)*.
- Con số do file này **tự tính** từ số có nguồn được ghi là *suy ra*.
- **[M0]** là phép đo tự làm trên máy dev (Windows 11, Chrome 159 và Edge 159, chế độ headless): một trang HTML gọi
  `canPlayType`, `MediaSource.isTypeSupported`, `navigator.mediaCapabilities.decodingInfo` và
  `RTCRtpReceiver.getCapabilities('audio')`. Đây là đo một máy, không phải nguồn công bố. Cách làm lại ở mục 7.

---

## TL;DR

1. **Spotify và YouTube Music đều cho người nghe tự chọn mức, mặc định không phải mức cao nhất, có chế độ tự động theo
   mạng.** Spotify: Low ~24, Normal ~96, High ~160, Very high ~320 kbit/s, Lossless tới 24-bit/44.1 kHz FLAC; mặc định
   Automatic, auto-adjust bật sẵn; Lossless phải tự bật trên từng thiết bị [S1][S2]. Web player của Spotify **không cho
   chọn**: AAC 128 (Free) / 256 (Premium) [S1]. YouTube Music: Low ≤48, Normal ≤128 (mặc định), High ≤256, Always High
   256 kbps, AAC và Opus, chỉ Premium được chọn [S4].
2. **YouTube (video) tách audio quality khỏi video quality, nhưng gần như không cho chọn**: chỉ có "Audio quality:
   Auto/High" cho Premium, chỉ cho music video/Art Track, 256 kbps, trên app mobile và TV; trang hỗ trợ không nhắc tới
   desktop web; menu chất lượng video không có mục audio [S5][S7]. Không ai trong ba dịch vụ cho chọn surround.
3. **Chrome/Edge desktop Windows giải mã được**: AAC, MP3, Opus, Vorbis, FLAC, PCM, kể cả nhiều kênh (5.1/7.1) [S10]
   [S18][M0]. **AC-3/E-AC-3: Edge có, Chrome không** (Chrome tắt cờ build trên Windows [S9]; Edge 159 trả
   `probably` [M0]; Jellyfin cũng ghi Edge ✅, Chrome ❌ [S15]). **DTS: không trình duyệt nào** (cờ build tắt mặc
   định [S9]). **TrueHD: không tồn tại** trong danh sách codec của Chromium [S12]. → DTS, TrueHD (và AC-3/E-AC-3 cho
   Viewer dùng Chrome) phải transcode.
4. **Client Playback giữ được track gốc bit-exact** khi codec nằm trong danh sách trên (Direct Play hoặc Remux). Không có
   cách giữ nguyên DTS/TrueHD, nhưng có thể transcode **lossless sang FLAC nhiều kênh** mà Chrome/Edge phát được (*suy
   ra* từ [S11][S18][M0]). Chọn track âm thanh thứ hai trong file bằng `audioTracks` vẫn nằm sau cờ thử nghiệm ở Chrome
   và Edge [S20] → muốn đổi track phải Remux phía server.
5. **Server Stream (WebRTC/Opus)**: Opus cho 6–510 kbit/s, đổi được trong phiên [S21][S22]. Hai bẫy: (a) Chrome giải
   mã Opus thành **mono** nếu SDP *của chính trình duyệt* không có `stereo=1` [S25][S29]; (b) libwebrtc mặc định
   32 kbit/s mỗi kênh, tức 64 kbit/s cho stereo [S24]. Stereo 128–256 kbit/s là mức rẻ, chắc chắn. **Surround qua
   WebRTC** chỉ có đường `multiopus` **không chuẩn**: Chrome có decoder nhưng không quảng bá, phải munge SDP [S26][S27];
   chưa ai trong nguồn đã đọc xác nhận chạy end-to-end → khó, cần tự đo. **Lossless qua WebRTC**: chỉ có L16 (PCM), cũng
   không quảng bá [S27][S30] → không đáng làm.
6. **Đề xuất (suy ra)**: điểm khác biệt rẻ nhất cho Beko là **"giữ âm thanh gốc" trong Client Playback** (Direct
   Play/Remux, fallback transcode âm thanh nhiều kênh hoặc FLAC), cộng với **2–3 mức Opus stereo** cho Server Stream.
   Surround/lossless qua Server Stream để sau, chỉ làm nếu đo được là chạy (mục 6, 7).

---

## 1. Spotify và YouTube cho chọn chất lượng âm thanh thế nào

### 1.1 Bảng so sánh

| | Spotify (app desktop/mobile) | Spotify web player | YouTube Music (app) | YouTube (video) |
| --- | --- | --- | --- | --- |
| Các mức | Automatic; Low ~24 kbit/s; Normal ~96; High ~160; Very high ~320; Lossless tới 24-bit/44.1 kHz FLAC [S1] | Không chọn được [S1] | Low (≤48 kbps); Normal (≤128); High (≤256); Always High (256 cố định) [S4] | Audio quality: Auto hoặc High; High = 256 kbps [S5][S6] |
| Codec | Lossless là FLAC [S1][S2]; trang hiện tại **không** nêu codec của các mức nén (xem ghi chú 1.2) | AAC 128 kbit/s (Free), AAC 256 kbit/s (Premium) [S1] | "AAC and Opus" cho mọi mức [S4] | Trang hỗ trợ không nêu codec phát. Upload khuyến nghị AAC-LC/Opus/Eclipsa Audio, 48 kHz, stereo 384 kbps, 5.1 512 kbps [S8] |
| Ai chọn | Người nghe, **theo thiết bị**; mobile/tablet tách Wi-Fi và cellular; tải về chọn riêng [S1]. Lossless: Premium, bật tay trên từng thiết bị [S2] | Cố định theo gói [S1] | Chỉ Premium; tách Wi-Fi / mobile network; tải về chọn riêng [S4] | Chỉ Premium; chỉ music video và Art Track; app mobile, TV/console; desktop web không được nhắc [S5] |
| Mặc định | Automatic, "depends on your network connection"; auto-adjust **bật sẵn** [S1]. Lossless **không** bật sẵn [S2] | — | Normal ("for your location") [S4] | Auto (TV: Auto nhắm tới high-quality khi mạng tốt) [S5] |
| Tự hạ khi mạng yếu | Có: auto-adjust "để nhạc không bị giật", tắt được trên mobile và desktop [S1] | Không nêu | Có ngầm: "Always High" là mức *không* hạ khi mạng yếu, nghĩa là các mức khác có hạ [S4] | Auto theo mạng; trần là chất lượng bản upload (upload 128 kbps thì không có 256) [S5] |
| Audio gắn với video? | — | — | — | **Tách**: audio quality là mục riêng, không nằm trong menu chất lượng video (Auto / Higher picture quality / Data saver / Advanced) [S5][S7] |
| Surround | Không có mức nào [S1] | Không | Không [S4] | Upload chấp nhận 5.1 [S8]; trang hỗ trợ không nói về chọn surround khi xem [S5][S7] |

Ghi chú khác có nguồn:

- Spotify ghi rõ Bluetooth "không đủ băng thông" cho lossless, khuyên dùng tai nghe có dây hoặc Spotify Connect [S2].
  Liên quan đến Beko: Viewer dùng tai nghe Bluetooth sẽ không hưởng được mức lossless (xem thêm độ trễ Bluetooth ở
  [skew-budget](skew-budget.md)).
- Spotify trần lossless 44.1 kHz/24-bit; file gửi lên cao hơn bị hạ xuống mức này [S3].
- Spotify Connect: đổi chất lượng trên thiết bị đang phát tới [S1].

### 1.2 Những gì không xác minh được

- **Codec các mức nén của Spotify app**: trang hỗ trợ hiện tại chỉ nêu bitrate [S1]. Một phiên bản cũ của trang
  "Audio file formats" (Spotify for Artists) từng liệt kê Ogg Vorbis 96/160/320, AAC 128/256, HE-AACv2 24; phiên bản
  hiện tại không còn ghi [S3]. Chỉ thấy qua kết quả tìm kiếm → *(thứ cấp, không dùng)*.
- **YouTube phát audio thành luồng riêng hay ghép với video**: không có trang chính thức nói về định dạng phân phối.
  Bằng chứng chính thức duy nhất là audio quality được đặt riêng, độc lập với độ phân giải [S5][S7].
- **YouTube Music trên web**: trang hỗ trợ chỉ mô tả app Android [S4].

### 1.3 Bài học cho Beko (suy ra)

1. Cả ba dịch vụ đều đặt chất lượng âm thanh **theo người nghe và theo thiết bị**, không theo "phòng". Với Beko, điều
   tương ứng là **theo Viewer**, không phải Host chọn cho cả Room.
2. Mặc định luôn là **Auto/Normal**, mức cao nhất là opt-in. Lossless của Spotify phải bật tay.
3. YouTube tách audio khỏi video. Beko cũng nên tách: một Viewer có thể muốn video thấp nhưng âm thanh gốc.
4. Không dịch vụ nào cho chọn surround khi nghe/xem. Nếu Beko cho "giữ 5.1/7.1 gốc" thì đó là khác biệt thật, không chỉ
   so với Discord.

---

## 2. Âm thanh phim: Chrome/Edge desktop Windows giải mã được gì

### 2.1 Bảng hỗ trợ

| Codec | Chrome (Windows) | Edge (Windows) | Nhiều kênh | Nguồn |
| --- | --- | --- | --- | --- |
| AAC (LC, HE) | Có | Có | 6 kênh: `decodingInfo` supported/smooth trên cả hai [M0] | [S10][S15][M0] |
| MP3 | Có | Có | — | [S10][M0] |
| Opus | Có (MP4, WebM, MKV) | Có | 6 và 8 kênh: supported/smooth [M0]; định dạng tới 255 kênh [S18] | [S10][S11][M0] |
| Vorbis | Có | Có | — | [S10][M0] |
| FLAC | Có (file .flac, MP4, MKV; MSE chỉ MP4) | Có | 6 kênh: supported/smooth [M0]; định dạng tới 8 kênh [S18] | [S10][S11][M0] |
| PCM | Có (trong MKV) | Có | — | [S10][S11] |
| AC-3 (Dolby Digital) | **Không** | **Có** (`probably`, cả MSE) | Edge 6 kênh: supported/smooth [M0] | [S9][S10][S15][M0] |
| E-AC-3 (Dolby Digital Plus) | **Không** | **Có** | Edge 6 kênh: supported/smooth [M0]; Jellyfin chỉ test E-AC-3 2.0 [S15] | [S9][S10][S15][M0] |
| DTS / DTS-HD / DTS:X | **Không** | **Không** | — | [S9][S10][S15][M0] |
| Dolby TrueHD (MLP) | **Không** (không có trong enum codec) | **Không** | — | [S12][M0] |
| ALAC | Không | Không | — | [S10][S15][M0] |

Container: MP4 và WebM qua cả `<video src>` lẫn MSE; MKV (`video/x-matroska`) qua `<video src>` (`canPlayType` =
`probably` với H.264 + AAC) nhưng **không** qua MSE [S11][M0]. Edge thêm AC-3 vào MKV, Chrome không [M0].

### 2.2 Vì sao Chrome không có AC-3 mà Edge có

- Chromium chỉ bật `enable_platform_ac3_eac3_audio` cho Cast và tvOS; `enable_platform_dts_audio = false`
  [S9]. Khi cờ tắt, `IsDecoderDolbyAc3Eac3Supported` trả `false`; DTS trả theo cờ build [S10].
- Khi cờ bật **trên Windows**, Chromium hỏi decoder của hệ điều hành [S10], và mã renderer có nhánh riêng cho "AC3/EAC3
  windows decoder" dẫn chiếu Dolby Audio Decoder của Microsoft [S13].
- Dolby Audio Decoder là Media Foundation transform giải mã AC-3 và E-AC-3, đầu vào 1–8 kênh, đầu ra PCM stereo/5.1/7.1
  (Windows 10), **đăng ký với cờ field-of-use**: ứng dụng phải được "unlock" mới dùng được [S14]. *Suy ra*: đây là lý
  do Edge (Microsoft) bật được còn Chrome thì không. Microsoft không có trang nào nói thẳng Edge bật cờ này; bằng chứng
  là [M0] và bảng của Jellyfin [S15].
- Giới hạn của decoder Windows: E-AC-3 có nhiều substream độc lập thì chỉ giải mã substream 0, bỏ qua mọi dependent
  substream [S14].

### 2.3 Trình duyệt xử lý nhiều kênh khi loa chỉ là stereo

Renderer của Chromium: nếu luồng có nhiều kênh hơn thiết bị, renderer giữ layout của luồng và **phía trình duyệt
downmix** về cấu hình phần cứng; nếu phần cứng sau đó đổi sang đủ kênh thì ngừng downmix [S13]. Nghĩa là gửi 5.1 cho
Viewer chỉ có tai nghe vẫn nghe được (đã downmix), không lỗi. Chất lượng downmix của Chromium so với downmix ở server:
**chưa có nguồn**.

### 2.4 Jellyfin xử lý thế nào (tham chiếu cho mô hình Beko)

- Định nghĩa: Direct Play = container, video, audio, subtitle đều tương thích; Remux = giữ nguyên codec, đổi container;
  Direct Stream = khi audio, container hoặc subtitle không được hỗ trợ; Transcode = đổi sang định dạng client xử lý
  được. Transcode audio "không nặng bằng" transcode video. Phát 5.1 trên thiết bị stereo cũng là lý do phải transcode
  audio [S15].
- Jellyfin web dò AC-3/E-AC-3 bằng `canPlayType('audio/mp4; codecs="ac-3"')` / `"ec-3"`, DTS bằng `"dts-"`/`"dts+"`;
  TrueHD chỉ bật khi app bật tay `enableTrueHd`; nếu có AC-3/E-AC-3 và trình duyệt hỗ trợ surround thì coi máy phát được
  ≥ 6 kênh; người dùng có thể giới hạn "allowed audio channels" [S16].
- Khi transcode, trần bitrate mặc định cho AAC/MP3/Opus/Vorbis/AC-3/E-AC-3: nguồn ≥ 6 kênh và đích ≥ 6 kênh → tối đa
  640 kbit/s; còn lại 128 kbit/s × số kênh; DTS: 768 kbit/s cho ≥ 6 kênh, 136 kbit/s × số kênh [S17].
- Thứ tự ưu tiên codec khi transcode cho streaming: AAC, MP3, Opus, WAV; comment trong mã ghi Opus "quá nhiều lỗi ngẫu
  nhiên" khi streaming và AAC nhận được nhiều kênh hơn MP3 [S16].

---

## 3. Server Stream: giới hạn của WebRTC/Opus

### 3.1 Bitrate

| Điều | Giá trị | Nguồn |
| --- | --- | --- |
| Dải bitrate Opus | 6–510 kbit/s, đổi động trong phiên; WebRTC hỗ trợ toàn dải | [S21][S22][S19] |
| "Sweet spot" (frame 20 ms) | FB mono music 48–64; **FB stereo music 64–128 kbit/s** | [S22] |
| `maxaveragebitrate` | Bitrate trung bình tối đa mà **bên nhận** muốn nhận; ngoài 6000–510000 SHOULD bị bỏ qua; đổi được trong phiên | [S22] |
| Mặc định của libwebrtc (Chrome) khi không có `maxaveragebitrate` | 32 kbit/s × số kênh ở fullband → **64 kbit/s cho stereo** | [S24] |
| libwebrtc kẹp `maxaveragebitrate` | 6000–510000 | [S24] |
| Xiph khuyến nghị | "Music Streaming" stereo 64–96, "Music Storage" stereo 96–128 kbit/s; 5.1: 128–256; 7.1: 256–450; "128 kb/s VBR gần như transparent" | [S32] *(wiki cộng đồng của Xiph)* |

Lưu ý cho Beko: server Beko tự mã hóa (ffmpeg/libopus) rồi gửi RTP qua Pion; Pion là Go thuần, chỉ có packetizer Opus và
ghép với encoder ngoài như ffmpeg/GStreamer [S31]. Vậy bitrate do **server** đặt; mặc định 64 kbit/s ở trên chỉ là của encoder trong Chrome, không áp cho Beko. Còn
`maxaveragebitrate` là tham số **phía nhận** khai báo [S22], server có thể đọc để tôn trọng.

Kích thước gói (*suy ra*, bytes = bitrate × thời lượng frame / 8): 128 kbit/s × 20 ms = 320 B; 256 kbit/s = 640 B;
510 kbit/s = 1275 B. Gói Opus RTP không phân mảnh nên mức 510 kbit/s ở frame 20 ms đã sát MTU Ethernet sau khi trừ
header IP/UDP/RTP/SRTP; muốn bitrate rất cao thì dùng frame 10 ms (libwebrtc hỗ trợ 10/20/40/60 ms [S24]). Cần kiểm với
MTU thực tế.

### 3.2 Stereo

- RFC 7587: rtpmap Opus **luôn** ghi `/48000/2`; stereo báo trong bitstream. `stereo=1` là **ưu tiên của bên giải
  mã** (bên nhận); không ghi thì mặc định 0 (mono). `sprop-stereo` là bên gửi báo "có thể sẽ gửi stereo" [S22].
- libwebrtc: decoder Opus **mặc định 1 kênh** (trừ khi bật field trial `WebRTC-Audio-OpusDecodeStereoByDefault`), chỉ
  thành 2 kênh nếu fmtp có `stereo=1` [S25]. Tham số nhận của kênh audio lấy từ **local description** của chính trình
  duyệt [S29].
- *Suy ra*: nếu Beko không làm gì, Chrome/Edge sẽ downmix luồng Opus stereo của server thành **mono**. Cách sửa phổ biến:
  thêm `stereo=1` vào fmtp Opus trong SDP của trình duyệt trước `setLocalDescription` (SDP munging). Đã đo [M0]:
  `RTCRtpReceiver.getCapabilities('audio')` của cả Chrome và Edge chỉ ghi `minptime=10;useinbandfec=1`, không có
  `stereo=1`. → **cần tự kiểm** bằng `getStats()` / nghe thử.

### 3.3 Nhiều kênh (5.1/7.1)

- Opus đa kênh (multistream) chuẩn hóa cho **file Ogg**: channel mapping family 1, 1–8 kênh, thứ tự Vorbis; 6 kênh = 5.1,
  8 kênh = 7.1 [S23]. RFC 7587 (RTP) **chỉ nói tới mono và stereo** [S22]. → Không có chuẩn IETF cho Opus 5.1 qua RTP.
- libwebrtc có codec riêng tên `multiopus`: 5.1 = `channel_mapping=0,4,1,2,3,5;num_streams=4;coupled_streams=2`
  (bitrate mặc định 128 kbit/s); 7.1 = `0,6,1,2,3,4,5,7;num_streams=5;coupled_streams=3` (200 kbit/s); comment ghi
  chưa đánh dấu kênh LFE [S26].
- Chrome đăng ký encoder và decoder `multiopus` nhưng bọc trong `NotAdvertisedEncoder/Decoder`: **không quảng bá** gì
  [S27]. [M0] xác nhận `getCapabilities` không có `multiopus`. *Suy ra*: muốn dùng phải tự chèn `multiopus` vào SDP của
  cả hai phía (không chuẩn, có thể đổi giữa các bản Chrome).
- Đường phát WebRTC của Chrome: renderer dùng cấu hình kênh của thiết bị ra, tối đa 8 kênh; > 8 thì rơi về stereo [S28].
- Pion: đăng ký codec tùy ý được bằng `RegisterCodec`, nhưng không có payloader cho `multiopus` (chỉ Opus, PCM,
  H.264...) [S31]. *Suy ra*: phải gửi gói RTP tự đóng (track RTP thô) thay vì track sample.
- **Không tìm thấy** nguồn chính thức nào xác nhận Chrome/Edge trên Windows phát 5.1 qua WebRTC `multiopus` end-to-end.
  → cần tự đo (M2).

### 3.4 Lossless qua WebRTC

Codec không mất dữ liệu duy nhất trong Chrome WebRTC là **L16** (PCM 16-bit), cũng **không quảng bá** [S27]; decoder
nhận 8/16/32/48 kHz [S30]. *Suy ra*: stereo 48 kHz 16-bit = 1536 kbit/s, gói 10 ms = 1920 B, vượt MTU. Không thực tế cho
Beko.

### 3.5 Thích ứng theo mạng

Opus cho đổi bitrate trong phiên [S21][S22]; với `cbr=1` vẫn đổi được bitrate tối đa để thích ứng mạng [S22]. Pion cung
cấp TWCC và bandwidth estimation dạng interceptor [S31], nhưng việc hạ bitrate âm thanh là do server Beko tự quyết.
*Suy ra*: tương ứng với Sync Policy Degrade then Skip (hạ chất lượng trước khi nhảy).

---

## 4. Client Playback giữ được track gốc tới đâu

| Âm thanh gốc trong Media File | Viewer Chrome | Viewer Edge | Cách Beko xử lý (thuật ngữ Jellyfin) |
| --- | --- | --- | --- |
| AAC / Opus / FLAC / MP3 / Vorbis (stereo hoặc nhiều kênh) | Giữ nguyên | Giữ nguyên | Direct Play nếu container hợp; Remux nếu không (vd MKV qua MSE) [S11][S15] |
| AC-3 / E-AC-3 | Không | Giữ nguyên | Chrome: Direct Stream (transcode audio, giữ video). Edge: Direct Play/Remux [S10][S15][M0] |
| DTS / DTS-HD MA | Không | Không | Transcode audio [S9][S15] |
| TrueHD (kể cả Atmos) | Không | Không | Transcode audio [S12] |
| Nhiều track âm thanh, muốn chọn track thứ 2 | `audioTracks` sau cờ thử nghiệm [S20] | Như Chrome [S20] | Remux chỉ track được chọn |

Điều làm được với chi phí thấp (*suy ra* từ các nguồn trên):

- **Giữ bit-exact**: mọi codec ở dòng 1, và AC-3/E-AC-3 cho Viewer dùng Edge. Không tốn CPU server ngoài Remux.
- **Lossless dù nguồn là TrueHD/DTS-HD MA**: giải mã ra PCM rồi mã hóa FLAC nhiều kênh. FLAC trong MP4 được Chromium hỗ
  trợ ở cả `<video>` và MSE [S11][M0], tới 8 kênh [S18]. Bitrate lớn hơn nhiều so với lossy (FLAC tối đa = PCM thô:
  48 kHz × 24 bit × 8 kênh ≈ 9.2 Mbit/s, *suy ra*, FLAC nén thấp hơn mức này). Với Client Playback mạng LAN/nhà, có thể
  chấp nhận; cần đo.
- **Lossy nhiều kênh**: AAC hoặc Opus 5.1/7.1; Jellyfin đặt trần 640 kbit/s cho ≥ 6 kênh [S17].
- **Lưu ý Room hỗn hợp**: nếu trong Room có Viewer Chrome và Viewer Edge, file AC-3 chỉ Edge phát thẳng được. Hoặc
  server phát hai biến thể âm thanh (video giống hệt, timestamp giống hệt nên không ảnh hưởng Synchronized Playout,
  *suy ra*), hoặc chọn mẫu số chung.

---

## 5. Mức độ khó: cái gì rẻ, cái gì khó

| Mức chất lượng | Client Playback | Server Stream | Ghi chú |
| --- | --- | --- | --- |
| Stereo lossy chất lượng cao | Rẻ (Direct Play hoặc transcode audio) | **Rẻ**: Opus stereo, nhớ `stereo=1` [S22][S25] | Bẫy mono là lỗi dễ mắc nhất |
| Nhiều mức stereo cho từng Viewer chọn | Rẻ (mỗi Viewer tải biến thể riêng) | **Trung bình**: mỗi mức là một lần encode riêng; server chuyển gói theo Viewer | Encode âm thanh rẻ hơn video [S15] |
| Giữ track gốc bit-exact | **Rẻ** khi codec được hỗ trợ (bảng mục 4) | Không làm được (Server Stream luôn encode lại) | Điểm mạnh riêng của Client Playback |
| Surround 5.1/7.1 | **Rẻ–trung bình** (giữ gốc, hoặc transcode AAC/Opus/FLAC nhiều kênh) | **Khó**: `multiopus` không chuẩn, munge SDP, Pion phải gửi RTP thô, chưa ai xác nhận chạy [S23][S26][S27][S31] | Cần đo M2 |
| Lossless | **Trung bình**: FLAC (giữ gốc hoặc transcode từ TrueHD/DTS-HD MA) | **Không thực tế**: L16 không quảng bá, vượt MTU [S27][S30] | Vô ích với tai nghe Bluetooth [S2] |
| Passthrough bitstream (đẩy AC-3/DTS thẳng ra receiver qua HDMI) | Khó/không: Chromium chỉ có passthrough trên Android và Windows+DTS khi bật cờ build [S9] | Không | Ngoài phạm vi |

---

## 6. Phương án cho Beko

Mọi phương án là *suy ra* từ các mục trên. Mức khó: Rẻ / Trung bình / Khó.

### A. "Âm thanh gốc khi có thể" trong Client Playback — **Rẻ** (khuyến nghị làm trước)

Server dò codec của Viewer (như Jellyfin: `canPlayType`, `MediaSource.isTypeSupported`,
`mediaCapabilities.decodingInfo` [S16]) rồi chọn Direct Play → Remux → transcode chỉ âm thanh.

- Pros: chất lượng cao nhất có thể (bit-exact, cả 5.1/7.1); CPU server gần 0 khi Direct Play/Remux; đúng mô hình
  Jellyfin mà dự án đã chọn; khác biệt rõ với Discord.
- Cons: chỉ áp cho Media File ở Client Playback; mỗi Viewer phải tải file (băng thông nhà Host); Room hỗn hợp Chrome/Edge
  cần biến thể âm thanh.

### B. Fallback âm thanh nhiều kênh cho codec trình duyệt không đọc được — **Rẻ–Trung bình**

DTS/TrueHD (và AC-3 cho Chrome) → AAC hoặc Opus giữ số kênh (Jellyfin trần 640 kbit/s cho ≥ 6 kênh [S17]), hoặc
**FLAC** nếu muốn lossless.

- Pros: Viewer vẫn có 5.1/7.1; trình duyệt tự downmix nếu chỉ có tai nghe [S13]; transcode audio nhẹ [S15].
- Cons: FLAC nhiều kênh nặng (tới ~9.2 Mbit/s thô, *suy ra*); Opus nhiều kênh trong file bị Jellyfin coi là kém ổn định
  khi streaming [S16] (chỉ là comment trong mã, chưa rõ nguyên nhân).

### C. Opus stereo chất lượng cao cố định cho Server Stream — **Rẻ**

Một luồng Opus stereo, bitrate cao (ví dụ trong vùng 128–256 kbit/s, dựa trên [S22][S32] và mức "High" 256 của YouTube
Music [S4]); bắt buộc `stereo=1` ở SDP của trình duyệt.

- Pros: một encode cho cả Room; băng thông nhỏ so với video; làm được ngay.
- Cons: mất surround; không có lựa chọn theo Viewer.

### D. Nhiều mức Opus stereo, Viewer tự chọn + Auto — **Trung bình**

Mô phỏng Spotify/YouTube Music: ví dụ Auto (mặc định), Thấp, Cao. Server encode 2–3 mức, gửi mức theo lựa chọn hoặc
theo ước lượng băng thông của Viewer.

- Pros: giống trải nghiệm người dùng đã quen [S1][S4]; khớp Sync Policy Degrade then Skip (hạ âm thanh trước).
- Cons: WebRTC không có cơ chế chuẩn để chọn mức âm thanh theo người nhận; server phải tự chuyển luồng; chuyển mức có thể
  gây tiếng lách cách → cần đo.

### E. Surround qua Server Stream bằng `multiopus` — **Khó** (chỉ làm sau khi M2 thành công)

- Pros: 5.1/7.1 cả cho Server Stream (Virtual Browser, Host Screen không có surround thì vô nghĩa; chủ yếu có ích cho
  Media File ở chế độ Server Stream).
- Cons: không chuẩn [S22][S23]; Chrome không quảng bá [S27]; munge SDP hai phía; Pion không có payloader [S31]; có thể
  vỡ khi Chrome đổi; chưa xác nhận chạy.

### F. Lossless qua Server Stream — **Không nên**

L16 không quảng bá, bitrate và kích thước gói quá lớn [S27][S30]. Ai cần lossless thì dùng Client Playback (A/B).

### Ai chọn: Host hay Viewer?

Ba dịch vụ tham khảo đều để **người nghe** chọn theo thiết bị [S1][S4][S5]. *Suy ra* cho Beko: Host chọn Delivery Mode
(theo glossary); **Viewer chọn mức âm thanh của riêng mình** (Auto / Gốc / Tiết kiệm). Host có thể đặt trần (ví dụ không
cho Server Stream surround) nhưng không nên ép mức cho người khác.

---

## 7. Cần tự đo

| ID | Đo gì | Cách đo | Kết quả cần |
| --- | --- | --- | --- |
| M0 (đã làm một phần) | Codec nào phát được | Trang HTML gọi `canPlayType`, `MediaSource.isTypeSupported`, `mediaCapabilities.decodingInfo({type:'file', audio:{contentType, channels:'6'}})`, `RTCRtpReceiver.getCapabilities('audio')`; chạy bằng `msedge.exe`/`chrome.exe --headless=new --dump-dom --virtual-time-budget=5000`. Đã chạy: Chrome 159, Edge 159, Windows 11 | Lặp lại trên máy thật của từng Viewer (không headless); thêm Windows bản N |
| M1 | Phát thật file 5.1 (AC-3, E-AC-3, AAC, Opus, FLAC) trên Chrome/Edge, với tai nghe stereo và loa 5.1 | File test có tone riêng từng kênh; nghe/ghi đầu ra; xem `chrome://media-internals` | Kênh nào ra loa nào; có downmix đúng không |
| M2 | Opus stereo và `multiopus` 5.1 qua Pion → Chrome/Edge | Server Pion gửi Opus từ ffmpeg; bản 1 có/không `stereo=1` trong SDP trình duyệt; bản 2 munge `multiopus` hai phía; kiểm `getStats()` (codec, channels) và nghe tone từng kênh | Stereo có thật không; 5.1 có chạy không, trên bản nào |
| M3 | Chuyển mức Opus giữa chừng (phương án D) | Đổi bitrate/luồng khi đang phát, ghi âm đầu ra | Có tiếng lách cách/khoảng lặng không; ảnh hưởng Skew không |
| M4 | Bitrate thực của FLAC nhiều kênh từ nguồn TrueHD/DTS-HD MA | ffmpeg chuyển vài phim mẫu, đo bitrate trung bình và đỉnh | Có chạy được qua mạng nhà của Viewer không |

---

## Nguồn

- [S1] Spotify Support, *Audio quality*. https://support.spotify.com/us/article/audio-quality/
- [S2] Spotify Newsroom, *Lossless Listening Arrives on Spotify Premium…* (10/09/2025).
  https://newsroom.spotify.com/2025-09-10/lossless-listening-arrives-on-spotify-premium-with-a-richer-more-detailed-listening-experience/
- [S3] Spotify for Artists Support, *Audio file formats for Spotify*.
  https://support.spotify.com/us/artists/article/audio-file-formats/
- [S4] YouTube Music Help, *Change your audio quality*. https://support.google.com/youtubemusic/answer/9076559
- [S5] YouTube Help, *Use your YouTube Premium benefits* (mục high-quality audio).
  https://support.google.com/youtube/answer/6308116?hl=en
- [S6] YouTube Official Blog, *New YouTube Premium features* (22/01/2025).
  https://blog.youtube/news-and-events/new-youtube-premium-features-2025/
- [S7] YouTube Help, *Change the quality of your video*. https://support.google.com/youtube/answer/91449?hl=en
- [S8] YouTube Help, *Recommended upload encoding settings*. https://support.google.com/youtube/answer/1722171?hl=en
- [S9] Chromium, `media/media_options.gni` (`enable_platform_ac3_eac3_audio`, `enable_platform_dts_audio`,
  `enable_passthrough_audio_codecs`). https://chromium.googlesource.com/chromium/src/+/main/media/media_options.gni
- [S10] Chromium, `media/base/supported_types.cc` (`IsDefaultDecoderSupportedAudioType`,
  `IsDecoderDolbyAc3Eac3Supported`). https://chromium.googlesource.com/chromium/src/+/main/media/base/supported_types.cc
- [S11] Chromium, `media/base/mime_util_internal.cc` (codec theo container MP4/Matroska).
  https://chromium.googlesource.com/chromium/src/+/main/media/base/mime_util_internal.cc
- [S12] Chromium, `media/base/audio_codecs.h` (enum `AudioCodec`, không có TrueHD).
  https://chromium.googlesource.com/chromium/src/+/main/media/base/audio_codecs.h
- [S13] Chromium, `media/renderers/audio_renderer_impl.cc` (chọn layout kênh, downmix phía trình duyệt, nhánh AC3/EAC3
  Windows). https://chromium.googlesource.com/chromium/src/+/main/media/renderers/audio_renderer_impl.cc
- [S14] Microsoft Learn, *Dolby Audio Decoder* (Media Foundation).
  https://learn.microsoft.com/en-us/windows/win32/medfound/dolby-audio-decoder
- [S15] Jellyfin Docs, *Codec Support*. https://jellyfin.org/docs/general/clients/codec-support/
- [S16] jellyfin-web, `src/scripts/browserDeviceProfile.js`.
  https://github.com/jellyfin/jellyfin-web/blob/master/src/scripts/browserDeviceProfile.js
- [S17] Jellyfin server, `MediaBrowser.Controller/MediaEncoding/EncodingHelper.cs` (`GetAudioBitrateParam`).
  https://github.com/jellyfin/jellyfin/blob/master/MediaBrowser.Controller/MediaEncoding/EncodingHelper.cs
- [S18] MDN, *Web audio codec guide*. https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/Audio_codecs
- [S19] MDN, *Codecs used by WebRTC*. https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/WebRTC_codecs
- [S20] MDN browser-compat-data 8.1.13, `api.HTMLMediaElement.audioTracks` (Chrome 37 / Edge 79 sau cờ
  `#enable-experimental-web-platform-features`). https://unpkg.com/@mdn/browser-compat-data/data.json
- [S21] IETF RFC 6716, *Definition of the Opus Audio Codec*. https://www.rfc-editor.org/rfc/rfc6716
- [S22] IETF RFC 7587, *RTP Payload Format for the Opus Speech and Audio Codec* (§3.1.1, §3.4, §6.1, §7).
  https://www.rfc-editor.org/rfc/rfc7587
- [S23] IETF RFC 7845, *Ogg Encapsulation for the Opus Audio Codec* (§5.1.1.2 channel mapping family 1).
  https://www.rfc-editor.org/rfc/rfc7845
- [S24] libwebrtc, `modules/audio_coding/codecs/opus/audio_encoder_opus.cc` và
  `api/audio_codecs/opus/audio_encoder_opus_config.h`.
  https://webrtc.googlesource.com/src/+/main/modules/audio_coding/codecs/opus/audio_encoder_opus.cc ;
  https://webrtc.googlesource.com/src/+/main/api/audio_codecs/opus/audio_encoder_opus_config.h
- [S25] libwebrtc, `api/audio_codecs/opus/audio_decoder_opus.cc`.
  https://webrtc.googlesource.com/src/+/main/api/audio_codecs/opus/audio_decoder_opus.cc
- [S26] libwebrtc, `api/audio_codecs/opus/audio_decoder_multi_channel_opus.cc` và
  `modules/audio_coding/codecs/opus/audio_encoder_multi_channel_opus_impl.cc`.
  https://webrtc.googlesource.com/src/+/main/api/audio_codecs/opus/audio_decoder_multi_channel_opus.cc ;
  https://webrtc.googlesource.com/src/+/main/modules/audio_coding/codecs/opus/audio_encoder_multi_channel_opus_impl.cc
- [S27] Chromium, `third_party/blink/renderer/platform/peerconnection/audio_codec_factory.cc` (`NotAdvertisedEncoder/Decoder`
  cho L16 và multiopus).
  https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/peerconnection/audio_codec_factory.cc
- [S28] Chromium, `third_party/blink/renderer/modules/webrtc/webrtc_audio_renderer.cc` (tối đa 8 kênh).
  https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/modules/webrtc/webrtc_audio_renderer.cc
- [S29] libwebrtc, `pc/channel.cc` (`SetLocalContent` đặt tham số nhận từ local description).
  https://webrtc.googlesource.com/src/+/main/pc/channel.cc
- [S30] libwebrtc, `api/audio_codecs/L16/audio_decoder_L16.cc` / `.h`.
  https://webrtc.googlesource.com/src/+/main/api/audio_codecs/L16/audio_decoder_L16.h
- [S31] Pion WebRTC, `mediaengine.go` (`RegisterCodec`, `payloaderForCodec`) và README (Features).
  https://github.com/pion/webrtc/blob/master/mediaengine.go ; https://github.com/pion/webrtc
- [S32] Xiph.Org Wiki, *Opus Recommended Settings* (wiki cộng đồng, sửa lần cuối 16/09/2026).
  https://wiki.xiph.org/Opus_Recommended_Settings
- [M0] Tự đo trên máy dev, 2026-12-12: Windows 11, Chrome 159 (`159.0.8154.58`), Edge 159 (`159.0.4402.55`), headless.
  Không phải nguồn công bố.
