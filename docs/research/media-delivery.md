# Thiết kế: phát Media File bằng Client Playback (Direct Play, Remux, Transcode)

Issue: [#47](https://github.com/vantai162/Beko/issues/47). Trạng thái: **bước 1 (Direct Play) đã implement; các bước sau là
đề xuất** (2026-12-26). Thuật
ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Nền: [playback-method](playback-method.md) (#51),
[transcode-variants](transcode-variants.md) (#52, #56), [client-playback-sync](client-playback-sync.md) (#4),
[service-boundary](service-boundary.md), [ADR 0001](../adr/0001-coordinator-owns-room-state.md).

Quy ước: **[đã đo]** có số trong repo; **[nguồn]** có link ở mục 13; **[chưa kiểm]** phải đo trước khi dựa vào (mục 9).

## 1. Tóm tắt

- Trước đây mỗi Viewer phải tự chọn cùng một file trên máy mình. Thiết kế này thay bằng: Host chọn Source, mọi Viewer
  nhận hình từ server.
- **Byte luôn đi qua coordinator.** Direct Play: coordinator tự đọc file, trả HTTP Range. Remux và Transcode: media
  server tạo đoạn fMP4, coordinator chuyển tiếp. Media server không mở cổng mới.
- **Playhead của Room quyết định media server tạo đoạn nào**, không phải yêu cầu của từng Viewer. Cả phòng xem cùng một
  chỗ, nên mỗi Variant trong một Room chỉ cần một tiến trình ffmpeg.
- **Mọi Playback Method dùng chung một trục thời gian**: thời gian media = PTS của file gốc trừ `start_time` của file.
  Đây là điều kiện để Skew không vỡ khi có người Transcode.
- **Cơ chế sync hiện có giữ nguyên.** Player mới vẫn đưa ra một `HTMLVideoElement`; chỉ thêm bước nạp trước lúc nhận
  lệnh seek.
- Làm theo 5 bước (mục 11). Direct Play làm được ngay. Remux và Transcode phải qua **cổng đo PTS** trước.

## 2. Phạm vi

**Trong:** đường đi của byte, quyền truy cập, ba Playback Method, seek file lớn, dùng chung Variant, hết Encode Slot, đo
Skew bằng lab.

**Ngoài:** giao diện chọn chất lượng và Auto ([#61](https://github.com/vantai162/Beko/issues/61)); đổi Variant không khựng
([variant-switching](variant-switching.md)): bước này đổi Variant bằng cách mở lại qua Joining; phụ đề; Room sống qua
restart ([#43](https://github.com/vantai162/Beko/issues/43)); Server Stream; GPU trong Compose; dùng bản tạo trước (#57)
làm Variant.

## 3. Code hiện có và chỗ hổng

| Phần | Hiện trạng | Việc cần làm |
|---|---|---|
| `RoomPlaybackPage.tsx` | `<input type="file">` + `URL.createObjectURL` | Bỏ, thay bằng player nhận nguồn từ server |
| `playback.hooks.ts` | Lái một `<video>` qua `videoRef`, chờ `readyState` | Giữ; thêm nạp trước khi nhận lệnh |
| `capability.ts` | Đã chọn được Playback Method theo track | Giữ làm nơi duy nhất có luật này; sửa ba lỗi dưới đây |
| `VariantRegistry` (Go) | Chỉ có test dùng; một khoá gộp; Variant nào cũng tốn slot | Thay bằng mô hình ở mục 6 |
| `AllocateRoomResources` (C#) | Cộng trừ số, không biết của Viewer nào | Tính lại từ danh sách grant đang mở |
| Media Analysis | Thiếu `start_time`, profile/level codec, tổng bitrate | Thêm trường, phân tích lại file cũ |
| Compose | `/media` chỉ đọc; không có chỗ ghi | Thêm volume cache |

Ba lỗi có sẵn sẽ lộ ra khi phát thật (đã sửa ở bước 1):

1. `containerFromFormat` trả `mp4` cho mọi đuôi lạ, nên `.avi`, `.ts` bị coi là Direct Play được. Cần loại `other`, đi
   đường Remux.
2. `mapVideoCodec` gán cứng chuỗi codec: mọi H.264 thành `avc1.640028`. H.264 10-bit (hay gặp ở anime) bị dò nhầm thành
   8-bit. Phải dùng profile/level thật.
3. Trang Room truyền `needsMse: true`, tức dò bằng `media-source` trong khi Direct Play phát bằng `file`. Phải dò đúng
   cách sẽ phát.

## 4. Byte đi đường nào

| Phương án | Ưu | Nhược |
|---|---|---|
| **A. Qua coordinator (chọn)** | Một cổng, một chỗ kiểm quyền, đúng ADR 0001 | Thêm một lần copy trong máy cho Remux/Transcode |
| B. Media server mở HTTP ra ngoài | Bớt một chặng | Thêm cổng, CORS, kiểm quyền ở hai nơi; trái ADR 0001 |
| C. Coordinator đọc đoạn từ volume chung | Không proxy | Hai service phụ thuộc cách đặt tên file; phải tự báo "đoạn đã xong" |

Chặng C# → Go đo được p99 0,55 ms **[đã đo]** ([service-boundary](service-boundary.md)), không đáng kể so với buffer vài
chục giây. Chi phí copy ở bitrate cao chưa đo.

```mermaid
flowchart LR
    W[Trình duyệt] -->|"SignalR: OpenPlayback, lệnh"| C[Coordinator]
    W -->|"GET /api/playback/{ticket}/..."| C
    C -->|"Direct Play: đọc file, HTTP Range"| F[("/media, chỉ đọc")]
    C -->|"PUT trạng thái Room; GET đoạn"| M[Media server]
    M -->|ffmpeg| F
    M --> K[("/cache, ghi được")]
```

### Quyền truy cập

Thẻ `<video src>` không gửi được header, và viewer token là danh tính nên không được nằm trong URL. Coordinator cấp
**playback ticket**: chuỗi ngẫu nhiên 128 bit, giữ trong RAM.

- Gắn với một Viewer, một `SourceSeq` và một Variant. Mất hiệu lực khi Source đổi, khi mở
  lại một file khác, hoặc 2 phút sau khi Viewer rời Room. Rớt SignalR rồi nối lại trong 2 phút thì giữ ticket cũ, để video
  đang chạy không phải nạp lại.
- Đường dẫn file luôn lấy từ Source của Room và kiểm lại nằm trong `BEKO_MEDIA_ROOT`; không bao giờ nhận từ URL.
- Không ghi ticket vào log; trả `Cache-Control: private, no-store`.

## 5. Ba Playback Method

`decidePlaybackMethod` ở web chọn phương thức; coordinator kiểm lại với Source, Quality Ceiling, slot và upload rồi cấp.

| | Hình | Tiếng | Đường phát | Encode Slot |
|---|---|---|---|---|
| Direct Play | gốc | gốc, track mặc định | `<video src>` + Range | 0 |
| Remux | copy | copy | MSE, hai `SourceBuffer` | 0 |
| Transcode tiếng | copy | FLAC, hoặc AAC khi thiếu upload | MSE | 0 |
| Transcode hình | H.264 8-bit | copy, FLAC hoặc AAC | MSE | 1 |

MP4/WebM phải đi Remux thay vì Direct Play khi Viewer chọn track tiếng khác mặc định, hoặc khi `start_time` của file khác
0 (mục 7).

### Direct Play

- ASP.NET Core trả file với `enableRangeProcessing: true`, `ETag` là `fileKey`. Seek file > 50 GB chỉ tải phần quanh điểm
  seek, vì trình duyệt tự xin Range.
- **Tắt `MinResponseDataRate` cho riêng endpoint này.** Mặc định Kestrel ngắt kết nối khi client nhận dưới 240 byte/s quá
  5 giây **[nguồn K]**. Video đang pause với buffer đầy ngừng đọc, nên dễ bị ngắt. Đặt `null` qua
  `IHttpMinResponseDataRateFeature`; `PausedVideoIsNotDisconnected` kiểm trên Kestrel thật **[đã đo]**.
- File đổi giữa chừng (`fileKey` khác) thì trả `409 file_changed`, không trộn hai phiên bản.

### Remux và Transcode

Media server chạy ffmpeg ghi fMP4 ra stdout. Go tách theo box `moof`+`mdat`, đọc `tfdt` để biết thời gian thật, rồi ghi
từng đoạn vào `/cache`. Dùng stdout thay cho playlist HLS vì:

- **Tự hãm được**: Go ngừng đọc pipe khi đã đi trước playhead đủ xa, ffmpeg tự dừng. Nếu không, Remux sẽ chép hết file
  50 GB ra đĩa.
- **Không cần bảng keyframe trước.** Playlist HLS cho bản copy phải biết mọi keyframe; lập bảng đó có thể phải đọc hết
  file.

Hình và tiếng là hai tiến trình riêng, nên hai Viewer khác track tiếng vẫn chung một bản hình. Lệnh dự kiến
**[chưa kiểm]**:

```bash
# Hình, copy. S = điểm bắt đầu; HEVC thêm -tag:v hvc1
ffmpeg -ss S -copyts -i FILE -map 0:v:0 -c:v copy -avoid_negative_ts disabled \
  -f mp4 -movflags +frag_keyframe+delay_moov+default_base_moof+frag_discont -frag_duration 1000000 pipe:1

# Hình, Transcode: thay -c:v copy bằng
  -vf "scale=-2:720,format=yuv420p" -c:v libx264 -preset veryfast -crf 23 -bf 0 -force_key_frames "expr:gte(t,S+n_forced*1)"

# Tiếng: -map 0:a:N -c:a flac   (hoặc -c:a aac -b:a 640k)
```

Biểu thức keyframe phải cộng `S`: `-copyts` giữ `t` theo file gốc, thiếu `S` thì sau khi seek frame nào cũng thành
keyframe. `-bf 0` bỏ B-frame ở bản Transcode để không còn độ trễ B-frame phải bù. Giá phải trả là bitrate cao hơn một chút.

## 6. Dùng chung Variant: EncodeRun

Khoá Variant giữ như đã chốt ở #56: `VideoVariantKey` và `AudioVariantKey` tách riêng. Thêm một khái niệm nội bộ của media
server:

> **EncodeRun**: một tiến trình ffmpeg tạo một Variant cho **một Room**, bắt đầu từ một vị trí, gồm một `init` và các
> đoạn đánh số liên tiếp.

**Một Room, một Variant, tối đa một EncodeRun.** Coordinator gửi playhead của Room; media server tính run nào cần có bằng
một hàm thuần nhận `now()`:

- Giữ đoạn từ `playhead − 30 s` tới `playhead + 60 s`; xoá đoạn cũ hơn, hãm khi đi trước quá xa.
- Seek trong khoảng đang có: giữ run, trả đoạn ngay.
- Seek ra ngoài: dừng run cũ **trước**, rồi mở run mới tại `đích − 1 s`. Slot không bao giờ bị tính hai lần.
- Không còn Viewer nào dùng: giữ thêm 15 s (grace đã chốt), rồi dừng.

### Khác với quyết định ở #56

| #56 | Đề xuất | Vì sao |
|---|---|---|
| Slot tính theo Variant | Slot tính theo **EncodeRun Transcode hình** | Hai Room xem cùng file ở hai chỗ khác nhau cần hai encoder, dù cùng khoá |
| Media server tự đếm tham chiếu qua Acquire/Release | Suy ra từ danh sách Viewer trong `PUT` | Gửi lại vẫn đúng; media server restart không làm lệch số đếm |
| HLS-fMP4 | fMP4 đánh địa chỉ theo thời gian, không playlist | Lý do ở mục 5; vẫn là fMP4 qua MSE với hai `SourceBuffer` |

Phần còn lại của #56 giữ nguyên: grace 15 s, GOP 1 s, `previewVariant`, không bắt ai chờ. Cần báo người giữ phần #56
(curyhao123) trước khi thay `VariantRegistry`.

## 7. Trục thời gian: chỗ dễ hỏng nhất

Lỗi của Jellyfin là "timestamp khớp nhưng hình lệch" 1–5 s. Beko đã tái hiện loại lỗi này: Remux bằng `empty_moov` lệch
83 ms, còn phép đo theo `mediaTime` **không thấy** **[đã đo]** ([client-playback-sync](client-playback-sync.md) mục 4).

Luật: `thời gian media = PTS gốc − T0`, với `T0` là `format.start_time` của file.

1. ffmpeg giữ PTS gốc (`-copyts`). `T0` trừ ở trình duyệt bằng `SourceBuffer.timestampOffset = −T0`.
2. `T0 ≠ 0` thì không Direct Play: không dựa vào cách trình duyệt tự xử lý `start_time`.
3. `tfdt` phải mang thời gian thật. Chromium bỏ qua edit rỗng và chỉ dùng mục đầu của edit list **[nguồn E]**, nên điểm
   bắt đầu run ghi bằng edit rỗng sẽ bị mất. Vì vậy có `frag_discont`.
4. Media server so PTS của đoạn đầu mỗi run với PTS của file gốc tại đó. Bản copy phải trùng một keyframe gốc. Sai thì
   không phục vụ và báo `timeline_mismatch`: thà không phát còn hơn phát lệch mà không ai biết.
5. AAC có mẫu đệm ở đầu. Run bắt đầu sớm 1 s nên phần đệm nằm trước điểm phát, nhưng độ lệch cố định vẫn phải đo.

## 8. Contract

Tên là đề xuất. Mỗi thay đổi sửa cả hai phía trong cùng PR.

### Web ↔ coordinator

Hub method `OpenPlayback(request)` trả `PlaybackGrant`; gọi khi vào Room, vào lại, đổi Source hoặc đổi Variant.

Bước 1 chỉ có phần Direct Play cần: yêu cầu gồm `sourceSeq, method, audioTrackIndex`; grant `ready` trả thẳng `url` thay cho
`ticket`, còn lại là `unavailable`. Chưa tính upload từng Viewer. Hình dạng đầy đủ cho các bước sau:

```ts
type OpenPlaybackRequest = {
  sourceSeq: number;
  method: "directPlay" | "remux" | "transcodeAudio" | "transcodeVideo";
  audioTrackIndex: number;
  audioCodec: "copy" | "flac" | "aac";
  // Variant hình cao nhất máy này phát được; coordinator không vượt quá.
  maxHeight: number;
  hdrMode: "passthrough" | "server-tonemap-sdr";
};

type PlaybackGrant =
  | { status: "ready"; ticket: string; method: string; durationMs: number; timestampOffsetMs: number;
      video: TrackGrant; audio: TrackGrant | null }
  | { status: "slot_exhausted" | "upload_exhausted"; reason: string;
      previewVariant: PlaybackGrant | null; options: VariantOption[] }
  | { status: "unavailable"; code: string; reason: string };
```

`TrackGrant` có khoá Variant, chuỗi `mime` cho `addSourceBuffer` và nhãn thông số thật. `VariantOption` có nhãn,
`available` và `lockedReason`.

| HTTP (`/api/playback/{ticket}`) | Trả về |
|---|---|
| `GET /file` | Direct Play, hỗ trợ Range |
| `GET /{video\|audio}/segment?atMs=&seq=` | Đoạn có keyframe gần nhất không sau `atMs`; dùng khi vào hoặc seek |
| `GET /{video\|audio}/{runId}/{n}` | Đoạn tiếp theo; chờ tối đa 10 s nếu đang tạo |
| `GET /{video\|audio}/{runId}/init` | `init` của run |

Đoạn trả kèm header `Beko-Run-Id`, `Beko-Segment`, `Beko-Start-Ms`, `Beko-End-Ms`, `Beko-Last`.

`seq` là số thứ tự lệnh của Room. Viewer có thể xin đoạn ở vị trí mới trước khi media server biết Room đã seek; media
server giữ yêu cầu tới khi đã nhận trạng thái có `seq` đó.

### Coordinator → media server

`PUT /v1/playback/{roomId}`, idempotent; `revision` cũ hơn bị bỏ qua:

```json
{
  "revision": 42,
  "seq": 17,
  "source": { "path": "/media/phim.mkv", "fileKey": "…" },
  "anchor": { "positionMs": 3600000, "atServerMs": 1798243200000, "playing": true },
  "viewers": [{ "viewerId": "…", "video": { "height": 720, "fps": "24000/1001", "videoCodec": "h264", "hdrMode": "passthrough" },
                "audio": { "trackIndex": 0, "audioCodec": "flac", "channels": 6, "bitrateKbps": null } }]
}
```

- `DELETE /v1/playback/{roomId}`: Room đóng hoặc đổi Source.
- `GET /v1/playback`: `bootId`, slot đang dùng, và với mỗi run: vị trí đã tạo tới đâu, tốc độ so với realtime. Coordinator
  hỏi mỗi 2 s; `bootId` đổi thì gửi lại mọi `PUT`. Vòng hỏi này **chưa có trong code**.
- Các `GET` đoạn và `init` tương ứng với bảng trên.

**Lệnh phát không chờ media server.** Coordinator phát `PlaybackCommand` trước, rồi gửi `PUT` ở nền qua một hàng đợi mỗi
Room chỉ giữ trạng thái mới nhất. `MediaServerClient` hiện có timeout 2 s, nên phần tải đoạn cần một `HttpClient` riêng.

### Cache

Volume `media-cache` gắn vào `/cache` của media server, dọn sạch khi khởi động. Container chạy bằng user 65532 nên
Dockerfile phải tạo sẵn `/cache` với đúng chủ sở hữu. *Suy ra*: bản copy 80 Mbit/s giữ 90 s chiếm khoảng 900 MB.

## 9. Cổng đo trước khi viết Remux và Transcode

Máy viết tài liệu này không có ffmpeg và Docker không chạy, nên các cờ ở mục 5 **chưa được thử**. Bước đầu là một script
trong `docs/research/scripts/`, dùng lại video có số thứ tự frame của `playout-lab.sh`, phát qua **MSE**, và so frame thật
với `mediaTime`:

| Biến | Giá trị |
|---|---|
| Phương thức | copy hình; Transcode hình; tiếng FLAC; tiếng AAC |
| Nguồn | H.264 có B-frame; HEVC; GOP 10 s; `start_time` ≠ 0; MP4 và MKV |
| Điểm bắt đầu | 0; giữa GOP; ngay keyframe; sau hai lần seek liên tiếp |

**Đạt** khi hình lệch 0 frame ở mọi tổ hợp, và tiếng lệch không quá 10 ms so với Direct Play (lựa chọn: dưới dead zone
15 ms của Drift Correction). Không đạt với copy thì thử `negative_cts_offsets`, rồi tới muxer HLS của ffmpeg. Đo luôn thời
gian tới đoạn đầu tiên và chi phí proxy ở 80 Mbit/s.

## 10. Phía web và sync

`web/src/lib/playback/` thêm phần logic thuần: chọn đoạn kế tiếp, giữ buffer, xử lý lỗi. Một lớp mỏng nối với
`MediaSource`. Hai loại player có cùng giao diện:

```ts
type MediaPlayer = {
  attach: (video: HTMLVideoElement, startPositionMs: number) => void;
  prepare: (positionMs: number, seq: number) => void; // nạp trước, không đổi vị trí đang phát
  detach: () => void;
};
```

- **Vào giữa chừng**: `attach` nhận vị trí hiện tại của Room. Nếu nạp từ 0, `loadeddata` tới rồi lại phải seek và tải lần
  nữa.
- **Seek**: gọi `prepare` ngay khi nhận lệnh, không đợi tới `atServerMs`. Lead 500–3000 ms khi đó được dùng để tải, trong
  lúc hình cũ vẫn chạy.
- **Buffer**: nhắm 30 s phía trước, giữ 10 s phía sau. Chrome không công bố giới hạn cố định và khuyên xử lý
  `QuotaExceededError` **[nguồn Q]**: gặp lỗi thì xoá phần đã xem, giảm mục tiêu một nửa, thử lại.
- **Thiếu dữ liệu**: `<video>` tự báo `waiting`, đi vào đường Lagging và Sync Policy hiện có; không có đường riêng cho MSE.
- Player không tự đặt `currentTime` hay `playbackRate`; việc đó vẫn của `playback.hooks.ts`.

### Khi có lỗi

| Tình huống | Xử lý |
|---|---|
| Viewer tụt khỏi khoảng đang giữ (`410`) | Nhảy tới vị trí Room, đúng nghĩa Skip |
| Run bị thay do Room seek (`409`) | Bỏ lượt tải, xin lại bằng `atMs` với `seq` mới |
| Media server restart | Coordinator gửi lại `PUT`; Viewer phát tiếp bằng buffer rồi xin lại. Direct Play không bị ảnh hưởng |
| Coordinator restart | Room mất như hiện nay, tới khi có #43 |
| Transcode chậm hơn realtime | Báo "server quá tải" cho Viewer và Host (quality mục 21); không tự tắt hình |
| Direct Play báo lỗi giải mã | Mở lại một lần bằng Transcode hình, kèm lý do; lỗi tiếp thì dừng và báo |
| File chưa có Media Analysis | `unavailable: not_analyzed`, Host được chỉ chỗ phân tích |
| 4K HDR cần tone-map mà không có GPU | Khoá kèm lý do; CPU chỉ đạt 0,53–0,57× realtime **[đã đo]** |

### Hết slot hoặc hết upload

Theo #56: coordinator trả Variant cao nhất đang chạy mà máy đó phát được, web phát nó làm nền mờ dưới hộp thoại chọn.
`previewVariant = null` thì chỉ mở hộp thoại; Viewer ở Joining nên Room không chờ. Upload tính theo từng Viewer bằng
bitrate của Variant; file không ghi bitrate thì lấy `dung lượng × 8 / thời lượng`.

## 11. Thứ tự làm

Mỗi bước là một PR chạy được.

| Bước | Nội dung | Xong khi |
|---|---|---|
| **1. Direct Play** | Ticket, `/file`, `OpenPlayback`, bỏ ô chọn file, sửa ba lỗi mục 3, sửa lab | 5 Viewer phát MP4 từ server; p99 không kém baseline; pause 5 phút rồi chạy tiếp được |
| **2. Cổng đo PTS** | Script và số đo ở mục 9 | Có bảng kết quả và bộ cờ đã chốt |
| **3. Remux và Transcode tiếng** | EncodeRun, `PUT`, cache, player MSE, vòng hỏi `bootId` | MKV + DTS phát trên Chrome; seek file > 50 GB; kill media server vẫn hồi phục |
| **4. Transcode hình** | Encoder, slot, `slot_exhausted`, hộp thoại | Hết slot không ai bị kẹt; hai Viewer cùng mức chỉ có một ffmpeg |
| **5. Đo và ghi** | Lab trộn ba phương thức × Sync Policy | Số vào `docs/scenarios.md` |

Bước 1 và 2 độc lập, làm song song được. Bước 3 thêm ADR 0003 (byte qua coordinator, EncodeRun theo playhead) và cần
LyyHua làm reviewer vì đổi contract.

Nếu thiếu thời gian: xong bước 3 đã phủ phần lớn phim (MKV, tiếng DTS/TrueHD) mà không cần GPU. Bước 4 mới cần cho máy
không giải mã được hình. Dừng ở bước 3 thì **#47 chưa đóng được**.

## 12. Kiểm thử

| Acceptance criteria của #47 | Kiểm bằng |
|---|---|
| Ba phương thức phát và đồng bộ; Skew không vỡ khi có người Transcode | Lab 5 Viewer: 2 Direct Play, 2 Remux, 1 Transcode; đo theo **số thứ tự frame**. Mục tiêu p50 ≤ 30 ms, p99 ≤ 90 ms |
| Seek file > 50 GB không tải lại từ đầu | `test-media.sh --large`: đếm byte tải sau khi seek tới 80%, và thời gian tới frame đầu |
| p99 Skew và thời gian hồi phục | `lab.sh compare` với baseline, ghi vào `docs/scenarios.md` |
| Mọi Sync Policy áp dụng | Chạy tổ hợp trên với cả ba Sync Policy |

Unit test: chọn EncodeRun theo playhead (Go), tách box fMP4 (Go), cấp grant và tính upload (C#), ticket hết hiệu lực (C#),
giữ buffer và xử lý `409`/`410`/quota (TS).

Từ bước 1, lab tự dựng media server, phân tích file rồi đặt làm Source ([lab.md](../lab.md)).

### Số đo bước 1

Lab 5 Viewer headless, Free, trên một laptop Windows 16 luồng, 3 lượt mỗi bản, chạy xen kẽ (2026-12-26). `7ffe1ba` là bản
trước, file nằm trên máy từng Viewer. Mỗi ô là ba lượt:

| | `7ffe1ba` | Direct Play từ server |
|---|---|---|
| p99 ổn định, `steady` | 188 / 167 / 125 ms | 49 / 174 / 76 ms |
| p99 ổn định, `seek` | 201 / 42 / 42 ms | 111 / 153 / 51 ms |
| `seekSkew` p50 | 314 / 259 / 165 ms | 341 / 293 / 296 ms |

Hai bản chồng lên nhau và dao động lớn hơn chênh lệch giữa chúng, nên **chưa kết luận được "p99 không kém baseline"**. Cả
hai bản đều có 2–5 Lagging mỗi lượt và không báo In sync kịp sau seek trên máy này, nên cần đo lại trên máy đã lập
[recovery-baseline](recovery-baseline.md).

### Named constant

| Tên | Giá trị | Nguồn |
|---|---|---|
| `RunAheadMs` / `RunBehindMs` | 60 000 / 30 000 | Lựa chọn; xem lại theo dung lượng cache đo được |
| `RunPrerollMs` | 1 000 | Lựa chọn; bằng GOP 1 s |
| `VariantGracePeriodMs` | 15 000 | #56 |
| `SegmentWaitMs` | 10 000 | Lựa chọn; dưới timeout 15 s của Wait for All |
| `MediaHealthInterval` | 2 s | [service-boundary](service-boundary.md) |
| `BUFFER_AHEAD_MS` / `BUFFER_BEHIND_MS` | 30 000 / 10 000 | Lựa chọn; tự giảm khi hết quota |

### Câu hỏi còn mở, kèm mặc định

1. **Có giữ ô chọn file trên máy làm dự phòng không?** Mặc định: bỏ. Giữ lại thì có hai đường phát phải đo Skew, và không
   chắc hai người chọn đúng cùng một file.
2. **Viewer cùng LAN có tính vào ngân sách upload không?** Mặc định: có, vì server không phân biệt chắc chắn được; admin
   nâng ngân sách được.
3. **Vite dev proxy có chịu được 80 Mbit/s × 5 không?** Mặc định: chấp nhận cho dev, đo ở bước 1; bản triển khai thật thuộc
   #77.

## 13. Nguồn

- **[K]** Microsoft Learn: [`KestrelServerLimits.MinResponseDataRate`](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.server.kestrel.core.kestrelserverlimits.minresponsedatarate?view=aspnetcore-7.0),
  [Kestrel security considerations](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/kestrel/security-considerations?view=aspnetcore-10.0).
- **[E]** `track_run_iterator.cc` của Chromium, đọc qua [bản sao trong Cobalt](https://cobalt.googlesource.com/cobalt/+/HEAD/media/formats/mp4/track_run_iterator.cc);
  cần đối chiếu với đúng phiên bản Chrome khi đo.
- **[Q]** Chrome for Developers: [Exceeding the buffering quota](https://developer.chrome.com/blog/quotaexceedederror).
- `frag_discont`: [commit của FFmpeg, 2014](https://lists.ffmpeg.org/pipermail/ffmpeg-cvslog/2014-November/083598.html).
