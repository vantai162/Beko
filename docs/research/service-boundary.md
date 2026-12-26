# Ranh giới service C# / Go / web

Issue: [#29](https://github.com/vantai162/Beko/issues/29). Quyết định: [ADR 0001](../adr/0001-coordinator-owns-room-state.md).
Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md).

Ba service, đặt tên theo `AGENTS.md`: **coordinator** (C# / ASP.NET Core, `server/`), **media server** (Go + Pion,
`media/`), **web** (React, `web/`). Tất cả chạy bằng một `docker compose` trên cùng một máy
([overview](../product/overview.md)).

## Câu hỏi

Ai giữ state của Room và playhead, ai là nguồn clock, signaling WebRTC đi qua đâu, và các service nói với nhau bằng
contract nào? Mở khoá [#8](https://github.com/vantai162/Beko/issues/8), [#20](https://github.com/vantai162/Beko/issues/20),
[#31](https://github.com/vantai162/Beko/issues/31) và phần lớn story của [#32](https://github.com/vantai162/Beko/issues/32).

Tiêu chí chọn: **đúng cho bài toán sync trước**. State dùng để đồng bộ (playhead, đồng hồ) chỉ có một nơi giữ, và không
service nào restart làm mất Room. Không phá ràng buộc nghiệp vụ (không tài khoản, Host không đi trước, một instance
nhiều Room, Room sống qua restart). Giữa các phương án cùng đạt tiêu chí đó thì chọn cái ít thành phần hơn.

## Tóm tắt kết luận

- **Coordinator giữ mọi state của Room**, gồm playhead và đồng hồ gốc. Media server là "thợ" không giữ state lâu dài:
  coordinator bảo phát gì, từ đâu, lúc nào. Giống Jellyfin: server giữ state, client tự sửa lệch
  ([jellyfin-syncplay §1.3](jellyfin-syncplay.md#13-ai-giữ-trạng-thái)).
- **Playhead là một mốc**: `{positionMs, atServerMs, playing}`. Vị trí lúc `t` = `positionMs + (t − atServerMs)` khi
  đang phát. Mọi lệnh play/pause/seek là **lệnh hẹn giờ ở tương lai**, nên một chặng mạng nội bộ thêm không làm tăng Skew.
- **Một đồng hồ cho cả instance.** Container đọc chung `CLOCK_REALTIME` với máy host: time namespace của Linux chỉ tách
  `CLOCK_MONOTONIC` và `CLOCK_BOOTTIME` ([time_namespaces(7)](https://man7.org/linux/man-pages/man7/time_namespaces.7.html#NOTES)).
  Coordinator và media server cùng đọc giờ hệ thống, không cần sync với nhau. Viewer sync đồng hồ với coordinator.
- **Trình duyệt chỉ có một kết nối điều khiển: SignalR tới coordinator.** Signaling WebRTC cũng đi qua đó; coordinator
  chuyển tiếp sang media server. Media server không mở API nào ra ngoài, chỉ mở cổng UDP cho media.
- **Coordinator → media server: HTTP + JSON, một chiều.** Media server không gọi ngược coordinator. Lệnh dạng "trạng thái
  mong muốn" (`PUT`, idempotent), nên media server restart thì coordinator chỉ việc gửi lại.
- **Chất lượng mạng của Viewer đi lên bằng cách coordinator hỏi định kỳ** (`GET .../stats`), không phải media server
  báo lên. Coordinator quyết định hạ Variant và báo Viewer kèm lý do ([Mạng một Viewer yếu đi](#mạng-một-viewer-yếu-đi-server-stream)).
- **Versioning**: ba service luôn triển khai cùng nhau, nên chỉ cần tiền tố `/v1` trên API nội bộ và quy tắc có sẵn
  "đổi contract ở cả hai phía trong cùng một thay đổi" (`AGENTS.md`).

## Phương án

### Phương án 1: coordinator giữ mọi state, media server không state (chọn)

- **Coordinator**: Room, Host, Playback Control, Room Settings, Viewer (token, tên, trạng thái In sync / Correcting /
  Lagging / Joining / Away), đợt chờ của Wait for All, Break Request, playhead, đồng hồ gốc, signaling.
- **Media server**: với mỗi Room đang dùng Server Stream, một luồng phát theo mốc coordinator gửi; với mỗi Viewer, một
  `PeerConnection`. Toàn bộ là state "dựng lại được" từ lệnh của coordinator.
- **Web**: phát, tự sửa lệch theo mốc và đồng hồ đã sync, báo trạng thái player lên coordinator.

Pros: một nguồn sự thật; một chỗ phải lưu để sống qua restart; logic sync viết một lần (C#) cho cả Client Playback và
Server Stream; làm được Client Playback trước khi có media server.
Cons: thêm một chặng C# → Go cho Server Stream; coordinator gánh phần lớn logic.

### Phương án 2: media server giữ playhead và đồng hồ cho Server Stream

- **Coordinator**: Room, quyền, Viewer.
- **Media server**: playhead và đồng hồ khi Room dùng Server Stream; báo sự kiện ngược về coordinator.

Pros: đồng hồ, playhead và video ở cùng một process.
Cons: Client Playback không qua media server, nên playhead có **hai nơi giữ** tuỳ Delivery Mode; đổi Delivery Mode giữa
chừng phải chuyển playhead giữa hai service; logic sync chia đôi C# và Go; contract hai chiều; hai chỗ phải lưu.

### Tình huống lỗi

| Tình huống | Phương án 1 | Phương án 2 |
|---|---|---|
| **Media server restart** | Video của các Room Server Stream tạm mất. Coordinator thấy `bootId` đổi (xem `GET /v1/health`), gửi lại `PUT` cho từng Room, báo các Viewer bị ảnh hưởng đàm phán lại WebRTC; họ đi qua Joining. **Room, playhead, quyền giữ nguyên.** | Mất playhead, trừ khi media server cũng có chỗ lưu. Coordinator không biết phòng đang ở đâu |
| **Coordinator restart** | Mất state trong RAM; lưu ở đâu do [#30](https://github.com/vantai162/Beko/issues/30) quyết (yêu cầu: Room sống qua restart, [user-journey](../product/user-journey.md) mục 17). Khi lên lại: đọc state đã lưu, Room về pause; `GET /v1/streams` rồi `DELETE` luồng không còn Room, `PUT` lại luồng còn. Client SignalR tự kết nối lại; Viewer dùng token để vào lại | Luồng vẫn chạy nhưng mất Room và quyền. Phải ghép state từ hai service khi lên lại |
| **Viewer mất mạng** | Coordinator thấy SignalR đứt, tối đa sau `ClientTimeoutInterval` (mặc định 30 s, [SignalR configuration](https://learn.microsoft.com/en-us/aspnet/core/signalr/configuration#configure-server-options)); coi như stall theo [sync-policy](../product/sync-policy.md) mục 16. Media server không cần làm gì; peer của Viewer tự hết hạn hoặc bị `DELETE`. Vào lại: token cũ, qua Joining | Coordinator thấy SignalR đứt nhưng Wait for All cần playhead ở media server: hai service phải trao đổi qua lại |
| **Mạng một Viewer yếu đi (Server Stream)** | Media server thấy trước (mất gói, ước lượng băng thông giảm) nhưng không báo lên; coordinator hỏi định kỳ, tự quyết hạ Variant và báo Viewer. Chi tiết ở [mục dưới](#mạng-một-viewer-yếu-đi-server-stream) | Media server thấy và tự hạ được, nhưng không biết Viewer đang để Auto hay chọn cố định; vẫn phải báo ngược lên coordinator để Viewer biết lý do |

### Mạng một Viewer yếu đi (Server Stream)

Ràng buộc nghiệp vụ ([quality](../product/quality.md) mục 20, 21): lựa chọn đã lưu của Viewer không bị ghi đè; khi bị
hạ, Viewer được biết là đang bị hạ và vì sao (mạng / máy / server quá tải); server quá tải thì báo cả Host.

| Bước | Ai | Làm gì |
|---|---|---|
| Phát hiện | Media server | Đo liên tục cho từng Viewer: băng thông ước lượng của GCC ở chế độ chỉ đo, tỉ lệ mất gói và RTT từ RTCP receiver report ([sfu-anatomy](sfu-anatomy.md), phương án C). Đo luôn tải encode của chính nó. Chỉ đo, không tự đổi Variant |
| Lấy số đo | Coordinator | Mỗi `MediaStatsInterval` gọi `GET /v1/streams/{roomId}/stats` cho từng Room đang Server Stream. Contract vẫn một chiều |
| Quyết định | Coordinator | So số đo với Variant đang phát và Viewer Settings: Auto thì hạ (hoặc nâng lại khi mạng hồi); chọn cố định thì chỉ đề xuất. Ngưỡng hạ/nâng chốt ở story Auto và Degrade then Skip, không thuộc issue này |
| Thực hiện | Coordinator → media server | `PUT /v1/streams/{roomId}/viewers/{viewerId}/variant` |
| Báo | Coordinator → web | Event `QualityChanged` cho Viewer đó, kèm `reason`; cả Room thấy qua `ViewerChanged` (mục 21: cả phòng xem được chất lượng của nhau). `reason: "serverLoad"` thì báo thêm Host |

Lý do **máy** (giải mã không kịp, rớt frame) media server không thấy được vì gói tin vẫn tới đủ. Lý do này sẽ lấy từ
`ReportFrameTimings` mà web đã gửi lên coordinator, khi story Auto chốt ngưỡng tỉ lệ rớt frame
([quality](../product/quality.md), câu hỏi còn mở). Thêm nó không đổi ranh giới: vẫn là coordinator quyết.

### Signaling WebRTC

| | Qua coordinator (SignalR) (chọn) | Trình duyệt nói thẳng với media server (HTTP, kiểu WHIP) |
|---|---|---|
| Kết nối của trình duyệt | Một (SignalR) | Hai (SignalR + HTTP tới Go) |
| Kiểm quyền | Một chỗ (coordinator) | Coordinator cấp token, Go phải kiểm |
| Mở ra ngoài | Chỉ cổng UDP media của Go | Thêm cổng HTTP của Go, CORS, TLS |
| Tiền lệ | Neko gửi offer/answer/candidate qua WebSocket sẵn có của app ([events.go#L19-L22](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/pkg/types/event/events.go#L19-L22)) | WHIP chuẩn hoá kiểu này cho chiều đẩy lên: `POST` SDP offer qua HTTP ([RFC 9725 §4.2](https://www.rfc-editor.org/rfc/rfc9725#section-4.2)) |

**Ai tạo offer**: media server, như Neko ([manager.go#L284](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/manager.go#L284)).
Server biết mình gửi track nào và Variant nào.

**Trickle ICE**: để contract một chiều, media server **chờ gom đủ candidate rồi mới trả offer**
(`GatheringCompletePromise`). Pion ghi rõ cái giá: kết nối khởi động lâu hơn, không ảnh hưởng khi đã kết nối
([gathering_complete_promise.go#L10-L16](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/gathering_complete_promise.go#L10-L16)).
Viewer lúc đó đang ở Joining, chờ thêm chấp nhận được. Candidate của trình duyệt vẫn trickle: web → SignalR →
coordinator → `POST` sang Go. Neko bật trickle mặc định
([config/webrtc.go#L64](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/config/webrtc.go#L64));
Beko bật sau nếu thời gian Joining đo được quá dài.

### Kênh C# ↔ Go

| | HTTP + JSON (chọn) | gRPC |
|---|---|---|
| Công cụ | Có sẵn ở cả hai phía | Cần `.proto` và sinh code hai phía |
| Thử tay | `curl` | Cần client riêng |
| Stream sự kiện hai chiều | Không (không cần vì contract một chiều) | Có |

Hai service gọi nhau bằng tên service trong mạng mặc định của Compose ([Docker docs](https://docs.docker.com/compose/how-tos/networking/#default-network-and-service-discovery)).
API của media server chỉ nằm trong mạng đó, không publish cổng ra máy host.

---

## Sơ đồ

```mermaid
flowchart LR
    subgraph Browser["Trình duyệt (web, React)"]
        UI[Player + UI]
    end
    subgraph Host["Máy self-host (docker compose)"]
        C["Coordinator (C#)<br/>Room, quyền, playhead,<br/>đồng hồ gốc, signaling"]
        M["Media server (Go + Pion)<br/>mã hoá, fan-out, Sender Report"]
        F[("Media File trên đĩa")]
        S[("State đã lưu (issue 30)")]
    end
    UI <-->|"SignalR /hubs/room<br/>lệnh, sự kiện, clock ping, SDP"| C
    C -->|"HTTP+JSON /v1 (nội bộ)"| M
    M -->|"WebRTC: RTP/RTCP qua UDP"| UI
    M --- F
    C --- S
    UI -.->|"Client Playback: tải file qua HTTP"| C
```

Pause khi Room dùng Server Stream:

```mermaid
sequenceDiagram
    participant V as Viewer bấm pause
    participant C as Coordinator
    participant All as Mọi Viewer
    participant M as Media server
    V->>C: Pause()
    C->>C: kiểm Playback Control, chốt mốc {positionMs, atServerMs = now + lead, playing: false}
    C-->>All: PlaybackCommand(pause, positionMs, atServerMs, issuedBy)
    C->>M: PUT /v1/streams/{roomId} (mốc mới)
    Note over All,M: Tới atServerMs: Viewer dừng ở positionMs; media server ngừng gửi frame sau positionMs
```

Client Playback đi cùng đường, bỏ bước gửi cho media server.

---

## Contract phác thảo

Tên và payload là điểm xuất phát cho #31; đổi được trong PR dựng khung nếu có lý do. Quy ước theo `AGENTS.md`: thời
gian qua mạng là **UTC epoch milliseconds** (số), JSON `camelCase` (mặc định của SignalR JSON protocol,
[SignalR configuration](https://learn.microsoft.com/en-us/aspnet/core/signalr/configuration#json-serialization-options)).

### Kiểu dùng chung

```ts
type Anchor = { positionMs: number; atServerMs: number; playing: boolean };
type ViewerState = "inSync" | "correcting" | "lagging" | "joining" | "away";
```

### SignalR hub `/hubs/room` (web ↔ coordinator)

Hub không giữ state trong thuộc tính của class (mỗi lần gọi là một instance mới,
[SignalR hubs](https://learn.microsoft.com/en-us/aspnet/core/signalr/hubs#inject-services-into-a-hub)); state nằm trong
service singleton của coordinator. Mỗi Room là một SignalR group. Reconnect cho `connectionId` mới và **không** giữ
group ([groups](https://learn.microsoft.com/en-us/aspnet/core/signalr/groups#groups-in-signalr),
[JS client](https://learn.microsoft.com/en-us/aspnet/core/signalr/javascript-client#automatically-reconnect)), nên
danh tính là **token của Viewer**, và client gọi lại `JoinRoom` trong `onreconnected`.

Client → server (method):

| Method | Tham số | Trả về | Ghi chú |
|---|---|---|---|
| `OpenPlayback` | `{ sourceSeq, method, audioTrackIndex, audioCodec, videoHeight, videoMaxFps, automatic }` | `PlaybackGrant` | Xin phát Media File của Source hiện tại; `ready` kèm URL, `slot_exhausted` và `upload_exhausted` kèm các mức để chọn và bản xem tạm nếu có, `unavailable` kèm lý do. `automatic`: Degrade then Skip tự xin ([#11](https://github.com/vantai162/Beko/issues/11)), hết chỗ thì vẫn `ready` với mức thấp hơn hoặc thứ đang phát, `code` nói thiếu gì ([ADR 0004](../adr/0004-encode-slots-from-playback-tickets.md), [media-delivery](media-delivery.md), [#47](https://github.com/vantai162/Beko/issues/47)) |
| `JoinRoom` | `inviteCode, displayName, viewerToken` | `RoomSnapshot { roomId, name, anchor, seq, viewerId, displayName, isHost, rejoined, viewerToken, syncPolicy, waitTimeoutMs, playbackControl, wait }` | Gọi cả lúc vào lần đầu và sau reconnect. Dùng mã mời thay `roomId` vì `roomId` hiện công khai trong `GET /api/instance` ([#8](https://github.com/vantai162/Beko/issues/8)). `viewerToken` ([#13](https://github.com/vantai162/Beko/issues/13)): token trình duyệt; token đã vào Room thì giữ `viewerId`, tên, vai trò và `rejoined: true`; token Host lúc tạo Room thì là Host; thiếu hoặc ngắn hơn 16 ký tự thì coordinator cấp token mới trong `viewerToken`. Vào Room không đổi playhead, không phát lệnh |
| `LeaveRoom` | | | |
| `ClockPing` | `clientSendMs` | `{ clientSendMs, serverReceiveMs, serverSendMs }` | 4 timestamp kiểu NTP, **số thực ms** (cắt xuống số nguyên làm offset lệch −0,5 ms, [#8](https://github.com/vantai162/Beko/issues/8)); thuật toán ở [client-playback-sync](client-playback-sync.md) |
| `ReportClock` | `{ offsetMs, rttMs, maxRttMs, sampleCount }` | | Mẫu đã lọc (RTT nhỏ nhất trong 16) và RTT lớn nhất của 16 mẫu gần nhất; coordinator log sai số ±`rttMs/2` và dùng `maxRttMs` để chọn `CommandLeadTime` |
| `Play` / `Pause` | | | Coordinator kiểm Playback Control |
| `Seek` | `positionMs` | | |
| `SetSyncPolicy` | `policy`: `waitForAll` \| `degradeThenSkip` \| `free` | | Chỉ Host ([#12](https://github.com/vantai162/Beko/issues/12), sync-policy mục 5); người khác nhận lỗi `not_host`, giá trị lạ `invalid_sync_policy`. Áp dụng ngay, ghi `syncPolicy` vào timeline. Đang có Wait thì Wait kết thúc và phòng chạy tiếp |
| `ForceRun` | | | Bỏ Wait cho cả phòng ([#10](https://github.com/vantai162/Beko/issues/10), sync-policy mục 8): Everyone thì ai cũng được, Host Only thì chỉ Host (`not_allowed`). `Play` lúc đang Wait làm đúng việc này |
| `WithdrawFromWait` | | | Tự rút khỏi Wait cho chính mình; ai cũng được ở mọi Playback Control |
| `SetWaitTimeout` | `timeoutMs` (5 000–120 000) | | Chỉ Host (`not_host`); giá trị ngoài khoảng `invalid_wait_timeout`. Áp dụng ngay cho Wait đang diễn ra (deadline vẫn tính từ lúc Wait bắt đầu) |
| `ReportPlayerState` | `{ state, positionMs, atServerMs }` | | Stall, Joining xong, Away |
| `ReportFrameTimings` | lô `{ mediaTimeMs, presentedAtMs }[]` | | Đo Skew, [#19](https://github.com/vantai162/Beko/issues/19) / [#20](https://github.com/vantai162/Beko/issues/20): mẫu 10 Hz, gửi mỗi giây; `presentedAtMs` là giờ server |
| `ReportViewerEvent` | `{ kind: "stateChanged" \| "variantChanged", atServerMs, state, variantId, reason }` | | Sự kiện cho timeline Skew ([#20](https://github.com/vantai162/Beko/issues/20)); `stateChanged` còn đổi trạng thái của Viewer trong `RoomViewers` (#9), và dưới Wait for All thì `lagging` lúc Room đang phát mở một Wait, `inSync` (hoặc `away`, `joining`) đưa Viewer ra khỏi Wait (#10). `atServerMs` là ms nguyên; `state` là `ViewerState`; `reason` của đổi Variant là `viewer` \| `auto` \| `degrade`. Giá trị lạ bị từ chối |
| `StartStream` | | | Xin kết nối Server Stream; coordinator trả `SdpOffer` |
| `SendSdpAnswer` | `sdp` | | |
| `SendIceCandidate` | `candidate` | | Trickle từ trình duyệt |

Server → client (event):

| Event | Payload |
|---|---|
| `RoomSnapshot` | Room Settings, Host, danh sách Viewer và trạng thái, `Anchor`, Source |
| `PlaybackCommand` | `{ kind: "play" \| "pause" \| "seek", anchor: Anchor, issuedBy, seq, leadMs }`; gửi cho cả Room, kể cả người bấm |
| `SyncPolicyChanged` | `{ policy, changedBy }`: gửi cho cả Room khi Host đổi Sync Policy; `changedBy` là tên hiển thị |
| `RoomWaitChanged` | `{ active, deadlineAtServerMs, waiting: [{ viewerId, displayName, online }], endReason, endedBy, fallenBack }`: Wait của Wait for All mở, đổi người, kết thúc (`ready` \| `timeout` \| `forced` \| `withdrawn` \| `cancelled`), hoặc có người rơi về Degrade then Skip (`fallenBack`). Mở và kết thúc Wait đi kèm `PlaybackCommand` pause/play có `issuedBy = "waitForAll"` (hoặc người bấm "Chạy luôn"), gửi trước event này |
| `WaitTimeoutChanged` | `{ timeoutMs, changedBy }` |
| `RoomViewers` | `[{ viewerId, displayName, isHost, state, online, quality, fallenBack }]`: cả danh sách, gửi cho cả Room khi có người vào, mất kết nối hoặc đổi trạng thái ([#9](https://github.com/vantai162/Beko/issues/9)); thay cho `ViewerChanged` phác thảo trước đây. `fallenBack`: Wait for All đã thôi chờ người này, máy của họ tự theo Degrade then Skip (#11) |
| `QualityChanged` | `{ variantId, chosenVariantId, reason: "network" \| "device" \| "serverLoad" \| "recovered" }`; gửi riêng cho Viewer bị đổi, và cho Host khi `serverLoad` |
| `RoomEvent` | `{ kind, actor, ... }` cho thông báo "ai làm gì" ([user-journey](../product/user-journey.md) mục 2) |
| `SdpOffer` | `{ sdp }` |
| `StreamReset` | Media server vừa restart: đàm phán lại |

Các method của Room Settings, chuyển Host, Break Request, đợt chờ... thêm vào hub này khi làm story của #32; không liệt
kê hết ở đây.

### HTTP nội bộ coordinator → media server

Remux và Transcode của Client Playback dùng `/v1/playback/...`, đã có trong code:
[ADR 0003](../adr/0003-client-playback-segments-through-coordinator.md). Bảng dưới là phác thảo cho Server Stream.

| Method | Đường dẫn | Body | Trả về |
|---|---|---|---|
| `GET` | `/v1/health` | | `{ bootId, version }`; `bootId` đổi mỗi lần process khởi động |
| `GET` | `/v1/streams` | | danh sách `roomId` đang phát (dùng khi coordinator lên lại) |
| `PUT` | `/v1/streams/{roomId}` | `{ source: { path }, variants: [...], anchor: Anchor }` | Trạng thái mong muốn; gửi lại bao nhiêu lần cũng ra cùng kết quả |
| `DELETE` | `/v1/streams/{roomId}` | | |
| `GET` | `/v1/streams/{roomId}/stats` | | `{ encodeLoad, viewers: [{ viewerId, variantId, estimatedBitrateBps, fractionLost, rttMs }] }`; chỉ là số đo, media server không quyết gì |
| `POST` | `/v1/streams/{roomId}/viewers/{viewerId}` | `{ variantId }` | `{ sdp }` offer, đã gom đủ candidate |
| `PUT` | `/v1/streams/{roomId}/viewers/{viewerId}/answer` | `{ sdp }` | |
| `POST` | `/v1/streams/{roomId}/viewers/{viewerId}/candidates` | `{ candidate }` | |
| `PUT` | `/v1/streams/{roomId}/viewers/{viewerId}/variant` | `{ variantId }` | Đổi Variant |
| `DELETE` | `/v1/streams/{roomId}/viewers/{viewerId}` | | |

Media server suy timestamp RTP từ `anchor` và PTS của file, ghi Sender Report bằng giờ hệ thống
([sfu-anatomy](sfu-anatomy.md), phương án C).

### Versioning

- API nội bộ: tiền tố `/v1`. Đổi không tương thích thì đổi cả hai phía trong cùng PR; không cần giữ hai phiên bản song
  song vì ba service luôn chạy cùng một bản `docker compose`.
- SignalR: web và coordinator cũng ra cùng bản. `RoomSnapshot` mang `protocolVersion`; tab cũ mở từ trước khi nâng cấp
  thấy khác số thì tự tải lại trang.

---

## Số đo

**Container đọc chung đồng hồ giờ thực với host.** Script
[`scripts/container-clock.sh`](scripts/container-clock.sh) lấy giờ host trước, giờ trong container (`Date.now()` của
Node), giờ host sau. Đồng hồ chung thì giờ container nằm trong khoảng đó.

```bash
docs/research/scripts/container-clock.sh 10 node:22-alpine
```

Kết quả một lần chạy (Linux, Docker 29.10.1, image `node:22-alpine`, 10 lần): **10/10** lần giờ container nằm trong
khoảng giờ host. Giới hạn của phép đo: khoảng rộng 367–2281 ms vì gồm thời gian khởi động container, nên phép đo
chỉ loại trừ lệch lớn hơn độ rộng khoảng; căn cứ chính là [time_namespaces(7)](https://man7.org/linux/man-pages/man7/time_namespaces.7.html#NOTES).
Nếu Docker chạy container trong một VM, coordinator và media server vẫn cùng nằm trong VM đó (một `docker compose`),
nên vẫn đọc chung một đồng hồ; Beko không cần đồng hồ của container khớp với máy bên ngoài VM.

**Một chặng HTTP C# → Go trong Compose** (đo ở [#31](https://github.com/vantai162/Beko/issues/31) bằng
[`scripts/dev-smoke.sh`](../../scripts/dev-smoke.sh), 100 lần `GET /v1/health` qua `HttpClient` của coordinator, cùng
máy Linux ở trên): p50 0,39 ms, p99 0,55 ms, lớn nhất 1,39 ms. Nhỏ hơn hàng trăm lần so với `CommandLeadTime`
(≥ 500 ms), nên chặng thêm này không ảnh hưởng lệnh hẹn giờ.

Chưa đo, chuyển sang [#72](https://github.com/vantai162/Beko/issues/72) / [#70](https://github.com/vantai162/Beko/issues/70):
kích thước SDP offer thật so với giới hạn tin nhắn SignalR 32 KB
([SignalR configuration](https://learn.microsoft.com/en-us/aspnet/core/signalr/configuration#configure-server-options));
thời gian Joining khi không trickle từ server.

## Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Ai đặt | Trade-off |
|---|---|---|---|
| Trickle ICE từ media server | tắt | Instance (env) | Bật: Joining nhanh hơn, nhưng cần kênh Go → coordinator |
| Thời gian coi Viewer mất kết nối (`ClientTimeoutInterval`) | 30 s (mặc định SignalR) | Instance (env) | Ngắn: phát hiện nhanh hơn, dễ báo nhầm khi mạng chập chờn. Phải giữ ít nhất gấp đôi khoảng keep-alive của client ([SignalR configuration](https://learn.microsoft.com/en-us/aspnet/core/signalr/configuration#configure-timeout-and-keep-alive-options)) |
| Lịch tự kết nối lại của web | 0, 2, 10, 30 s rồi dừng (mặc định SignalR) | Web | Beko nên thử lại lâu hơn vì Room sống qua restart; con số chốt ở #31 |

Không có tuỳ chọn cho người dùng cuối ở issue này.

## Đề xuất

**Phương án 1**, signaling qua coordinator, HTTP + JSON một chiều, server không trickle. Lý do:

1. Một nguồn sự thật cho playhead, dùng chung cho cả hai Delivery Mode.
2. Media server restart không làm mất Room, chỉ cần gửi lại trạng thái mong muốn.
3. Làm được Client Playback (C# + web) trước khi có media server, đúng ưu tiên Media File trước.
4. Ít thứ phải mở ra ngoài và ít công cụ nhất.

**Named constant đề xuất:**

| Tên | Giá trị | Nguồn |
|---|---|---|
| `CommandLeadTime` | `clamp(2 × RTT lớn nhất trong Room, 500 ms, 3000 ms)` | Jellyfin ([jellyfin-syncplay §3.1](jellyfin-syncplay.md#31-lệnh-hẹn-giờ-thực-thi-tại-t)); trần 3 s là lựa chọn UX; số đo ở [client-playback-sync](client-playback-sync.md) mục 5 (#8) |
| `MediaHealthInterval` | 2 s | *Lựa chọn*: thời gian phát hiện media server restart chậm nhất; một `GET` nội bộ mỗi 2 s gần như không tốn gì |
| `MediaStatsInterval` | 1 s | *Lựa chọn*: bằng chu kỳ Sender Report (`SenderReportInterval`, [sfu-anatomy](sfu-anatomy.md)); quyết định hạ chất lượng không cần nhanh hơn, mỗi Room một `GET` nội bộ mỗi giây |
| `ClientTimeoutInterval` | 30 s | Mặc định SignalR (link ở trên); xem lại khi đo reconnect |

ADR: [0001](../adr/0001-coordinator-owns-room-state.md). Không cập nhật `docs/scenarios.md` vì đây không phải cơ chế cho
một cặp (Delivery Mode, Source).

## Câu hỏi còn mở

1. **Lưu state ở đâu** để Room sống qua restart: file, SQLite hay Redis? Mặc định: coordinator giữ trong RAM, #30 quyết.
2. **Client Playback tải Media File từ đâu**: coordinator phục vụ file qua HTTP, hay một service file riêng? Mặc định:
   coordinator (một cổng ra ngoài). Xem lại khi làm Direct Play / Remux ([#51](https://github.com/vantai162/Beko/issues/51)).
3. **Một instance nhiều Room** dùng chung một process media server. Hết CPU encode thì sao? Thuộc Quality Ceiling của
   instance ([quality](../product/quality.md)); không đổi ranh giới.

## Story tiếp theo

- [#31](https://github.com/vantai162/Beko/issues/31) Khung repo ba service: dựng theo sơ đồ và contract ở trên; đo độ trễ
  HTTP nội bộ (đã đo, ở trên).
- [#8](https://github.com/vantai162/Beko/issues/8) Clock chung và lệnh hẹn giờ: `ClockPing`, `PlaybackCommand`,
  `CommandLeadTime`.
- [#20](https://github.com/vantai162/Beko/issues/20) Skew telemetry: `ReportFrameTimings`.
- [#30](https://github.com/vantai162/Beko/issues/30) State và persistence: state cần lưu là state của coordinator; media
  server không cần lưu gì.
- [#72](https://github.com/vantai162/Beko/issues/72) Media server: API `/v1/streams` ở trên.
