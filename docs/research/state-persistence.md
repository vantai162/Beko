# State và persistence

Issue: [#30](https://github.com/vantai162/Beko/issues/30). Quyết định: [ADR 0002](../adr/0002-sqlite-for-coordinator-state.md).
Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Dựa trên ranh giới đã chốt ở [ADR 0001](../adr/0001-coordinator-owns-room-state.md):
coordinator giữ mọi state, media server không giữ gì.

## Pinned sources

| Repo | Commit | License | Dùng để xem |
|---|---|---|---|
| `Syncplay/syncplay` | [`49e2a1b`](https://github.com/Syncplay/syncplay/tree/49e2a1bf36e5be1fc397c5bea14bed350609a9ed) | Apache-2.0 | Lưu phòng xem chung vào SQLite |
| `jellyfin/jellyfin` | [`645b813`](https://github.com/jellyfin/jellyfin/tree/645b8138e9a5619627a0a14fbdd4e9187b23d749) | GPL-2.0 | SyncPlay trong RAM; library trong SQLite |
| `owncast/owncast` | [`c0c4689`](https://github.com/owncast/owncast/tree/c0c4689007dfe879712a1f39a335cc84cc0f388a) | MIT | App self-host một container dùng SQLite |
| `dani-garcia/vaultwarden` | [`37b3da1`](https://github.com/dani-garcia/vaultwarden/tree/37b3da1b2c76fc2ff3dbe6b56cc776b51e408f77) | AGPL-3.0 | SQLite mặc định, DB lớn là tuỳ chọn |
| `m1k1o/neko` | [`a678890`](https://github.com/m1k1o/neko/tree/a6788900099ace2695fdf8371198ee2b590f29b1) | Apache-2.0 | Không có DB |

Chỉ đọc để tham khảo, không chép code.

## Câu hỏi

Beko phải lưu gì, mỗi thứ sống bao lâu và có phải sống qua restart không, và cách lưu nào là đủ: không DB, file,
SQLite, Postgres hay Redis? Mở khoá [#43](https://github.com/vantai162/Beko/issues/43) (vòng đời Room),
[#55](https://github.com/vantai162/Beko/issues/55) (Media Analysis), [#77](https://github.com/vantai162/Beko/issues/77)
(`docker compose`).

## Tóm tắt kết luận

- **Một file SQLite `beko.db` trong một volume**, chỉ coordinator mở. Không thêm container. Giống Syncplay (lưu phòng
  xem chung), Jellyfin (library), Owncast và Vaultwarden.
- **Năm bảng**: `rooms`, `viewers`, `media_files`, `variants`, `telemetry`. Mỗi story tạo bảng của mình bằng migration.
- **Chỉ lưu thứ phải sống qua restart.** Ai đang ở phòng nào, offset đồng hồ, trạng thái Viewer, đợt chờ, Break
  Request là state của kết nối: sau restart mọi kết nối đã đứt, Viewer vào lại bằng token qua Joining.
- **Vị trí khi server sập là chỗ khó.** Chỉ ghi lúc có lệnh (như Syncplay) thì sập giữa lúc phát sẽ khôi phục về lần
  pause hoặc seek gần nhất. Beko ghi thêm `last_alive_ms` theo chu kỳ và ghi lần cuối khi nhận SIGTERM. Đo được:
  `docker stop` lệch 0 ms; sập lệch tối đa một chu kỳ.
- **Không phải "không DB"**: chỉ RAM thì restart mất Room, phá [user-journey](../product/user-journey.md) mục 17.

## Dữ liệu và vòng đời

| Dữ liệu | Vòng đời | Sống qua restart? | Lưu ở đâu |
|---|---|---|---|
| Room: Source, mốc playhead, Host, Room Settings, mã mời | Tạo khi admin tạo Room; hết hạn sau `RoomExpiry` không ai vào ([user-journey](../product/user-journey.md) mục 16) | **Có** (mục 17) | `rooms` |
| Danh tính Viewer: hash của token, tên hiển thị | Theo token trong trình duyệt; dọn khi lâu không quay lại và không là Host của Room nào | **Có**, để nhận ra Host sau restart | `viewers` |
| Library: danh sách Media File | Theo thư mục media mount vào | Không bắt buộc (quét lại được); lưu cùng Media Analysis | `media_files` |
| Kết quả Media Analysis | Theo file; phân tích lại khi size hoặc mtime đổi ([quality](../product/quality.md) mục 12, [#55](https://github.com/vantai162/Beko/issues/55)) | **Có**: dựng lại được nhưng phải giải mã cả file | `media_files.analysis_json` |
| Variant tạo trước | Theo file gốc; xoá khi file gốc mất hoặc admin xoá | **Có**: file encode nằm trên đĩa, chỉ cần lưu để tìm lại | `variants` (metadata), volume cache (file) |
| Timeline Skew và sự kiện (đổi Variant, đổi trạng thái, lệnh) | Lâu dài; dữ liệu cho báo cáo ([quality](../product/quality.md) mục 32) | **Có** | `telemetry` |
| Cấu hình instance: admin password, Quality Ceiling instance, `RoomExpiry` | Theo env | Không lưu: đọc env mỗi lần khởi động | env |
| Viewer Settings | Theo trình duyệt ([quality](../product/quality.md) mục 28) | Không ở server | `localStorage` |
| Kết nối SignalR, ai đang ở phòng nào, offset đồng hồ, trạng thái Viewer (In sync, Lagging...), đợt chờ của Wait for All, Break Request, thời gian ở trong Room | Theo kết nối | **Không**: sau restart mọi kết nối đã đứt | RAM |
| Luồng và `PeerConnection` của media server | Theo lệnh của coordinator | Không: coordinator gửi lại `PUT` ([service-boundary](service-boundary.md)) | RAM của media server |

**Giả định**: "Viewer ở trong Room lâu nhất" (nhận quyền Host khi Host thoát,
[sync-policy](../product/sync-policy.md) mục 17) đếm lại từ lúc vào lại sau restart, vì thời gian ở trong Room là state
của kết nối. Theo nguyên tắc "không ai bị bất ngờ": restart thì cả phòng cùng vào lại, không ai mất lợi thế riêng.

## Schema

Kiểu dữ liệu của SQLite; thời gian là UTC epoch ms (`AGENTS.md`). Tên cột `snake_case` trong DB; C# map sang
`PascalCase`, JSON qua mạng vẫn `camelCase`.

### `rooms` ([#43](https://github.com/vantai162/Beko/issues/43))

| Cột | Kiểu | Ghi chú |
|---|---|---|
| `id` | TEXT PK | |
| `invite_code` | TEXT UNIQUE | Mã trong link mời. Host đổi link thì sinh mã mới, link cũ chết ([user-journey](../product/user-journey.md) mục 14) |
| `host_viewer_id` | INTEGER → `viewers.id` | |
| `source_kind`, `source_ref` | TEXT | `mediaFile` + id trong `media_files`, hoặc `externalUrl` + URL. Source live (Virtual Browser, Host Screen) không khôi phục được sau restart: lưu loại, Host chọn lại |
| `anchor_position_ms`, `anchor_at_server_ms`, `playing` | INTEGER | Mốc playhead ([service-boundary](service-boundary.md)) |
| `last_alive_ms` | INTEGER | Ghi mỗi `PlayheadCheckpointInterval` khi Room đang phát |
| `settings_json` | TEXT | Room Settings. JSON để story của [#32](https://github.com/vantai162/Beko/issues/32) thêm setting mà không cần migration; SQLite có sẵn hàm JSON từ 3.38.0 ([json1](https://www.sqlite.org/json1.html#compiling_in_json_support)) |
| `created_at_ms`, `last_occupied_ms` | INTEGER | `last_occupied_ms` cập nhật khi Room có người và lúc người cuối rời; hết hạn tính từ đây |
| `expired_at_ms` | INTEGER NULL | Room hết hạn: xoá mọi cột nội dung, giữ dòng với `id`, `invite_code`, `expired_at_ms` để link báo đúng "Room đã hết hạn" thay vì "không tồn tại" |

### `viewers` ([#43](https://github.com/vantai162/Beko/issues/43))

| Cột | Kiểu | Ghi chú |
|---|---|---|
| `id` | INTEGER PK | Dùng trong `rooms` và `telemetry` |
| `token_hash` | TEXT UNIQUE | SHA-256 của token. Token sinh ngẫu nhiên đủ dài nên không cần hash chậm kiểu mật khẩu; lộ file DB thì không mạo danh được ai |
| `display_name` | TEXT | Tên gần nhất |
| `last_seen_ms` | INTEGER | |

Không có cột "đang ở phòng nào": đó là state của kết nối (bảng trên). Một Viewer có thể mở nhiều tab ở nhiều phòng.

### `media_files` ([#55](https://github.com/vantai162/Beko/issues/55))

| Cột | Kiểu | Ghi chú |
|---|---|---|
| `id` | INTEGER PK | |
| `path` | TEXT UNIQUE | Đường dẫn tương đối trong thư mục media |
| `size_bytes`, `mtime_ms` | INTEGER | Khác với lần phân tích thì phân tích lại |
| `analyzed_at_ms` | INTEGER NULL | NULL: chưa phân tích |
| `analysis_json` | TEXT NULL | Container, track, fps thật, VFR/telecine, cảnh báo chi phí. Hình dạng do #55 quyết |

### `variants` (story tạo Variant)

| Cột | Kiểu | Ghi chú |
|---|---|---|
| `id` | INTEGER PK | |
| `media_file_id` | INTEGER → `media_files.id` | Xoá theo file gốc |
| `label`, `params_json` | TEXT | Ví dụ `1080p SDR · 23.976 fps` và tham số encode |
| `path` | TEXT | File trong volume cache |
| `status` | TEXT | `creating`, `ready`, `failed` |
| `size_bytes`, `created_at_ms` | INTEGER | |

Chỉ Variant tạo trước. Variant mã hoá lại khi đang phát chỉ sống trong lúc phát.

### `telemetry` ([#20](https://github.com/vantai162/Beko/issues/20))

| Cột | Kiểu | Ghi chú |
|---|---|---|
| `id` | INTEGER PK | |
| `room_id`, `viewer_id` | TEXT, TEXT | Không khoá ngoại: Room hết hạn hay Viewer bị dọn thì số đo vẫn giữ cho báo cáo. `viewer_id` là id Viewer của phiên (`v-…`) tới khi có bảng `viewers` (#20 đổi từ INTEGER) |
| `at_server_ms` | INTEGER | |
| `kind` | TEXT | `frameTiming`, `skewWindow`, `command`, `clock`, `viewerJoined`, `viewerLeft`, `stateChanged`, `variantChanged`, `syncPolicy` |
| `payload_json` | TEXT | `frameTiming`: một lô `samples: [[mediaTimeMs, presentedAtMs], …]` (10 Hz, lô mỗi giây); `skewWindow`: Skew từng cặp và cặp xấu nhất của cửa sổ 500 ms; còn lại: nội dung sự kiện (#20) |

Index theo `(room_id, at_server_ms)` để xuất timeline từng Room. Ghi theo lô mỗi giây từ RAM (`TelemetryWriter`), không
ghi trên đường xử lý lệnh. Xuất: `GET /api/rooms/{roomId}/telemetry` (NDJSON, cần admin), phân tích bằng
`scripts/skew-report.sh`.

## Ghi mốc playhead

Mốc `{positionMs, atServerMs, playing}` chỉ đổi khi có lệnh. Nếu chỉ ghi lúc có lệnh, server sập giữa lúc phát thì
không biết phim đã chạy tới đâu. Syncplay gặp đúng chỗ này: ghi DB trong `setPaused` và `setPosition`
([server.py#L610-L620](https://github.com/Syncplay/syncplay/blob/49e2a1bf36e5be1fc397c5bea14bed350609a9ed/syncplay/server.py#L610-L620)),
còn `getPosition` cập nhật vị trí trong RAM mà không ghi
([server.py#L597-L608](https://github.com/Syncplay/syncplay/blob/49e2a1bf36e5be1fc397c5bea14bed350609a9ed/syncplay/server.py#L597-L608)).

Beko ghi ba lúc:

| Lúc | Ghi gì | Mất tối đa |
|---|---|---|
| Có lệnh: play, pause, seek, đổi Source, đổi Host, đổi Room Settings | Cả dòng `rooms` | 0 |
| Mỗi `PlayheadCheckpointInterval` khi Room đang phát | `last_alive_ms` | Một chu kỳ, khi process bị kill hoặc máy mất điện |
| Nhận SIGTERM (`docker stop`, `docker compose down`) | `last_alive_ms` của mọi Room đang phát | 0 |

`docker stop` gửi SIGTERM rồi chờ 10 s mới SIGKILL ([docker stop](https://docs.docker.com/reference/cli/docker/container/stop/#timeout)).
Host của ASP.NET Core nghe SIGTERM và gọi `ApplicationStopping`
([generic host](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/generic-host#ihostlifetime)); ghi
mốc ở đó mất dưới 2 ms (p99 1,82 ms, số đo bên dưới), xa dưới 10 s.

Khôi phục khi khởi động, cho từng Room chưa hết hạn:

1. Vị trí = `anchor_position_ms + (last_alive_ms − anchor_at_server_ms)` nếu `playing`, ngược lại `anchor_position_ms`.
2. Ghi mốc mới `{vị trí, now(), playing: false}`: Room về pause ([user-journey](../product/user-journey.md) mục 17).
3. Room quá `RoomExpiry` tính từ `last_occupied_ms` thì đánh dấu hết hạn.
4. Đối chiếu media server bằng `GET /v1/streams` ([service-boundary](service-boundary.md)).

## Phương án

### A. Không DB, chỉ RAM

Pros: không thêm gì. Jellyfin giữ nhóm SyncPlay đúng kiểu này
([SyncPlayManager.cs#L54-L67](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/Emby.Server.Implementations/SyncPlay/SyncPlayManager.cs#L54-L67)).
Cons: restart là mất mọi Room. **Bác bỏ**: phá [user-journey](../product/user-journey.md) mục 17, là quyết định nghiệp
vụ đã chốt. Neko không có DB ([member.go#L51-L79](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/config/member.go#L51-L79):
thành viên lấy từ cấu hình hoặc file) vì Neko không hứa giữ phòng qua restart.

### B. File JSON

Mỗi Room một file, ghi file tạm rồi rename. Pros: không thư viện, đọc bằng mắt được. Cons: tự viết ghi an toàn, khoá
khi nhiều luồng ghi, tra Media Analysis theo đường dẫn, dọn dữ liệu, đổi schema; telemetry ghi liên tục thành nhiều
file. Đủ cho riêng Room, nhưng thêm bốn loại dữ liệu kia thì thành tự viết một DB nhỏ.

### C. SQLite (chọn)

Một file, thư viện chạy trong process coordinator. Pros: transaction, SQL, migration qua EF Core với provider chính
thức `Microsoft.EntityFrameworkCore.Sqlite` ([EF Core SQLite](https://learn.microsoft.com/en-us/ef/core/providers/sqlite/));
backup một file, kể cả khi đang chạy bằng `VACUUM INTO` ([VACUUM](https://www.sqlite.org/lang_vacuum.html)). SQLite
tự nhận là hợp cho website lưu lượng thấp đến vừa
([whentouse](https://www.sqlite.org/whentouse.html#situations_where_sqlite_works_well)).
Cons: một process ghi; không dùng tốt trên ổ mạng
([whentouse](https://www.sqlite.org/whentouse.html#situations_where_a_client_server_rdbms_may_work_better)); xoá dữ
liệu không làm file nhỏ lại nếu không `VACUUM` ([auto_vacuum](https://www.sqlite.org/pragma.html#pragma_auto_vacuum)).

Tiền lệ:

- **Syncplay** (watch party, gần Beko nhất): lưu phòng là tuỳ chọn `--rooms-db-file`
  ([server.py#L910](https://github.com/Syncplay/syncplay/blob/49e2a1bf36e5be1fc397c5bea14bed350609a9ed/syncplay/server.py#L910)),
  một bảng `persistent_rooms(name, playlist, playlistIndex, position, lastSavedUpdate)`
  ([server.py#L394-L399](https://github.com/Syncplay/syncplay/blob/49e2a1bf36e5be1fc397c5bea14bed350609a9ed/syncplay/server.py#L394-L399));
  phòng hết playlist thì xoá dòng
  ([server.py#L577-L584](https://github.com/Syncplay/syncplay/blob/49e2a1bf36e5be1fc397c5bea14bed350609a9ed/syncplay/server.py#L577-L584)).
- **Jellyfin** (C#): library và metadata trong một file `jellyfin.db` qua EF Core
  ([SqliteDatabaseProvider.cs#L64-L84](https://github.com/jellyfin/jellyfin/blob/645b8138e9a5619627a0a14fbdd4e9187b23d749/src/Jellyfin.Database/Jellyfin.Database.Providers.Sqlite/SqliteDatabaseProvider.cs#L64-L84)).
- **Owncast**: `data/owncast.db` ([defaults.go#L79](https://github.com/owncast/owncast/blob/c0c4689007dfe879712a1f39a335cc84cc0f388a/config/defaults.go#L79)).
- **Vaultwarden**: mặc định `sqlite://data/db.sqlite3`, MySQL/MariaDB/Postgres qua `DATABASE_URL`
  ([.env.template#L53-L69](https://github.com/dani-garcia/vaultwarden/blob/37b3da1b2c76fc2ff3dbe6b56cc776b51e408f77/.env.template#L53-L69)).

### D. Postgres

Pros: nhiều process ghi, truy vấn mạnh, nhiều máy. Cons: thêm container, mật khẩu DB (thêm secret), backup bằng công
cụ riêng; nâng phiên bản lớn phải dump/restore, `pg_upgrade` hoặc replication vì định dạng lưu trữ có thể đổi
([upgrading](https://www.postgresql.org/docs/current/upgrading.html#UPGRADING)). Không thứ nào Beko cần cho 4–5 người
trên một máy.

### E. Redis

Pros: nhanh, có pub/sub cho nhiều server. Cons: thêm container; mặc định chỉ lưu snapshot định kỳ, AOF phải bật và
`everysec` vẫn có thể mất 1 s ghi
([persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/#how-durable-is-the-append-only-file));
dữ liệu dạng bảng (Media Analysis, telemetry) phải tự dựng. SignalR một server không cần backplane.

### So sánh

| | A. RAM | B. JSON | C. SQLite | D. Postgres | E. Redis |
|---|---|---|---|---|---|
| Room sống qua restart | ❌ | ✅ | ✅ | ✅ | ✅ (bật AOF) |
| Container thêm | 0 | 0 | 0 | 1 | 1 |
| Ghi an toàn khi sập | | Tự viết | Transaction | Transaction | Tuỳ fsync |
| Tra cứu, migration | | Tự viết | SQL, EF Core | SQL, EF Core | Tự dựng |
| Người tự host phải làm | | Backup một thư mục | Backup một file | Mật khẩu, nâng phiên bản, `pg_dump` | Cấu hình lưu đĩa |

---

## Số đo

Script [`scripts/state-persistence.sh`](scripts/state-persistence.sh) dùng SQLite của Python, không cần coordinator:

```bash
docs/research/scripts/state-persistence.sh /var/tmp 10 5000 360000 10
```

Môi trường một lần chạy: Linux 7.0, ext4 trên NVMe, Python 3.14.4, SQLite 3.46.1. Workdir phải nằm trên đĩa thật:
lần chạy thử trên `/tmp` (tmpfs, trong RAM) cho commit 0,1 ms vì fsync không chạm đĩa; script cảnh báo khi gặp tmpfs.

**1. Sai số vị trí khi khôi phục**, `PlayheadCheckpointInterval` 5 s, 10 lần mỗi kiểu. Một process giả làm Room đang
phát, ghi `last_alive_ms` mỗi chu kỳ, bị kill ở thời điểm ngẫu nhiên trong khoảng 5–10 s; so vị trí thật lúc kill với
vị trí tính lại từ DB.

| Kiểu dừng | Tương ứng | Lệch nhỏ nhất | Trung vị | Lớn nhất |
|---|---|---|---|---|
| SIGKILL | Process sập, `docker kill`, mất điện | 1088 ms | 2206 ms | 3577 ms |
| SIGTERM (ghi mốc khi nhận) | `docker stop`, `docker compose down` | −1 ms | 0 ms | 0 ms |

SIGKILL: lệch luôn dưới một chu kỳ, đúng như thiết kế (trần lý thuyết là 5 s; 10 lần ngẫu nhiên chưa chạm tới).
SIGTERM: −1 ms là do process cha lấy giờ trước khi gửi tín hiệu, process con ghi mốc ngay sau đó; trong sai số làm tròn
mili giây.

**2. Chi phí ghi**, 360.000 dòng `telemetry` theo lô 10 dòng mỗi transaction, và 1000 lần UPDATE mốc Room.

| Journal | Dòng/s | Lô p50 | Lô p99 | Mốc Room p50 | Mốc Room p99 | Byte/dòng |
|---|---|---|---|---|---|---|
| DELETE, `synchronous=FULL` (mặc định) | 10 656 | 0,84 ms | 1,97 ms | 0,77 ms | 1,82 ms | 96 |
| WAL, `synchronous=NORMAL` | 222 662 | 0,02 ms | 0,05 ms | 0,01 ms | 0,02 ms | 96 |

*Suy ra* với giả định 5 Viewer × 10 mẫu/s (tần suất thật do #20 chốt): cần 50 dòng/s, journal mặc định ghi được khoảng
200 lần hơn thế. Một buổi 2 giờ là 360.000 dòng × 96 byte ≈ 35 MB. Ghi mốc Room khi nhận SIGTERM mất dưới 2 ms, rất xa
10 s `docker stop` chờ. WAL nhanh hơn khoảng 20 lần nhưng không cần.

**Giới hạn của phép đo**: một máy, một loại đĩa; SQLite của Python, không phải bản đi kèm `Microsoft.Data.Sqlite`;
payload `frameTiming` là giả lập. Chưa đo trên Docker Desktop (Windows/macOS), nơi volume đi qua lớp ảo hoá; #77 đo lại
khi có compose.

## Tuỳ chọn đưa vào app

| Tuỳ chọn | Mặc định | Ai đặt | Trade-off |
|---|---|---|---|
| Đường dẫn `beko.db` | `/data/beko.db` trong volume | Instance (env) | Phải là đĩa của máy, không phải ổ mạng |
| `RoomExpiry` | 24 h | Instance (env) | Lựa chọn UX ([user-journey](../product/user-journey.md), gợi ý cho team) |
| `PlayheadCheckpointInterval` | 5 s | Instance (env) | Ngắn: sập thì lùi ít hơn, ghi nhiều hơn (vẫn rất rẻ, xem số đo) |
| `TelemetryRetentionDays` | không giới hạn | Instance (env) | Giữ mãi cho báo cáo; đặt số ngày thì xoá dữ liệu cũ, file chỉ nhỏ lại sau `VACUUM` |
| Journal mode | DELETE, `synchronous=FULL` | Code | WAL nhanh hơn nhưng commit có thể mất khi mất điện với `synchronous=NORMAL` ([wal](https://www.sqlite.org/wal.html#performance_considerations)); trang WAL ghi bug WAL-reset ở bản 3.7.0 tới 3.51.2 ([wal](https://www.sqlite.org/wal.html)). Chỉ bật khi số đo cho thấy cần |

Không có tuỳ chọn cho người dùng cuối ở issue này.

## Đề xuất

**SQLite, một file `beko.db`, năm bảng ở trên, ghi mốc playhead ba lúc.** Lý do:

1. Đạt yêu cầu Room sống qua restart mà không thêm container nào; người tự host chỉ cần một volume.
2. Đủ cho cả năm loại dữ liệu, gồm tra Media Analysis theo file và ghi telemetry liên tục, không tự viết DB.
3. Cùng lựa chọn của Syncplay, Jellyfin, Owncast và Vaultwarden cho đúng quy mô này.
4. Số đo cho thấy ghi rẻ tới mức không cần WAL hay ghi bất đồng bộ.

**Named constant đề xuất:**

| Tên | Giá trị | Nguồn |
|---|---|---|
| `PlayheadCheckpointInterval` | 5 s | *Lựa chọn*: sai số khôi phục khi sập ≤ một chu kỳ (số đo); 5 s lùi lại không làm lỡ cảnh, ghi mỗi 5 s gần như không tốn gì |
| `RoomExpiry` | 24 h | Lựa chọn UX, [user-journey](../product/user-journey.md) |
| `RoomExpirySweepInterval` | 1 min | *Lựa chọn*: Room hết hạn trễ tối đa một phút |

Không cập nhật `docs/scenarios.md`: đây không phải cơ chế cho một cặp (Delivery Mode, Source).

## Câu hỏi còn mở

1. **Admin "nhớ trong trình duyệt"** ([user-journey](../product/user-journey.md) mục 7): cần một token ký bằng key. Key
   không lưu thì mỗi lần restart admin gõ lại mật khẩu. Mặc định: key sinh mỗi lần khởi động, chấp nhận gõ lại; story
   tạo Room có thể lưu key vào volume nếu thấy phiền.
2. **Ai chạy Media Analysis và tạo Variant**: media server (có ffmpeg/GStreamer) hay coordinator? Theo
   [ADR 0001](../adr/0001-coordinator-owns-room-state.md) ai chạy thì cũng trả kết quả cho coordinator lưu. Mặc định:
   media server chạy, coordinator lưu; chốt ở #55.
3. **Bản SQLite đi kèm `Microsoft.Data.Sqlite`**: kiểm khi thêm EF Core ở [#43](https://github.com/vantai162/Beko/issues/43).
   Chỉ quan trọng nếu sau này bật WAL (bug WAL-reset ở trên).
4. **Library khi file bị đổi tên**: `path` đổi thì coi như file mới và phân tích lại. Nhận diện theo nội dung (hash)
   tốn đọc cả file; để [#58](https://github.com/vantai162/Beko/issues/58) quyết.

## Story tiếp theo

- [#43](https://github.com/vantai162/Beko/issues/43) Vòng đời Room: thêm EF Core + SQLite vào coordinator cùng
  migration đầu tiên (khung ở #31 chưa có bảng nào nên chưa thêm); bảng `rooms`, `viewers`; ghi mốc ba lúc; khôi
  phục khi khởi động; tombstone cho Room hết hạn. Test e2e có restart container (`docker stop` và `docker kill`).
- [#55](https://github.com/vantai162/Beko/issues/55) Media Analysis: bảng `media_files`.
- [#20](https://github.com/vantai162/Beko/issues/20) Skew telemetry: bảng `telemetry`, nội dung `payload_json`, script
  xuất CSV.
- [#77](https://github.com/vantai162/Beko/issues/77) `docker compose`: volume cho `/data` (chứa `beko.db`) và volume
  cache cho Variant; ghi trong hướng dẫn rằng volume không được nằm trên ổ mạng.
- [#31](https://github.com/vantai162/Beko/issues/31) Khung: volume `/data` cho coordinator trong `compose.yaml`.
