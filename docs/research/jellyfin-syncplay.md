# Mổ xẻ Jellyfin SyncPlay

Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md).

## Nguồn và phiên bản đã đọc

- Server: `jellyfin/jellyfin` tại commit [`645b813`](https://github.com/jellyfin/jellyfin/tree/645b8138e9a5619627a0a14fbdd4e9187b23d749) (master, 2026-12-11).
- Web client: `jellyfin/jellyfin-web` tại commit [`3088645`](https://github.com/jellyfin/jellyfin-web/tree/30886459be7ce90f9fb330244d2f63d918c0b381) (master, 2026-12-11), thư mục `src/plugins/syncPlay`.
- `jellyfin-apiclient-javascript` tại [`0595869`](https://github.com/jellyfin/jellyfin-apiclient-javascript/tree/0595869949a6da0b9e62f6a2c4a4e349f5282109) (endpoint mà web client gọi).
- Issue/PR trên GitHub, blog release 10.6 trên `jellyfin.org`.

Mọi link code là permalink theo commit ở trên nên số dòng không trôi. **Lưu ý phiên bản**: group-wait timeout 30 s và `MaxCatchUpOffset` chỉ có từ 12.x (merge tháng 9/2026, xem §2). Bản 10.x cũ hơn không có timeout nào phía server.

Không tìm thấy tài liệu chính thức nào mô tả giao thức. Trang docs chỉ nhắc SyncPlay khi nói về reverse proxy ([apache.md](https://github.com/jellyfin/jellyfin.org/blob/master/docs/general/post-install/networking/8_reverse-proxy/apache.md)). Vì vậy code là nguồn chính.

---

## TL;DR

- **Server giữ state của group, client tự sync.** Server chạy state machine 4 trạng thái (Idle / Waiting / Paused / Playing) và chỉ lưu một "mốc": `PositionTicks` tại thời điểm `LastActivity`. Mọi việc khớp frame diễn ra ở client: client ước lượng giờ server rồi ngoại suy vị trí ([Group.cs#L374-L376](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L374-L376)).
- **Sync đồng hồ kiểu NTP qua HTTP**: 4 timestamp, giữ 8 mẫu gần nhất, lấy mẫu có RTT nhỏ nhất. Đo dày lúc đầu, sau đó 60 s mới đo một lần.
- **Unpause luôn được lên lịch ở tương lai**: `now + max(2 × ping cao nhất, 500 ms)`. Pause thì thi hành ngay khi nhận, sau đó seek về vị trí server chốt.
- **Wait for All dựa trên event buffering của player.** Một Viewer báo `Buffering` thì cả group sang Waiting và mọi người khác pause. Từ 12.x có timeout 30 s, hết hạn thì group chạy tiếp không chờ người đó.
- **Sửa lệch trong lúc phát (SpeedToSync/SkipToSync) bị TẮT mặc định từ cuối 2023** vì gây nhiều lỗi ([web#5003](https://github.com/jellyfin/jellyfin-web/pull/5003)).
- **Không có Host.** Mọi thành viên đều được play/pause/seek/đổi queue, kể cả ép cả group chạy khi có người còn đang buffer.
- **Skew thực tế**: LAN và direct play thì người dùng báo "khớp hoặc lệch vài ms". Khi có người transcode thì lệch **~1–5 s** (nguyên nhân là seek không chính xác của ffmpeg, không phải giao thức). Sau khi seek, có báo cáo lệch "nhiều giây, có khi cả phút".

---

## 1. Giao thức

### 1.1 Kênh truyền

| Hướng | Cơ chế | Nguồn |
|---|---|---|
| Client → Server | REST `POST /SyncPlay/{New,Join,Leave,SetNewQueue,Unpause,Pause,Stop,Seek,Buffering,Ready,SetIgnoreWait,NextItem,PreviousItem,SetRepeatMode,SetShuffleMode,Queue,…,Ping}`, `GET /SyncPlay/List` | [SyncPlayController.cs#L54-L433](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Jellyfin.Api/Controllers/SyncPlayController.cs#L54-L433) |
| Server → Client | WebSocket message `SyncPlayCommand` và `SyncPlayGroupUpdate` | [SessionMessageType.cs#L16-L17](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Model/Session/SessionMessageType.cs#L16-L17), [SessionManager.cs#L1441-L1454](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/Session/SessionManager.cs#L1441-L1454) |
| Time sync | `GET /GetUTCTime` (server đã đánh dấu `Obsolete`) | [TimeSyncController.cs#L20-L34](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Jellyfin.Api/Controllers/TimeSyncController.cs#L20-L34), [apiClient.js#L752-L759](https://github.com/jellyfin/jellyfin-apiclient-javascript/blob/0595869949a6da0b9e62f6a2c4a4e349f5282109/src/apiClient.js#L752-L759) |

### 1.2 Message types

- **Request (client → server)**, `PlaybackRequestType`: `Play, SetPlaylistItem, RemoveFromPlaylist, MovePlaylistItem, Queue, Unpause, Pause, Stop, Seek, Buffer, Ready, NextItem, PreviousItem, SetRepeatMode, SetShuffleMode, Ping, IgnoreWait` ([PlaybackRequestType.cs#L6-L92](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Model/SyncPlay/PlaybackRequestType.cs#L6-L92)).
  - `Buffer`/`Ready` mang theo `When` (giờ server đã quy đổi), `PositionTicks`, `IsPlaying`, `PlaylistItemId` ([PlaybackCore.js#L133-L158](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L133-L158)).
- **Command (server → client)**, `SendCommandType`: `Unpause, Pause, Stop, Seek` ([SendCommandType.cs#L6-L27](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Model/SyncPlay/SendCommandType.cs#L6-L27)).
  - Mỗi command gồm `GroupId, PlaylistItemId, When` (giờ UTC phải thi hành), `PositionTicks, Command, EmittedAt` ([SendCommand.cs#L19-L63](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Model/SyncPlay/SendCommand.cs#L19-L63)).
  - Server luôn gán `When = LastActivity` và `PositionTicks = PositionTicks` của group ([Group.cs#L464-L473](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L464-L473)).
- **Group update**, `GroupUpdateType`: `UserJoined, UserLeft, GroupJoined, GroupLeft, StateUpdate, PlayQueue, NotInGroup, GroupDoesNotExist, LibraryAccessDenied` ([GroupUpdateType.cs#L6-L52](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Model/SyncPlay/GroupUpdateType.cs#L6-L52)).
  - `PlayQueue` chứa playlist và `StartPositionTicks`. Nếu đang Playing thì `StartPositionTicks` đã được ngoại suy tới thời điểm gửi ([Group.cs#L704-L731](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L704-L731)).
- **Broadcast filter**: `CurrentSession`, `AllGroup`, `AllExceptCurrentSession`, `AllReady` (chỉ những người không buffering) ([Group.cs#L210-L228](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L210-L228)).

### 1.3 Ai giữ trạng thái

**Server giữ state của group.** Lớp `Group` lưu state hiện tại, `PositionTicks`, `LastActivity`, play queue và danh sách thành viên ([Group.cs#L63-L174](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L63-L174)). Về mỗi thành viên, server **chỉ biết** `Ping`, `IsBuffering`, `IgnoreGroupWait` ([GroupMember.cs#L46-L58](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupMember.cs#L46-L58)). Server **không biết Skew của từng client**: client tự tính `playbackDiffMillis` nhưng không gửi lên. Giá trị này chỉ hiện trong stats ở client ([Manager.js#L440-L447](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/Manager.js#L440-L447)).

Ghi chú trong code nói rõ triết lý: *server chỉ giữ state nhất quán và thông báo thay đổi; việc khớp playback diễn ra ở client* ([Group.cs#L374-L376](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L374-L376)).

Mô hình vị trí là một **mốc**. Khi state là Playing, vị trí server tại thời điểm `t` bằng `PositionTicks + (t − LastActivity)`. Tốc độ phát được ngầm định là 1.0 ([PausedGroupState.cs#L70-L80](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PausedGroupState.cs#L70-L80)). Client dùng đúng công thức đó với command gần nhất ([PlaybackCore.js#L490-L493](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L490-L493)). Cùng giả định tốc độ 1.0 nên khi user đổi playback speed, SyncPlay ép về 1x ([web#7185](https://github.com/jellyfin/jellyfin-web/issues/7185)).

### 1.4 State machine của group

Bốn trạng thái ([GroupStateType.cs#L6-L27](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Model/SyncPlay/GroupStateType.cs#L6-L27)). Mỗi state là một class xử lý từng loại request (pattern State) ([GroupStates/](https://github.com/jellyfin/jellyfin/tree/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates)). Group mới tạo ở Idle ([Group.cs#L94](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L94)). State machine này được đưa vào bởi PR [#3194](https://github.com/jellyfin/jellyfin/pull/3194) ("Group-wait when one or more members of a group are buffering"), merge 12/2020.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Waiting: Play / Unpause / Next / Prev
    Paused --> Waiting: Play / Seek / Buffer / Join / Next / Prev
    Playing --> Waiting: Play / Seek / Buffer / Join / Next / Prev
    Paused --> Playing: Unpause
    Playing --> Paused: Pause
    Waiting --> Playing: tất cả Ready và ResumePlaying\nhoặc Unpause ép chạy\nhoặc timeout 30 s (ResumePlaying)
    Waiting --> Paused: tất cả Ready và không ResumePlaying\nhoặc timeout 30 s
    Paused --> Idle: Stop
    Playing --> Idle: Stop
    Waiting --> Idle: Stop
```

- **Idle**: không phát gì. Mọi Pause/Seek/Buffer/Ready nhận được đều bị đáp lại bằng `Stop` ([IdleGroupState.cs#L68-L95](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/IdleGroupState.cs#L68-L95)).
- **Waiting**: đang chờ mọi người Ready. Cờ `ResumePlaying` quyết định khi đủ người thì sang Playing hay Paused ([WaitingGroupState.cs#L41](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L41)). Đây là trạng thái phức tạp nhất (~700 dòng).
- **Paused / Playing**: hầu hết request ở đây chuyển sang Waiting. Chỉ Pause↔Unpause là đổi trực tiếp ([PlayingGroupState.cs#L53-L162](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PlayingGroupState.cs#L53-L162), [PausedGroupState.cs#L48-L159](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PausedGroupState.cs#L48-L159)).
- Gặp lệnh không khớp state ("client got lost"), server gửi lại state hiện tại riêng cho client đó ([PausedGroupState.cs#L88-L93](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PausedGroupState.cs#L88-L93), [PlayingGroupState.cs#L81-L86](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PlayingGroupState.cs#L81-L86)).
- Mọi request vào một group đều chạy tuần tự dưới `lock(group)` ([SyncPlayManager.cs#L352-L375](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L352-L375)).

### 1.5 Đồng bộ đồng hồ

- **Phương pháp**: kiểu NTP với 4 timestamp. `offset = ((t1 − t0) + (t2 − t3)) / 2`, `delay = (t3 − t0) − (t2 − t1)`, `ping = round(delay / 2)` ([TimeSync.js#L37-L53](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/timeSync/TimeSync.js#L37-L53)).
  - Server ghi `t1`, `t2` liền nhau trong cùng một handler. Chính comment trong code gọi đó là "useless information" ([TimeSyncController.cs#L25-L33](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Jellyfin.Api/Controllers/TimeSyncController.cs#L25-L33)).
  - Client lấy `t0`, `t3` bằng `new Date()`, tức wall clock độ phân giải ms và không đơn điệu ([TimeSyncServer.js#L15-L33](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/timeSync/TimeSyncServer.js#L15-L33)).
- **Lọc mẫu**: giữ 8 measurement gần nhất và dùng measurement có `delay` nhỏ nhất ([TimeSync.js#L11](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/timeSync/TimeSync.js#L11), [#L98-L108](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/timeSync/TimeSync.js#L98-L108)).
- **Tần suất**: chế độ "greedy" đo mỗi 1000 ms. Sau khi biến đếm `pings` đạt 3 thì chuyển sang mỗi 60000 ms (suy từ code: khoảng 4 mẫu cách nhau 1 s, rồi 1 mẫu mỗi phút) ([TimeSync.js#L12-L14](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/timeSync/TimeSync.js#L12-L14), [#L143-L148](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/timeSync/TimeSync.js#L143-L148)). Khi join group thì reset về greedy ([Manager.js#L384-L394](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/Manager.js#L384-L394)). Không có mô hình tốc độ trôi (clock rate) giữa các máy.
- **Chờ sync xong mới chạy**: command đến trước lần đo đầu tiên được xếp hàng chờ. Command có `EmittedAt` cũ hơn lúc join thì bị bỏ ([Manager.js#L269-L278](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/Manager.js#L269-L278)).
- **Báo ping cho server**: mỗi lần time sync cập nhật, client `POST /SyncPlay/Ping` ([Manager.js#L62-L69](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/Manager.js#L62-L69)). Server kẹp ping trong `[0, 10000]` ms, mặc định 500 ms ([Group.cs#L101-L113](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L101-L113), [#L483-L489](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L483-L489)). Phần kẹp mới thêm 9/2026 (commit `7ce911a`, "Clamp client reported ping").
- **Chỉnh tay**: setting `extraTimeOffset` (ms) cộng thẳng vào offset ([TimeSyncCore.js#L31](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/timeSync/TimeSyncCore.js#L31), [#L97-L98](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/timeSync/TimeSyncCore.js#L97-L98)).
- **Dung sai phía server**: nếu `When` client gửi lệch giờ server quá `TimeSyncOffset = 2000 ms` thì server coi client "không time sync đúng" và bỏ phần elapsed time ([Group.cs#L119](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L119), [WaitingGroupState.cs#L435-L443](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L435-L443)).

**Độ chính xác**: Jellyfin không công bố số đo nào cho riêng time sync. Theo công thức trên, sai số offset bị chặn bởi độ bất đối xứng đường đi, tối đa `delay/2` của mẫu được chọn. Đây là giới hạn lý thuyết của phương pháp, không phải số đo. Đo qua HTTP thì RTT còn gồm cả thời gian xử lý request ở server. Thêm nữa, giữa các lần đo cách nhau 60 s, offset không được cập nhật. Số liệu thực tế ở §5.

---

## 2. Chính sách khi buffering, late join, rời group

### 2.1 Phát hiện buffering (client)

- Player HTML phát event `waiting` → client đặt timer **3000 ms** (`minBufferingThresholdMillis`). Nếu trong khoảng đó `playing` chưa tới thì mới gửi `Buffering` ([HtmlVideoPlayer.js#L19](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/ui/players/HtmlVideoPlayer.js#L19), [#L68-L78](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/ui/players/HtmlVideoPlayer.js#L68-L78)). Event `playing` → gửi `Ready` ([PlaybackCore.js#L114-L127](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L114-L127)).
- Hệ quả: một Viewer có thể đứng hình **tới 3 s** trong khi người khác vẫn phát. Skew tăng tới đó rồi Wait for All mới kích hoạt.
- Có báo cáo web client không gửi `Buffering` khi mạng mất, vì event `waiting` không được bắt đúng ([web#7225](https://github.com/jellyfin/jellyfin-web/issues/7225), bản 10.11.0).

### 2.2 Cả group chờ thế nào (server)

Đây là bản gốc của **Wait for All**:

1. Group đang Playing mà nhận `Buffer` → sang Waiting, đặt `ResumePlaying = true` ([WaitingGroupState.cs#L356-L378](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L356-L378)). Sau đó:
   - Server chốt vị trí group: `PositionTicks += now − LastActivity`.
   - Server gửi `Pause` cho **những người không buffering** (`AllReady`). `When = now`, tức thi hành ngay.
   - Client nhận `Pause` thì pause rồi seek về đúng `PositionTicks` ([PlaybackCore.js#L328-L352](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L328-L352)). Như vậy mọi người dừng **cùng frame**, chỉ khác thời điểm dừng.
2. Group đang Paused mà nhận `Buffer` → sang Waiting với `ResumePlaying = false`. Chỉ người buffering bị pause ([WaitingGroupState.cs#L379-L389](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L379-L389)).
3. Khi nhận `Ready`, server tính `delay = vị trí group − vị trí client` (vị trí client = position báo lên cộng elapsed từ `When`) ([WaitingGroupState.cs#L430-L454](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L430-L454)).
   - Nếu `|delay|` vượt dung sai: client bị coi là "lost in time". Server gửi `Seek` riêng cho client đó và đánh dấu lại là buffering ([#L468-L482](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L468-L482)).
     - Dung sai là `MaxPlaybackOffset = 500 ms` ([Group.cs#L125](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L125)).
     - Riêng client đang tự phát để đuổi kịp sau buffering (không có seek mới) thì dung sai là `MaxCatchUpOffset = 60000 ms` ([IGroupStateContext.cs#L40](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/IGroupStateContext.cs#L40), [WaitingGroupState.cs#L464-L466](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L464-L466)).
   - Nếu vẫn còn người buffering: server gửi client này một `Pause` hẹn tại `now + delay`, tức "phát tiếp tới đúng vị trí group rồi dừng" ([#L487-L495](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L487-L495)).
   - Nếu tất cả đã Ready và `delay > 2 × ping cao nhất`: những người khác được hẹn `Unpause` tại `now + delay`. **Người đang bị tụt không phải seek.** Họ cứ phát tiếp, và đúng lúc họ chạm vị trí group thì cả group chạy lại ([#L500-L514](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L500-L514)).
   - Ngược lại, cả group được hẹn `Unpause` tại `now + max(2 × ping cao nhất, 500 ms)` ([#L515-L527](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L515-L527)).
4. Nhánh Paused: client Ready lệch quá 500 ms bị `Seek` lại ([#L537-L551](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L537-L551)). Vòng lặp "seeking to wrong position" này là một lỗi người dùng hay gặp ([jellyfin#8785](https://github.com/jellyfin/jellyfin/issues/8785)).

Lỗi đáng học từ PR [#17797](https://github.com/jellyfin/jellyfin/pull/17797) (merge 9/2026): trước đó, client báo `IsPlaying` bỏ qua hoàn toàn bước kiểm tra vị trí. Log thực tế cho thấy một lệnh pause bị hẹn **1804 s** về sau. Bài học: mọi giá trị client báo lên phải có giới hạn.

### 2.3 Timeout và lối thoát

- **Server, 12.x trở lên**: `GroupWaitTimeout = 30000 ms`, quét mỗi 1000 ms ([Group.cs#L33](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L33), [SyncPlayManager.cs#L24](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L24), [#L428-L453](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L428-L453)).
  - Deadline tính cho **cả đợt chờ**. Người báo buffering liên tục không đẩy được deadline lùi lại ([Group.cs#L797-L811](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L797-L811)).
  - Hết hạn mà `ResumePlaying` đang bật → group xử lý như một `Unpause` ép chạy, bỏ qua người chưa sẵn sàng. Nếu không → group về Paused ([Group.cs#L738-L795](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L738-L795)).
  - Tính năng này được thêm bởi PR [#17938](https://github.com/jellyfin/jellyfin/pull/17938) để sửa [#17864](https://github.com/jellyfin/jellyfin/issues/17864): một client Android join giữa chừng mà không báo Ready thì group **kẹt Waiting vô hạn**. Người báo lỗi còn đề xuất thông báo lý do cho Host. Timeout hiện tại không gửi thông báo riêng nào, chỉ gửi command và `StateUpdate` thông thường.
- **Ép chạy thủ công**: bất kỳ ai gửi `Unpause` khi group đang Waiting (và `ResumePlaying`) đều làm cả group chạy ngay. `PlayingGroupState.IgnoreBuffering = true` khiến mọi `Buffer` sau đó bị bỏ qua cho tới lần đổi state kế tiếp ([WaitingGroupState.cs#L237-L251](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L237-L251), [PlayingGroupState.cs#L117-L122](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PlayingGroupState.cs#L117-L122)).
- **Tự rút khỏi việc chờ (`IgnoreWait`)**: một thành viên có thể "halt group playback". Group không chờ người đó nữa: `IsBuffering()` bỏ qua thành viên có `IgnoreGroupWait` ([Group.cs#L529-L540](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L529-L540), [WaitingGroupState.cs#L673-L696](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L673-L696), [Manager.js#L319-L348](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/Manager.js#L319-L348), menu ở [groupSelectionMenu.js#L128-L173](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/ui/groupSelectionMenu.js#L128-L173)).
- **Timeout phía client**: sau khi load item, client chờ `playbackstart` trong `WaitForEventDefaultTimeout = 30000 ms`. Quá hạn thì client tự `haltGroupPlayback`, tức tự đặt `IgnoreWait` ([Helper.ts#L27](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/Helper.ts#L27), [QueueCore.js#L169-L196](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/QueueCore.js#L169-L196)).
  - Hệ quả trên Chromium: tab ở background không được bắt đầu phát media, nên người đó bị loại khỏi group sau 30 s ([web#8581](https://github.com/jellyfin/jellyfin-web/issues/8581)). Issue này bị đóng theo chính sách LLM của dự án, không phải vì sai. Mô tả của nó khớp với code ở trên.

### 2.4 Late join (vào giữa lúc đang phát)

- Group đang Playing/Paused có người join → sang Waiting ([PlayingGroupState.cs#L38-L44](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PlayingGroupState.cs#L38-L44)). Sau đó server:
  - chốt vị trí group;
  - gửi `PlayQueue` cho người mới;
  - đánh dấu người mới là buffering;
  - **gửi `Pause` cho mọi người đang xem** ([WaitingGroupState.cs#L59-L94](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L59-L94)).
- Người mới tự ước lượng vị trí bắt đầu từ command/queue gần nhất rồi load item. Khi `playbackstart` thì pause tại chỗ và gửi `Ready` ([QueueCore.js#L203-L230](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/QueueCore.js#L203-L230), [#L169-L188](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/QueueCore.js#L169-L188)). Server kiểm tra lệch ≤ 500 ms (sai thì `Seek`) rồi hẹn cả group `Unpause` như §2.2.
- Hệ quả: **mỗi lần có người vào, cả phòng phải dừng** cho tới khi người đó load xong (tối đa 30 s nhờ timeout).
- Có báo cáo người join vào group **đang pause** bị mở ở vị trí ngoại suy sai, vì code ước lượng như thể group vẫn đang chạy ([web#8579](https://github.com/jellyfin/jellyfin-web/issues/8579), cũng bị đóng theo chính sách LLM).
- Khi tạo group lúc đang xem dở, người tạo vào thẳng Waiting và giữ trạng thái đang phát ([Group.cs#L299-L314](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L299-L314)).

### 2.5 Thành viên rời group

- Rời chủ động hoặc khi session kết thúc: `SessionManager.SessionEnded` → `LeaveGroup` ([SyncPlayManager.cs#L455-L464](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L455-L464)). Group rỗng thì bị xoá ([#L262-L267](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L262-L267)).
- Đang Waiting mà người buffering rời đi và không còn ai buffering → chạy lại (nếu `ResumePlaying`) hoặc về Paused ([WaitingGroupState.cs#L97-L129](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L97-L129)). Đang Playing/Paused thì không có gì xảy ra ([PlayingGroupState.cs#L47-L50](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PlayingGroupState.cs#L47-L50)).
- Reconnect cùng session vào lại group cũ thì được "restore", không tính thêm một lượt join ([SyncPlayManager.cs#L201-L209](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L201-L209), có từ PR [#4710](https://github.com/jellyfin/jellyfin/pull/4710)).

---

## 3. Sửa lệch trong lúc phát

### 3.1 Lệnh hẹn giờ ("thực thi tại T")

- **Unpause**: server đặt `LastActivity = now + max(2 × ping cao nhất, DefaultPing = 500 ms)` rồi broadcast `Unpause{When = LastActivity, PositionTicks}` ([PlayingGroupState.cs#L62-L80](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PlayingGroupState.cs#L62-L80)). Comment trong code thừa nhận khoảng trễ thêm vào "does not guarantee... that the command will be received in time" (#L71).
  - Trước đây phần floor 500 ms áp sai đơn vị, mới sửa 9/2026 (commit `0c05d9d`, "Apply the SyncPlay resume delay floor in the correct unit").
- **Client thi hành Unpause** ([PlaybackCore.js#L275-L321](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L275-L321)):
  - `When` (quy đổi về giờ local) còn ở tương lai → `setTimeout` tới lúc đó. Nếu client đang **đi trước** quá `minDelaySkipToSync` thì seek trước.
  - `When` đã qua (command tới muộn) → unpause ngay rồi seek tới vị trí ngoại suy.
  - Sync correction chỉ bật sau `maxDelaySpeedToSync / 2` kể từ lúc unpause.
  - Độ chính xác bị giới hạn bởi `setTimeout` và việc `play()` của player có độ trễ khởi động. Code không bù khoản này. Phần lệch còn lại để SpeedToSync xử lý.
- **Pause/Stop/Seek**: server đặt `When = now`, nên client thi hành ngay khi nhận ([PausedGroupState.cs#L70-L83](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/PausedGroupState.cs#L70-L83), [WaitingGroupState.cs#L315-L324](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L315-L324)).
  - Pause = pause rồi seek về `PositionTicks` ([PlaybackCore.js#L328-L352](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L328-L352)). Frame dừng giống nhau, nhưng người ở xa thấy thêm vài frame (khoảng độ trễ một chiều) rồi bị kéo lùi.
  - Seek = unpause + seek, chờ `playing`, pause, gửi `Ready` ([PlaybackCore.js#L383-L410](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L383-L410)). Nếu nhận trùng lệnh Seek, client cộng thêm offset ngẫu nhiên ±50 ms (`rangeWidth = 100`) để ép player seek thật ([#L217-L227](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L217-L227)).

### 3.2 SpeedToSync / SkipToSync

Hàm `syncPlaybackTime` chạy trên mỗi `timeupdate`, nhưng chỉ khi lệnh cuối là `Unpause` và client không buffering ([PlaybackCore.js#L508-L605](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L508-L605)). Mỗi lần chạy, nó tính `diff = vị trí server ngoại suy − vị trí local`.

Giá trị mặc định ([PlaybackCore.js#L49-L70](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L49-L70)). Người dùng chỉnh được trong dialog Settings ([editor.html](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/ui/settings/editor.html)):

| Setting | Mặc định | Ý nghĩa |
|---|---|---|
| `enableSyncCorrection` | **false** | Bật/tắt toàn bộ cơ chế sửa lệch |
| `useSpeedToSync` | true | Cho phép đổi `playbackRate` |
| `minDelaySpeedToSync` | 60 ms | Lệch tối thiểu để dùng SpeedToSync (dead zone) |
| `maxDelaySpeedToSync` | 3000 ms | Từ ngưỡng này trở lên dùng SkipToSync. Cũng quyết định nhịp kiểm tra (xem dưới) |
| `speedToSyncDuration` | 1000 ms | Thời gian tăng/giảm tốc |
| `useSkipToSync` | true | Cho phép seek |
| `minDelaySkipToSync` | 400 ms | Lệch tối thiểu để seek |
| `extraTimeOffset` | 0 ms | Bù offset đồng hồ bằng tay |

Logic chi tiết:

- **Nhịp kiểm tra**: tối đa một lần mỗi `maxDelaySpeedToSync / 2` (= 1500 ms với mặc định) ([#L546-L548](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L546-L548)).
- **SpeedToSync** khi `60 ≤ |diff| < 3000` ms và player hỗ trợ `playbackRate` ([#L558-L583](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L558-L583)).
  - Công thức: `speed = 1 + diff / duration`.
  - Nếu client đi trước nhiều tới mức speed tụt dưới 0.2, `duration` được kéo dài để speed không xuống dưới `MinSpeed = 0.2`.
  - Suy từ công thức với mặc định: speed nằm trong khoảng **0.2× tới gần 4×** (diff ≈ 3000 ms, duration 1000 ms).
  - Hết `duration` thì trả về 1.0.
  - Chính code ghi TODO: SpeedToSync "sounds bad on songs", lỗi trên Safari, khó theo kịp trên Android Chrome ([#L555-L557](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L555-L557)).
- **SkipToSync** (seek tới vị trí ngoại suy) khi `|diff| ≥ 400` ms mà nhánh SpeedToSync không áp dụng. Sau khi seek thì nghỉ 1500 ms ([#L584-L596](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L584-L596)).
  - Wrapper video HTML luôn báo có `playbackRate` ([HtmlVideoPlayer.js#L144-L146](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/ui/players/HtmlVideoPlayer.js#L144-L146)). Vì vậy trên web, với giá trị mặc định, SkipToSync thực tế chỉ kích hoạt khi lệch ≥ 3000 ms.
- **Tắt mặc định**: `enableSyncCorrection` bị đổi thành false cho mọi nền tảng qua PR [web#5003](https://github.com/jellyfin/jellyfin-web/pull/5003) (merge 2023-11-29, sửa [web#4972](https://github.com/jellyfin/jellyfin-web/issues/4972)). Lý do được nêu là cơ chế này "seems to cause a lot of issues when most people probably don't care about super precise syncing". Trước đó nó đã bị tắt trên mobile ([web#2946](https://github.com/jellyfin/jellyfin-web/issues/2946)).
  - Hệ quả: ở cấu hình mặc định, **Drift không được sửa**. Group chỉ khớp lại khi có pause/seek/buffer.

---

## 4. Quyền điều khiển

- **Quyền theo user, do admin đặt**: `SyncPlayAccess` có 3 mức `CreateAndJoinGroups` (mặc định), `JoinGroups`, `None` ([SyncPlayUserAccessType.cs#L6-L22](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/src/Jellyfin.Database/Jellyfin.Database.Implementations/Enums/SyncPlayUserAccessType.cs#L6-L22), [User.cs#L55](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/src/Jellyfin.Database/Jellyfin.Database.Implementations/Entities/User.cs#L55)). Phần kiểm tra quyền ở [SyncPlayAccessHandler.cs#L51-L80](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Jellyfin.Api/Auth/SyncPlayAccessPolicy/SyncPlayAccessHandler.cs#L51-L80).
- **Trong group không có Host.** Mọi endpoint điều khiển (Unpause/Pause/Seek/Stop/SetNewQueue/Queue/Next/…) chỉ yêu cầu policy `SyncPlayIsInGroup`, tức "đang ở trong một group" ([SyncPlayController.cs#L137-L418](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Jellyfin.Api/Controllers/SyncPlayController.cs#L137-L418)). Người tạo group không có quyền gì thêm (lớp `Group` không lưu ai là người tạo, [Group.cs#L290-L322](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L290-L322)). Tương đương Playback Control = **Everyone**, cố định.
- PR thêm "Playback and Playlist Access Control" (người tạo cấp/thu quyền điều khiển) và group Public/Invite only/Private ([jellyfin#4717](https://github.com/jellyfin/jellyfin/pull/4717)) **đã bị đóng, không merge** (2024-01-09).
- **Quyền thư viện**: mọi thành viên phải xem được mọi item trong queue. Nếu không, request đổi queue bị từ chối ([Group.cs#L258-L276](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L258-L276), [#L551-L555](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L551-L555)). Người không đủ quyền không join được (`LibraryAccessDenied`) và không thấy group trong danh sách ([SyncPlayManager.cs#L192-L199](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L192-L199), [#L296-L309](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L296-L309)).
- **Autoplay**: trước khi vào group, client thử phát một file âm thanh im lặng để xin quyền autoplay trong lúc user đang click ([playbackPermissionManager.js#L38-L49](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/ui/playbackPermissionManager.js#L38-L49)).

---

## 5. Hạn chế đã biết và Skew thực tế

### 5.1 Skew người dùng báo cáo

| Bối cảnh | Skew báo cáo | Nguồn |
|---|---|---|
| Lúc ra mắt (10.6, 2020) | "a delay between clients of only a couple of milliseconds" (theo nhóm dev, không có phương pháp đo) | [Blog 10.6.0](https://github.com/jellyfin/jellyfin.org/blob/master/blog/2020/07-19-jellyfin-10-6-0/index.mdx) |
| WiFi cùng mạng, nghe nhạc | "dead on or off by a few ms". Qua mạng di động thì "start off out of sync and only get worse" | [jellyfin#7579 (GaryLyon)](https://github.com/jellyfin/jellyfin/issues/7579#issuecomment-1438951271) |
| 10.8.0, web player, direct play | "offset by more than a few seconds". Sau khi seek "as much as a minute off" | [jellyfin#7579](https://github.com/jellyfin/jellyfin/issues/7579) |
| Server Windows → Android | Stats báo time offset 1557 ms, diff ~10 ms, nhưng thực tế "a couple or more seconds off" kể cả khi đã bật bù | [jellyfin#7579 (Numerok)](https://github.com/jellyfin/jellyfin/issues/7579#issuecomment-1409546229) |
| Một người transcode (10.9) | Người transcode chậm "about 2 seconds" | [web#6210](https://github.com/jellyfin/jellyfin-web/issues/6210) |
| Transcode, bản rewrite SyncPlay của một contributor | Vẫn "between 2-5 seconds behind" | [web#6210 (Mumbolio85)](https://github.com/jellyfin/jellyfin-web/issues/6210#issuecomment-4803887610) |
| WebOS, Dolby Atmos | Lệch "up to 1sec" | [web#6210 (bluemoehre)](https://github.com/jellyfin/jellyfin-web/issues/6210#issuecomment-2465478679) |
| Transcode sau khi seek | Video chậm "about 5 seconds"; transcode mới bắt đầu sớm ~10 s | [jellyfin#13965](https://github.com/jellyfin/jellyfin/issues/13965) |
| 12.0-rc5, nhóm bạn | "massive improvement", thỉnh thoảng lệch, pause/resume là khớp lại | [web#6210 (robert-w-gries)](https://github.com/jellyfin/jellyfin-web/issues/6210#issuecomment-5233262153) |

Nguyên nhân chính của lệch nhiều giây khi transcode là `-noaccurate_seek` của ffmpeg: transcode bắt đầu ở keyframe trước vị trí yêu cầu, nên player báo một timestamp còn khung hình thực tế lại khác ([web#6210 (PeachesMLG)](https://github.com/jellyfin/jellyfin-web/issues/6210#issuecomment-3423586885), [jellyfin#13965](https://github.com/jellyfin/jellyfin/issues/13965)). Thêm bằng chứng: trong bản rewrite, "the timestamps WERE perfectly in time", nhưng hình vẫn lệch ([Mumbolio85](https://github.com/jellyfin/jellyfin-web/issues/6210#issuecomment-4803887610)). Nghĩa là **giao thức báo khớp nhưng frame trên màn hình không khớp**.

### 5.2 Hạn chế về thiết kế và bảo trì

- Maintainer viết năm 2023: "syncplay code is not owned by any developer right now and I don't think anybody is even sure how it works", "syncplay is not designed to be any closer than this", và đề xuất làm chính xác hơn trước đó "already rejected as too much of a maintenance burden" ([jellyfin#7579 (sevenrats)](https://github.com/jellyfin/jellyfin/issues/7579#issuecomment-1755919645)).
- Năm 2024, maintainer khác: "until someone is willing to essentially rewrite how syncplay works this is unlikely to be fixed" ([web#6210 (thornbill)](https://github.com/jellyfin/jellyfin-web/issues/6210#issuecomment-2439064765)).
- Time sync qua WebRTC P2P cho thiết bị cùng LAN ([jellyfin#4329](https://github.com/jellyfin/jellyfin/pull/4329)) không được merge. Mô tả PR có liệt kê lỗi "SpeedToSync of x0.09" và vòng lặp seek với HLS (`bufferSeekOverHole`).
- Lỗi kẹt và hỏng state lặp lại nhiều năm:
  - kẹt "waiting for all ready events" ([jellyfin#8119](https://github.com/jellyfin/jellyfin/issues/8119));
  - vòng lặp "seeking to wrong position" ([jellyfin#8785](https://github.com/jellyfin/jellyfin/issues/8785));
  - kẹt Waiting vô hạn khi người mới không Ready ([jellyfin#17864](https://github.com/jellyfin/jellyfin/issues/17864), sửa 9/2026);
  - pause bị hẹn 1804 s ([#17797](https://github.com/jellyfin/jellyfin/pull/17797));
  - lag/AV1 trên Firefox ([web#1601](https://github.com/jellyfin/jellyfin-web/issues/1601)).
- Không có telemetry Skew phía server (§1.3), nên khó chẩn đoán. Người dùng chỉ thấy số liệu trong stats của client mình.

---

## 6. Beko nên bê gì, làm khác gì

Tóm lại về mặt khái niệm: SyncPlay = **Wait for All kích hoạt bởi buffering**, cộng timeout 30 s rồi "chạy không chờ người đó", cộng lối tự rút của từng người (`IgnoreWait`). Phần sửa Drift mặc định tắt nên về thực chất gần **Free**. SyncPlay không có gì tương ứng với **Degrade then Skip**: không hạ chất lượng, và SkipToSync chỉ là nửa "Skip".

### 6.1 Nên bê

1. **Server giữ state, client ngoại suy theo mốc.** Room giữ `(state, positionAtAnchor, anchorServerTime)` và client tính `expected = P + (serverNow − T)`. Rất hợp với Client Playback. Bê nguyên state machine Idle/Waiting/Paused/Playing ([GroupStates/](https://github.com/jellyfin/jellyfin/tree/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates)) làm khung cho **Wait for All**. Beko thêm `playbackRate` vào mốc nếu cho phép Wait for All "chạy chậm lại" thay vì chỉ pause (CONTEXT: "slows or pauses").
2. **Unpause hẹn giờ ở tương lai với margin lấy từ độ trễ đo được**: `max(k × maxLatency, floor)`. Ở Beko, `k` và `floor` là hằng số đặt tên (AGENTS.md: "Sync thresholds ... named constants in one place"). Giá trị phải lấy từ đo đạc ([drift-and-resync](drift-and-resync.md)), không copy 2× / 500 ms.
3. **Pause = "dừng tại vị trí P"**, không phải "dừng lúc T". Mọi Viewer chắc chắn dừng **cùng frame** dù lệnh tới lúc nào ([PlaybackCore.js#L328-L352](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/PlaybackCore.js#L328-L352)). Đây là tính chất chống spoil quan trọng nhất cho Pause/Seek.
4. **Cho Lagging Viewer đuổi kịp mà không phải seek**: những người khác được hẹn chạy lại tại `now + delay` để gặp người tụt đúng tại vị trí group ([WaitingGroupState.cs#L500-L514](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/MediaBrowser.Controller/SyncPlay/GroupStates/WaitingGroupState.cs#L500-L514)). Lagging Viewer không bị nhảy và không bỏ sót đoạn nào. Đúng tinh thần Wait for All.
5. **Wait for All phải có timeout và lối thoát ngay từ đầu.** SyncPlay mất 6 năm mới có (§2.3). Cần cả 3 thứ:
   - deadline cho cả đợt chờ, không cho người báo buffering liên tục đẩy lùi;
   - lối tự rút cho từng Viewer (`IgnoreWait`);
   - hành vi rõ khi hết hạn.
6. **Kẹp và kiểm tra mọi giá trị client gửi lên** (ping, `When`, position): `MaxPing`, `TimeSyncOffset`, `MaxPlaybackOffset`, `MaxCatchUpOffset`. Hai lỗi 1804 s ([#17797](https://github.com/jellyfin/jellyfin/pull/17797)) và ping không giới hạn (commit `7ce911a`) là bài học trực tiếp.
7. **Sửa lệch hai tầng**: nhích `playbackRate` khi lệch nhỏ, seek khi lệch lớn. Có dead zone, có thời gian nghỉ sau mỗi lần sửa, có giới hạn nhịp kiểm tra. Ngưỡng là setting chỉnh được (§3.2). Beko dùng cùng cấu trúc, nhưng ngưỡng lấy từ ngân sách Skew ([skew-budget](skew-budget.md)) và đo đạc ([drift-and-resync](drift-and-resync.md)).
8. **Time sync 4 timestamp, lọc theo RTT nhỏ nhất trên cửa sổ trượt** (§1.5). Đơn giản và đủ làm baseline.
9. **Xin quyền autoplay bằng một lần phát im lặng lúc user click Join** (§4). Chrome/Edge chặn autoplay có tiếng.
10. **Command mang `EmittedAt` và `PlaylistItemId`**, client bỏ lệnh cũ hoặc sai item ([Manager.js#L269-L292](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/core/Manager.js#L269-L292)). Chống áp lệnh cũ sau reconnect và chống spoil khi chuyển item.

### 6.2 Nên làm khác

1. **Lagging Viewer xác định theo Skew, không theo event `waiting`.** SyncPlay chỉ vào Waiting khi player báo buffering, và chỉ sau 3 s ([HtmlVideoPlayer.js#L19](https://github.com/jellyfin/jellyfin-web/blob/30886459be7ce90f9fb330244d2f63d918c0b381/src/plugins/syncPlay/ui/players/HtmlVideoPlayer.js#L19)). Một Viewer drift hoặc decode chậm mà không buffering thì không bao giờ kích hoạt Wait for All, và với correction tắt thì không ai sửa. Theo CONTEXT, Lagging Viewer là "Skew exceeds what the Room's Sync Policy tolerates". Vậy:
   - client phải **báo Skew/position định kỳ lên server**;
   - server mới là bên quyết định ai lag.
   
   Việc báo cáo này cũng phục vụ trực tiếp policy **Free** ("only reports Skew") và dashboard Observability.
2. **Sửa Drift bật mặc định**, vì đây là lý do Beko tồn tại. SyncPlay tắt nó do lỗi trên Safari, Android và mobile ([web#4972](https://github.com/jellyfin/jellyfin-web/issues/4972)). Beko chỉ hỗ trợ Chrome/Edge desktop nên phạm vi rủi ro hẹp hơn nhiều. Biên độ `playbackRate` nên hẹp hơn 0.2×–4× của SyncPlay để tránh méo tiếng (TODO trong code thừa nhận "sounds bad"). Con số cụ thể để [drift-and-resync](drift-and-resync.md) quyết định.
3. **Time sync tốt hơn**:
   - đo qua kênh realtime sẵn có (SignalR/WebSocket) thay vì HTTP request riêng;
   - dùng clock đơn điệu (`performance.timeOrigin + performance.now()`) thay vì `new Date()`;
   - đo lại thường xuyên hơn 60 s, hoặc ước lượng cả clock rate;
   - đưa sai số ước lượng (RTT/2 của mẫu tốt nhất) vào metric.
   
   AGENTS.md cũng đòi `now()` được tiêm vào để test được.
4. **Late join không bắt cả Room dừng** (SyncPlay pause tất cả, §2.4). Đề xuất cho [sync-policy](../product/sync-policy.md): người mới preload ở chế độ ẩn, rồi nhập vào ở một điểm hẹn giờ (unpause tại `T` từ vị trí ngoại suy), không đụng tới người khác. Chỉ ở Wait for All mới cân nhắc pause cả phòng, và khi đó phải có timeout. Đồng thời tránh lỗi ngoại suy sai khi Room đang pause ([web#8579](https://github.com/jellyfin/jellyfin-web/issues/8579)).
5. **Playback Control có Host.** SyncPlay để ai cũng điều khiển được, kể cả **ép chạy khi có người đang chờ** (`Unpause` trong Waiting, §2.3). Với Beko:
   - "ép chạy/bỏ chờ" nên thuộc quyền Host khi Playback Control = Host Only;
   - "tự rút" thì Viewer nào cũng làm được cho chính mình.
   
   Bản PR access control bị bỏ của Jellyfin ([#4717](https://github.com/jellyfin/jellyfin/pull/4717)) là tham khảo cho mục "Phân quyền chi tiết" trong map.
6. **Hết timeout phải báo cho cả phòng biết ai bị bỏ lại và vì sao.** SyncPlay chỉ gửi command thường ([Group.cs#L775-L794](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/Group.cs#L775-L794)). Hành vi sau timeout nên là một **lựa chọn của Sync Policy**, ví dụ chuyển Lagging Viewer đó sang Degrade then Skip, thay vì hard-code "chạy tiếp". Câu hỏi này dành cho [sync-policy](../product/sync-policy.md).
7. **Khớp frame thật, không chỉ khớp timestamp.** Bài học lớn nhất từ §5.1 là transcode với seek không chính xác làm frame lệch 2–5 s trong khi timestamp vẫn khớp. Hướng Direct Play / Remux / Transcode của Beko phải bảo đảm timestamp player báo đúng với PTS của file gốc (seek chính xác, giữ timestamp gốc). Acceptance criteria nên đo bằng **frame có timecode/QR in sẵn** (`tools/` đã định làm việc này), không tin `currentTime`. Đây là ứng viên Spike.
8. **Tab bị ẩn**: Chromium hoãn phát media ở tab nền, khiến SyncPlay loại người đó sau 30 s ([web#8581](https://github.com/jellyfin/jellyfin-web/issues/8581)). Beko chỉ chạy trên Chrome/Edge nên phải xử lý `visibilitychange` một cách tường minh ([drift-and-resync](drift-and-resync.md)/[sync-policy](../product/sync-policy.md)).
9. **Pause có thể lộ thêm vài frame.** Pause của SyncPlay thi hành "ngay khi nhận" rồi kéo lùi. Người ở xa có thể đã thấy thêm khoảng độ trễ một chiều nội dung trước khi bị kéo lùi. Nếu ngân sách Skew ([skew-budget](skew-budget.md)) chặt hơn độ trễ đó, Beko cần cân nhắc. Ví dụ: Viewer bấm pause → client pause local ngay, server chốt `P` = vị trí người bấm, những người khác seek về `P`. Đó chính là cách SyncPlay làm, nhưng phần "lộ" phải được đo và đưa vào ngân sách.

### 6.3 Câu hỏi mở cho các bước sau

- [drift-and-resync](drift-and-resync.md): ngưỡng dead zone, biên độ `playbackRate`, ngưỡng seek, chu kỳ time sync. SyncPlay chỉ cho thấy *cấu trúc*, các con số mặc định của nó (60 / 3000 / 1000 / 400 ms) không có nguồn đo nào trong code hay PR.
- [sync-policy](../product/sync-policy.md): hành vi sau timeout của Wait for All; late join có pause cả phòng hay không; quyền ép chạy.
- [research-issues](../process/research-issues.md): Spike đo Skew bằng frame có timecode với Direct Play / Remux / Transcode, để không lặp lại lỗi "timestamp khớp, hình lệch" của SyncPlay.
