# Thiết kế: phát Media File bằng Client Playback (Direct Play, Remux, Transcode)

Issue: [#47](https://github.com/vantai162/Beko/issues/47). Trạng thái: **bước 1 (Direct Play) đã implement, bước 2
(cổng đo PTS) đã đạt; các bước sau là đề xuất** (2026-12-26). Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Nền:
[playback-method](playback-method.md) (#51),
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
- Làm theo 5 bước (mục 11). Remux và Transcode dùng bộ cờ đã qua **cổng đo PTS** (mục 9).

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
| Media Analysis | Trước bước 1: thiếu `start_time`, profile/level codec, tổng bitrate | Thêm trường, phân tích lại file cũ |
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
chục giây. Chi phí copy ở bitrate cao đo ở mục 9.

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

Hình và tiếng là hai tiến trình riêng, nên hai Viewer khác track tiếng vẫn chung một bản hình. Bộ cờ đã chốt
**[đã đo]** trên FFmpeg 6.1.2 (bản trong image media server) và 9.0.2, số ở mục 9. `S` là điểm bắt đầu theo thời gian
media:

```bash
# Mọi run: phần chung ở đầu và cuối
ffmpeg -nostdin -ss S -copyts -i FILE -map <track> <phần riêng> -avoid_negative_ts disabled \
  -f mp4 -movflags +frag_keyframe+delay_moov+default_base_moof+frag_discont -frag_duration 1000000 pipe:1

# Hình, copy (-map 0:v:0); HEVC thêm -tag:v hvc1
  -c:v copy

# Hình, Transcode (-map 0:v:0)
  -vf "scale=-2:720,format=yuv420p" -c:v libx264 -preset veryfast -crf 23 -bf 0 \
  -maxrate 5000k -bufsize 10000k \
  -fps_mode passthrough -enc_time_base 1:90000 -video_track_timescale 90000 \
  -force_key_frames "expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+1))"

# Tiếng (-map 0:a:N): copy (AAC thêm -bsf:a aac_adtstoasc); FLAC; AAC
  -c:a copy
  -af asetnsamples=n=4096:p=0 -c:a flac
  -af "aformat=channel_layouts=5.1|stereo|mono" -c:a aac -b:a 640k
```

`-maxrate` là trần của mức đang tạo, để con số đã trừ vào ngân sách upload là thật. Khi fps của file vượt trần thì đặt thêm bộ
lọc `select` trước `scale`: mỗi ô `1/trần` giây giữ một frame. Không dùng bộ lọc `fps`, vì nó đặt lại timestamp.

Lần đo làm đổi năm chỗ so với lệnh dự kiến ban đầu. Mỗi chỗ là một lỗi đã thấy:

| Cờ | Thiếu nó thì |
|---|---|
| `asetnsamples` trước FLAC | Encoder lấy block size từ frame đầu tiên. `-ss` có thể cắt frame đó còn vài mẫu: TrueHD còn 8 mẫu thì ffmpeg dừng, không có tiếng; DTS còn 72 mẫu thì mỗi block chỉ dài 1,5 ms |
| `aformat=5.1\|stereo\|mono` trước AAC | Chrome từ chối luồng: DTS và TrueHD hay là `5.1(side)`, AAC phải ghi kèm PCE; 7.1 thành `Channel Configuration(12)`. Muốn giữ 7.1 thì dùng FLAC |
| `prev_forced_t` thay cho `S+n_forced*1` | ffmpeg tính `t` từ đầu run dù có `-copyts`, nên cộng `S` thì `S` giây sau mới có keyframe thứ hai |
| `-enc_time_base 1:90000` | Encoder làm tròn PTS về lưới 1/fps; file có `start_time` lẻ (MPEG-TS) lệch tới nửa frame |
| `aac_adtstoasc` khi copy AAC | AAC trong MPEG-TS không ghi được vào MP4; nguồn khác không đổi gì |

`-bf 0` bỏ B-frame ở bản Transcode để không còn độ trễ B-frame phải bù. Giá phải trả là bitrate cao hơn một chút.

Ba điều bước 3 phải làm theo, cũng thấy khi đo:

- **Đặt `MediaSource.duration` trước khi nạp đoạn đầu.** fMP4 từ stdout không khai thời lượng, `duration` thành
  `Infinity`, và Chrome kẹp `currentTime` vào phần đã tải: seek tới 5,5 s ra 5,34 s, seek xa bị bỏ qua mà không có sự kiện
  `seeking`. Thời lượng phải tính theo thời gian media: ffprobe báo `duration` của MKV từ 0, của MP4 từ `start_time`.
- **Dừng ffmpeg bằng cách đóng pipe rồi mới gửi tín hiệu, hoặc `SIGKILL`.** ffmpeg đang bị hãm (chờ ghi vào pipe đầy) thì
  `SIGTERM` không có tác dụng và tiến trình ở lại.
- **MPEG-TS seek có thể rơi vào keyframe *sau* `S`.** File không có index nên media server phải so đoạn đầu với `S` (mục
  7) và lùi thêm khi cần. Lab lùi thêm 5 s thì đạt.

## 6. Dùng chung Variant: EncodeRun

> Bước 3 đã làm phần Remux và Transcode tiếng theo [ADR 0003](../adr/0003-client-playback-segments-through-coordinator.md).
> Chỗ nào mục 6 và 8 khác ADR thì theo ADR: không có grace 15 s riêng (ticket sống thêm 2 phút thay cho nó), `PUT` gửi track
> đã gộp thay cho danh sách Viewer, `bootId` hỏi qua `GET /v1/health`.
>
> Bước 4 đã làm Transcode hình và Encode Slot theo [ADR 0004](../adr/0004-encode-slots-from-playback-tickets.md): slot suy từ playback
> ticket, ticket giữ slot sống thêm 15 s.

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

Phần còn lại của #56 giữ nguyên: grace 15 s, GOP 1 s, bản xem tạm, không bắt ai chờ. `VariantRegistry` đã xoá.

## 7. Trục thời gian: chỗ dễ hỏng nhất

Lỗi của Jellyfin là "timestamp khớp nhưng hình lệch" 1–5 s. Beko đã tái hiện loại lỗi này: Remux bằng `empty_moov` lệch
83 ms, còn phép đo theo `mediaTime` **không thấy** **[đã đo]** ([client-playback-sync](client-playback-sync.md) mục 4).

Luật: `thời gian media = PTS gốc − T0`, với `T0` là `format.start_time` của file.

1. ffmpeg giữ PTS gốc (`-copyts`). `T0` trừ ở trình duyệt bằng `SourceBuffer.timestampOffset = −T0`.
2. `T0 ≠ 0` thì không Direct Play: không dựa vào cách trình duyệt tự xử lý `start_time`.
3. `tfdt` phải mang thời gian thật. Chromium bỏ qua edit rỗng và chỉ dùng mục đầu của edit list **[nguồn E]**, nên điểm
   bắt đầu run ghi bằng edit rỗng sẽ bị mất. Vì vậy có `frag_discont`. Trên hai bản FFmpeg đã đo, bỏ cờ này vẫn khớp; giữ
   lại vì nó nói rõ điều ta cần và không tốn gì.
4. Media server so PTS của đoạn đầu mỗi run với PTS của file gốc tại đó. Bản copy phải trùng một keyframe gốc. Sai thì
   không phục vụ và báo `timeline_mismatch`: thà không phát còn hơn phát lệch mà không ai biết.
5. AAC có mẫu đệm ở đầu. Run bắt đầu sớm 1 s nên phần đệm nằm trước điểm phát. Không thấy độ lệch cố định, kể cả
   khi phát ngay từ đầu run **[đã đo]**.

## 8. Contract

Tên là đề xuất. Mỗi thay đổi sửa cả hai phía trong cùng PR.

### Web ↔ coordinator

Hub method `OpenPlayback(request)` trả `PlaybackGrant`; gọi khi vào Room, vào lại, đổi Source hoặc đổi Variant.

MIME do web tự dựng từ Media Analysis và `segments`. Bản đang chạy ở `PlaybackContracts.cs` và `web/src/lib/contracts.ts`:

```ts
type OpenPlaybackRequest = {
  sourceSeq: number;
  method: "directPlay" | "remux" | "transcodeAudio" | "transcodeVideo" | "audioOnly";
  audioTrackIndex: number;
  audioCodec: "copy" | "flac" | "aac";
  videoHeight: number | null; // mức Viewer chọn; null: cao nhất server cho phép
  videoMaxFps: number | null; // bậc fps ở chiều cao đó; null: fps cao nhất
  automatic: boolean; // Degrade then Skip tự xin (#11): không bao giờ nhận slot_exhausted khi còn thứ để phát
};

type PlaybackGrant =
  // Hết slot hoặc hết upload: url là bản đang chạy để xem tạm, null là không có bản nào.
  | { status: "ready" | "slot_exhausted" | "upload_exhausted"; sourceSeq: number; url: string | null; method: string;
      segments: { durationMs: number; timestampOffsetMs: number; hasVideo: boolean; audioCodec: string | null } | null;
      videoHeight: number | null; videoMaxFps: number | null; code: string | null; reason: string | null;
      options: { height: number; maxFps: number; label: string; available: boolean; running: boolean; lockedReason: string | null }[] }
  | { status: "unavailable"; sourceSeq: number; code: string; reason: string };
```

`method` và `segments` là thứ được cấp thật, có thể khác yêu cầu: file vượt Quality Ceiling thì thành `transcodeVideo`, `reason`
nói vì sao.

| HTTP (`/api/playback/{ticket}`) | Trả về |
|---|---|
| `GET /file` | Direct Play, hỗ trợ Range |
| `GET /{video\|audio}/segment?atMs=&seq=` | Đoạn có keyframe gần nhất không sau `atMs`; dùng khi vào hoặc seek |
| `GET /{video\|audio}/{runId}/{n}` | Đoạn tiếp theo; chờ tối đa 10 s nếu đang tạo |
| `GET /{video\|audio}/{runId}/init` | `init` của run |

Đoạn trả kèm header `Beko-Run-Id`, `Beko-Segment`, `Beko-Start-Ms`, `Beko-End-Ms`, `Beko-Keyframe`, và `Beko-Encode-Slow` khi
Transcode hình chậm hơn thời gian thực; hết track thì `204`.
Web chỉ cắt buffer tại keyframe, vì `SourceBuffer.remove` xoá luôn phần còn lại của GOP.

`seq` là số thứ tự lệnh của Room. Viewer có thể xin đoạn ở vị trí mới trước khi media server biết Room đã seek; media
server giữ yêu cầu tới khi đã nhận trạng thái có `seq` đó.

### Coordinator → media server

`PUT /v1/playback/{roomId}`, idempotent; `revision` cũ hơn bị bỏ qua:

Bản đang chạy là `MediaPlaybackState` trong `media/internal/api/playback_contract.go`; bản phác thảo đầu tiên:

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

- `DELETE /v1/playback/{roomId}`: Room đóng hoặc đổi Source. `DELETE /v1/playback`: coordinator vừa khởi động, quên mọi Room.
- Track Transcode hình có thêm `height`, `maxFps` (0: giữ mọi frame) và `bitrateKbps`. Coordinator hỏi `bootId` mỗi 2 s qua `GET /v1/health`; đổi thì gửi lại mọi `PUT`.
- Các `GET` đoạn và `init` tương ứng với bảng trên.

**Lệnh phát không chờ media server.** Coordinator phát `PlaybackCommand` trước, rồi gửi `PUT` ở nền qua một hàng đợi mỗi
Room chỉ giữ trạng thái mới nhất. `MediaServerClient` có timeout 2 s, nên phần tải đoạn dùng `MediaSegmentClient` riêng.

### Cache

Volume `media-cache` gắn vào `/cache` của media server, dọn sạch khi khởi động. Container chạy bằng user 65532 nên
Dockerfile phải tạo sẵn `/cache` với đúng chủ sở hữu. *Suy ra*: bản copy 80 Mbit/s giữ 90 s chiếm khoảng 900 MB.

## 9. Cổng đo PTS: kết quả

Script [`pts-gate-lab.sh`](scripts/pts-gate-lab.sh) phát luồng của đúng các lệnh ở mục 5 qua **MSE** trên Chrome thật. Hình
có số thứ tự frame in sẵn như `playout-lab.sh`; lab đọc số đó cùng timestamp của chính frame ấy (`VideoFrame`) rồi so với
PTS trong file gốc. Tiếng là nhiễu trắng: thu lại bằng AudioWorklet, tương quan chéo với tiếng gốc để biết đang nghe đoạn
nào, rồi trừ độ trễ của đường thu đo ở Direct Play.

| Biến | Giá trị |
|---|---|
| Hình + tiếng | copy + copy, copy + FLAC, copy + AAC, Transcode + FLAC, Transcode + AAC |
| Nguồn (mục tiêu) | H.264 có B-frame; HEVC open GOP; GOP 10 s; `start_time` = 5 s; mỗi loại MP4 và MKV |
| Nguồn (thêm) | DTS 5.1, TrueHD 5.1, PCM 7.1, MPEG-TS, tiếng muộn 0,5 s, hình muộn 0,5 s |
| Điểm bắt đầu | 0; giữa GOP; ngay keyframe (không có 1 s đệm); sau hai lần seek liên tiếp |

**Đạt** khi hình lệch 0 frame và PTS lệch ≤ 1 ms ở mọi tổ hợp, tiếng lệch ≤ 10 ms so với Direct Play (lựa chọn: dưới dead
zone 15 ms của Drift Correction).

### Kết quả (2026-12-26, Apple M3 Pro, Chrome 159 headless)

| Nguồn | 6.1.2: đạt | lệch frame | tiếng lệch (ms) | 9.0.2: đạt | lệch frame | tiếng lệch (ms) |
|---|---|---|---|---|---|---|
| `dts.mkv` | 16/16 | 0 | 1,1 | 16/16 | 0 | 1,1 |
| `gop10.mkv` | 20/20 | 0 | 1,3 | 20/20 | 0 | 1,4 |
| `gop10.mp4` | 24/24 | 0 | 1,4 | 24/24 | 0 | 1,1 |
| `h264.mkv` | 20/20 | 0 | 1,3 | 20/20 | 0 | 1,4 |
| `h264.mp4` | 24/24 | 0 | 1,1 | 24/24 | 0 | 1,1 |
| `hevc.mkv` | 20/20 | 0 | 1,4 | 20/20 | 0 | 1,5 |
| `hevc.mp4` | 24/24 | 0 | 1,4 | 24/24 | 0 | 1,1 |
| `lateaudio.mkv` | 20/20 | 0 | 1,4 | 20/20 | 0 | 1,3 |
| `latevideo.mkv` | 20/20 | 0 | 1,5 | 20/20 | 0 | 1,5 |
| `latevideo.mp4` | 24/24 | 0 | 1,3 | 24/24 | 0 | 1,3 |
| `mpegts.ts` | 20/20 | 0 | 1,3 | 20/20 | 0 | 1,4 |
| `pcm71.mkv` | 16/16 | 0 | 1,5 | 16/16 | 0 | 1,5 |
| `start5.mkv` | 20/20 | 0 | 1,4 | 20/20 | 0 | 1,4 |
| `start5.mp4` | 20/20 | 0 | 1,3 | 20/20 | 0 | 1,3 |
| `truehd.mkv` | 16/16 | 0 | 1,3 | 16/16 | 0 | 1,3 |

Mỗi ô là trường hợp xấu nhất. Cả hai bản đạt **304/304**; PTS lệch nhiều nhất 0,005 ms, Direct Play tự dao động 1,3 ms, nên
tiếng lệch ở đây ngang nhiễu của phép đo. Lượt nào video khựng giữa chừng thì lab đo lại và đếm: 2/304 ở bản 6.1.2, 0 ở
bản 9.0.2. Chạy lại một phần (24 ô) với cửa sổ Chrome thật cũng đạt hết.

Đối chứng: cùng phép đo với `empty_moov` thay `delay_moov` báo bản copy lệch −2 frame (83 ms), đúng số đã biết ở
[client-playback-sync](client-playback-sync.md) mục 4. Vậy "0 frame" ở trên là khớp thật, không phải phép đo mù. Không cần
tới `negative_cts_offsets` hay muxer HLS.

**Chưa đo:** nguồn VFR, HDR, DTS-HD MA và TrueHD Atmos thật (mẫu thử do ffmpeg mã hoá), Edge, Chrome trên Windows, encoder
GPU. Encoder GPU phải qua lại cổng này trước khi dùng.

Bước 4 thêm `-maxrate`, `-bufsize` và `select`, nên đã chạy lại cả cổng trên FFmpeg 9.0.2: **304/304**, 0 frame lệch, không lượt nào
phải đo lại.

### Thời gian tới đoạn đầu tiên

Từ lúc chạy ffmpeg tới khi ra đủ `moof`+`mdat` đầu tiên. Nguồn 4K HEVC 82 Mbit/s, GOP 10 s, DTS 5.1; Apple M3 Pro, FFmpeg
9.0.2, CPU; trung vị 3 lượt, file đã nằm trong cache của hệ điều hành nên **chưa gồm độ trễ ổ đĩa**:

| Track | Từ 0 | Ngay sau keyframe | Cuối GOP (9,5 s sau keyframe) |
|---|---|---|---|
| Hình, copy | 41 ms | 31 ms | 31 ms |
| Hình, Transcode 720p | 1 433 ms | 886 ms | 3 025 ms |
| Hình, Transcode 1080p | 1 575 ms | 1 095 ms | 3 327 ms |
| Tiếng, FLAC | 39 ms | 50 ms | 47 ms |
| Tiếng, AAC | 61 ms | 64 ms | 86 ms |

Remux và Transcode tiếng ra đoạn đầu dưới 0,1 s, nằm gọn trong lead 500 ms của lệnh seek. Transcode hình thì không: ở cuối
GOP phải giải mã cả đoạn 4K trước đó, vượt lead tối đa 3 000 ms.

### Tốc độ Transcode hình trên CPU

Cùng máy, 30 s của nguồn thử 4K HEVC 24 fps, đúng cờ ở mục 5, so với thời gian thực, một lượt mỗi ô:

| Mức | 1 bản | 2 bản cùng lúc (mỗi bản) |
|---|---|---|
| 360p | 17,4× | 8,5× |
| 720p | 14,6× | 7,4× |
| 1080p | 11,2× | 5,9× |

Nguồn thử là hình tổng hợp, dễ mã hoá hơn phim thật, và M3 Pro nhanh hơn nhiều máy chủ ở nhà: đừng lấy bảng này để tăng số Encode
Slot. Máy không theo kịp thì Viewer và Host được báo (mục 10).

### Chi phí proxy ở 80 Mbit/s

Mỗi Viewer xin một đoạn 10 MB mỗi giây trong 20 s, tải thẳng từ nguồn giả lập media server và tải qua một endpoint ASP.NET
Core chuyển tiếp ([`pts-gate-proxy.cs`](scripts/pts-gate-proxy.cs)); mọi thứ trên cùng máy, qua loopback:

| Viewer × 80 Mbit/s | Đường | Byte đầu p50 | Đoạn 10 MB p50 / p99 | CPU của proxy |
|---|---|---|---|---|
| 1 | thẳng | 4,2 ms | 19,7 / 25,3 ms | – |
| 1 | qua proxy | 8,7 ms | 21,5 / 25,2 ms | 6,5 % một nhân |
| 5 | thẳng | 4,6 ms | 18,8 / 21,5 ms | – |
| 5 | qua proxy | 11,5 ms | 20,3 / 24,1 ms | 17 % một nhân |

Thêm khoảng 2 ms mỗi đoạn và 17 % một nhân cho 400 Mbit/s: phương án A ở mục 4 giữ nguyên.

### Chạy lại

```bash
docs/research/scripts/pts-gate-lab.sh <outdir> gate       # khoảng 4 phút; thoát khác 0 khi có ô không đạt
docs/research/scripts/pts-gate-lab.sh <outdir> controls   # đối chứng
docs/research/scripts/pts-gate-lab.sh <outdir> latency
docs/research/scripts/pts-gate-lab.sh <outdir> proxy
```

Đo bằng FFmpeg khác bản trên máy: đặt `LAB_FFMPEG`, ví dụ `docker run --rm -i --log-driver none -v <outdir>:<outdir>:ro
<image có ffmpeg>`.

### Remux và Transcode tiếng trên app thật (bước 3)

[`segment-playback-lab.sh`](scripts/segment-playback-lab.sh) dựng cả ba service rồi mở hai Viewer Chrome headless cho mỗi
file. Số thứ tự frame in trong hình được so với `mediaTime` của chính frame đó. 2026-12-26, Apple M3 Pro, Chrome 159, FFmpeg
9.0.2; mọi service trên cùng máy, 3–4 Room chạy song song. "Seek" tính từ lúc Host bấm tới khi cả hai Viewer đã phát qua đích
0,3 s, **gồm cả lead 500 ms của lệnh**.

| File | Seek (ms) | Lệch frame | Skew lớn nhất của trung vị 2,5 s (ms) |
|---|---|---|---|
| MKV H.264 + DTS 5.1 | 711 / 783 / 824 | 0 | 13,4 |
| MKV + DTS, **55 GB**, seek qua mốc 50 GB | 712 / 816 / 835 | 0 | 50,7 |
| MKV + TrueHD 5.1 | 745 | 0 | 9,5 |
| MKV + AC-3 5.1 | 788 | 0 | 6,1 |
| MKV + AAC (Remux) | 735 | 0 | 5,2 |
| MKV + DTS, `start_time` = 5 s | 701 | 0 | 22,9 |
| MP4 + AAC (Direct Play, đối chứng) | 711 | 0 | 14,6 |

- **`kill -9` media server lúc đang phát**: hình không dừng; 1,4 s sau khi nó sống lại đã nạp tiếp, qua chỗ nối vẫn lệch 0
  frame.
- **Seek lúc media server tắt**: 1,2 s sau khi nó sống lại thì phát đúng vị trí Room.
- Chrome 159 báo **không** phát được MP3, AC-3, E-AC-3, DTS, TrueHD trong fMP4 qua MSE; FLAC, Opus và AAC thì được.

**Giới hạn của phép đo:** file 55 GB có lỗ thưa thay cho dữ liệu thật và nằm trên SSD, nên chưa nói gì về ổ đĩa chậm. Đây là
Skew trong cửa sổ ngắn, **không phải p99**; p99 thuộc bước 5. Chưa thử DTS-HD MA và TrueHD Atmos thật, Windows, Edge, mạng ngoài.

**Giới hạn đã biết:** track tiếng vào muộn hàng phút thì Viewer bị giằng giữa vị trí Room và chỗ có tiếng cho tới khi Room đi qua đó;
muộn vài giây thì chỉ là một cú nhảy đầu phim. Track tiếng ngắn hơn hình thì phần hình còn lại có thể khựng, vì trình duyệt chờ tiếng cho tới khi cả
hai track đã nạp hết.

## 10. Phía web và sync

`web/src/lib/playback/` thêm phần logic thuần: chọn đoạn kế tiếp, giữ buffer, xử lý lỗi. Một lớp mỏng nối với
`MediaSource`. Hai loại player có cùng giao diện:

```ts
type MediaPlayer = {
  attach: (video: HTMLVideoElement, events: PlayerEvents) => void; // events.start() cho vị trí Room lúc bắt đầu nạp
  prepare: (target: { positionMs: number; seq: number }) => void; // nạp trước, không đổi vị trí đang phát
  detach: () => void;
};
```

- **Vào giữa chừng**: `attach` nhận vị trí hiện tại của Room. Nếu nạp từ 0, `loadeddata` tới rồi lại phải seek và tải lần
  nữa.
- **Seek**: gọi `prepare` ngay khi nhận lệnh, không đợi tới `atServerMs`. Lead 500–3000 ms khi đó được dùng để tải, trong
  lúc hình cũ vẫn chạy.
- **Seek tới sát mép phần đã nạp** tính là chưa đủ: phải còn ít nhất 5 s phía trước, nếu không thì nạp tiếp ngay. Trước khi có luật
  này, mọi Viewer dùng MSE vào trễ khoảng 150 ms ở cú seek đó rồi bù quá tay ở cú sau; p99 cả lúc phát của kịch bản `seek` là 173 ms,
  sau khi sửa là 60 ms (Direct Play: 67 ms) **[đã đo]**.
- **Buffer**: nhắm 30 s phía trước, giữ 10 s phía sau. Chrome không công bố giới hạn cố định và khuyên xử lý
  `QuotaExceededError` **[nguồn Q]**: gặp lỗi thì xoá phần đã xem, giảm mục tiêu một nửa, thử lại.
- **Thiếu dữ liệu**: `<video>` tự báo `waiting`, đi vào đường Lagging và Sync Policy hiện có; không có đường riêng cho MSE.
- Player không tự chỉnh `playbackRate` hay nhảy theo Room; việc đó vẫn của `playback.hooks.ts`. Nó chỉ đặt `currentTime` khi
  chưa có frame nào (vào giữa phim).

### Khi có lỗi

| Tình huống | Xử lý |
|---|---|
| Viewer tụt khỏi khoảng đang giữ (`410`) | Nhảy tới vị trí Room, đúng nghĩa Skip. Đang chờ một cú seek dở thì dời đích của chính nó, vì đoạn ở đích cũ không bao giờ tới |
| Run bị thay do Room seek (`409`) | Bỏ lượt tải, xin lại bằng `atMs` với `seq` mới |
| Media server restart | Coordinator gửi lại `PUT`; Viewer phát tiếp bằng buffer rồi xin lại. Direct Play không bị ảnh hưởng |
| Coordinator restart | Room mất như hiện nay, tới khi có #43 |
| Transcode chậm hơn realtime | Báo "server quá tải" cho Viewer và Host (quality mục 21); không tự tắt hình |
| File không ghi thời lượng | Chỉ phát thẳng được; cách khác `unavailable: no_duration` |
| Trình duyệt không giải mã được bản gốc | Nếu có thể do mạng thì nạp lại một lần. Vẫn lỗi thì mở lại một lần bằng Transcode hình, kèm lý do; lỗi tiếp thì dừng và báo |
| Chỗ cần phát nằm trước dữ liệu đầu tiên của một track (track vào muộn, đoạn hỏng) | Nhảy tới chỗ có dữ liệu; Chrome tự nó chờ mãi |
| File chưa có Media Analysis | `unavailable: not_analyzed`, Host được chỉ chỗ phân tích |
| 4K HDR cần tone-map mà không có GPU | Khoá kèm lý do; CPU chỉ đạt 0,53–0,57× realtime **[đã đo]** |

### Hết slot hoặc hết upload

Theo #56 và [ADR 0004](../adr/0004-encode-slots-from-playback-tickets.md): coordinator trả bản cao nhất đang chạy, không vượt mức
Viewer xin; web phát nó làm nền mờ dưới bảng chọn và hỏi lại mỗi 5 s. Không có bản nào thì chỉ có bảng chọn; Viewer ở Joining nên
Room không chờ. Upload tính theo từng Viewer bằng
bitrate của Variant; file không ghi bitrate thì lấy `dung lượng × 8 / thời lượng`.

## 11. Thứ tự làm

Mỗi bước là một PR chạy được.

| Bước | Nội dung | Xong khi |
|---|---|---|
| **1. Direct Play** | Ticket, `/file`, `OpenPlayback`, bỏ ô chọn file, sửa ba lỗi mục 3, sửa lab | 5 Viewer phát MP4 từ server; p99 không kém baseline; pause 5 phút rồi chạy tiếp được |
| **2. Cổng đo PTS** (xong) | Script và số đo ở mục 9 | Có bảng kết quả và bộ cờ đã chốt |
| **3. Remux và Transcode tiếng** (xong) | EncodeRun, `PUT`, cache, player MSE, vòng hỏi `bootId` | MKV + DTS phát trên Chrome; seek file > 50 GB; kill media server vẫn hồi phục |
| **4. Transcode hình** (xong) | Encoder, slot, `slot_exhausted`, hộp thoại | Hết slot không ai bị kẹt; hai Viewer cùng mức chỉ có một ffmpeg |
| **5. Đo và ghi** (xong) | Lab trộn ba phương thức × Sync Policy | Số vào `docs/scenarios.md` |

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

### Transcode hình trên app thật (bước 4)

Nhóm `transcode` của [`segment-playback-lab.sh`](scripts/segment-playback-lab.sh): hai Viewer trở lên cùng Room, cùng máy và cách đo
với mục 9. 2026-12-26.

| Ca | Kết quả |
|---|---|
| 4K HEVC, GOP 10 s, Room trần 720p, hai Viewer | Một ffmpeg cho cả hai; seek tới lúc phát lại 0,7–1,1 s; 0 frame lệch; Skew 0,5–22 ms, có một lượt 184 ms ngay sau seek xa |
| 60 fps trong Room trần 30 fps | 0 frame lệch, PTS giữ nguyên |
| Hết Encode Slot | Xem tạm bản 480p đang chạy, khớp phòng; có slot thì tự vào 720p sau 3,8–4,3 s |
| Hết upload | Bản gốc bị khoá kèm lý do; chọn 360p thì phát, Skew 1–7 ms |
| Dữ liệu hình hỏng | Tự đổi sang Transcode hình một lần, rồi khớp phòng |
| Chỉ âm thanh | In sync, seek được, quay lại có hình được |
| HDR trong Room trần thấp hơn | Khoá kèm lý do, vẫn nghe được tiếng |
| Người giữ slot rời đi | Slot được nhả sau 15,2 s |
| Tiếng hoặc hình vào muộn 2 s | Phát được từ đầu và sau khi seek về đầu |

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
| `SlowEncodeAfterMs` | 10 000 | Lựa chọn; đủ để phần khởi động ffmpeg không bị tính là chậm |
| `LiveTranscodeMaxHeight` | 1 080 | Lựa chọn; mức cao nhất đã đo trên CPU (mục 9) |
| Bitrate mỗi mức | 1–8 Mbit/s; 1,5–12 khi trên 30 fps | [YouTube](https://support.google.com/youtube/answer/1722171), bảng SDR |
| `OPEN_RETRY_MS` | 5 000 | Lựa chọn |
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
