# #79 — Tài liệu định hướng multi-tenant SaaS

> **Chỉ định hướng, không code, không tạo story.** Beko hiện tại chỉ self-host cho nhóm 4–5 người
> ([overview.md](../product/overview.md)); tài liệu này trả lời "nếu sau này thành dịch vụ nhiều khách hàng thì kiến trúc phải đổi gì",
> không làm thay đổi sản phẩm hứa hẹn hiện tại.

## Câu hỏi

Nếu Beko từ self-host một instance cho một nhóm trở thành dịch vụ nhiều tenant (nhiều tổ chức/host độc lập dùng chung hạ tầng),
những điểm nào của kiến trúc hiện tại phải đổi: tài khoản, cô lập Room, scale media server, chi phí băng thông?

## Tóm tắt kết luận

Bốn điểm phải đổi, xếp theo mức độ đảo ngược quyết định hiện tại:

1. **Tài khoản & danh tính**: thay admin password duy nhất bằng Identity Provider + RBAC theo tenant; token Viewer phải gắn tenant
   và được xác thực ở mọi entry point (hiện `BEKO_ADMIN_PASSWORD` là bí mật dùng chung cả instance,
   [`compose.yaml`](../../compose.yaml), [ADR 0001](../adr/0001-coordinator-owns-room-state.md)).
2. **Cô lập Room & dữ liệu**: thêm `tenant_id` vào mọi bảng của `beko.db` và mọi khoá Room/Source; tách Volume Media File theo
   tenant. Hiện [ADR 0002](../adr/0002-sqlite-for-coordinator-state.md) chọn **một file SQLite** cho một instance — đó là
   ranh giới tự nhiên của một tenant, không thể dùng chung cho nhiều tenant ghi đồng thời.
3. **Scale media server**: tách "điều phối" khỏi "máy phát". Coordinator chọn một media server thuộc đúng tenant, dựa trên
   Encode Slot và upload còn trống; media server vẫn **không giữ state** ([ADR 0001](../adr/0001-coordinator-owns-room-state.md))
   nên có thể thêm/bớt node theo chiều ngang mà không cần đồng bộ state giữa chúng.
4. **Chi phí băng thông & Quality Ceiling**: upload server là tài nguyên dùng chung trong một instance
   ([self-host-network.md](self-host-network.md), [quality.md](../product/quality.md) mục 24–25); sang multi-tenant phải có
   ngân sách theo tenant + theo Room, metering/đếm bytes thực tế (không dùng con số khai báo), và áp Quality Ceiling ở cả ba
   tầng (tenant < instance < Room) để một Room không làm chật cả instance.

Điều **không đổi**: Coordinator vẫn là nguồn chân lý của Room và playhead; mọi timestamp vẫn là UTC epoch ms;
Synchronized Playout vẫn ở phía Viewer; Viewer Settings vẫn nhớ ở trình duyệt ([quality.md](../product/quality.md) mục 28).

## Phương án và nguồn

### 1. Tài khoản, xác thực và uỷ quyền

| Hiện tại (self-host) | Khi multi-tenant | Nguồn |
|---|---|---|
| Một `BEKO_ADMIN_PASSWORD` cho cả instance, không tài khoản ([README.md](../../README.md)) | OpenID Connect / OAuth 2.1 qua IdP (Keycloak, Auth0, Entra ID), mỗi user thuộc một hoặc nhiều tenant; ủy quyền bằng RBAC (tenant admin, host, viewer) | [RFC 6749](https://www.rfc-editor.org/rfc/rfc6749), [OIDC Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html), [NIST SP 800-162 ABAC/RBAC](https://csrc.nist.gov/publications/detail/sp/800-162/final) |
| Host được nhận quyền bằng grace/claim-host trong Room ([sync-policy.md](../product/sync-policy.md)) | Vẫn giữ cơ chế Host của Room, nhưng gắn với danh tính đã xác thực; không được nhận quyền của Room thuộc tenant khác | [ADR 0001](../adr/0001-coordinator-owns-room-state.md) |
| Viewer token lưu trong `localStorage` (`beko:viewer-token:v1`) | Token ngắn hạn (access token + refresh) có `tenant_id` claim; kiểm tra claim ở SignalR hub và REST | [RFC 7519 (JWT)](https://www.rfc-editor.org/rfc/rfc7519), [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) |

*Suy ra*: không thể giữ mô hình "một password cho mọi admin" vì một admin của tenant A không được phép quản lý tenant B;
đây là thay đổi điều sản phẩm hứa ([overview.md](../product/overview.md)), nên chỉ thuộc định hướng, không làm ở bản self-host.

### 2. Cô lập Room, Media File và state

- **Tenant làm ranh giới state**: thêm `tenant_id` vào `rooms`, `viewers`, `media_files`, `variants`, `telemetry`
  ([state-persistence.md](state-persistence.md) mục "Năm bảng"). Mọi truy vấn repository lọc theo `tenant_id`;
  SignalR group tên Room phải kèm tenant (hoặc dùng Room ID không đoán được + kiểm thuộc tính tenant trước khi join).
- **SQLite không scale ghi đa tenant**: một file `beko.db` phù hợp một instance/tenant
  ([ADR 0002](../adr/0002-sqlite-for-coordinator-state.md), [SQLite WAL](https://www.sqlite.org/wal.html));
  nhiều tenant ghi đồng thời cần Postgres với `row-level security` theo `tenant_id`
  ([PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)) hoặc tách DB theo tenant.
  Đây là điểm đảo ngược ADR 0002, không phải nâng cấp nhỏ.
- **Media File**: hiện mount `BEKO_MEDIA_DIR`只读 cho cả coordinator lẫn media server ([compose.yaml](../../compose.yaml)).
  Sang multi-tenant mỗi tenant cần một namespace object/volume riêng (ví dụ prefix `tenant/<id>/` trên object storage có
  pre-signed URL), nếu không tenant này có thể đọc phim của tenant kia qua đường dẫn.
- **Viewer Settings vẫn ở trình duyệt** ([quality.md](../product/quality.md) mục 28): không cần lưu Preferences lên server,
  nên không làm tăng bề mặt rò rỉ dữ liệu giữa các tenant.

### 3. Scale media server và điều phối Encode Slot

- Coordinator vẫn giữ state "nóng" và là đầu vào duy nhất của media server ([ADR 0001](../adr/0001-coordinator-owns-room-state.md));
  media server dựng lại mọi thứ từ `PUT` của coordinator nên **stateless**, có thể đặt sau load balancer nội bộ và scale ngang.
- Bài toán mới là **đặt Room vào đúng node**: cân bằng theo Encode Slot đang dùng
  ([ADR 0004](../adr/0004-encode-slots-from-playback-tickets.md)) và upload của node, không theo số kết nối TCP.
  Nếu một Room cần fan-out sang nhiều node thì phải chia sẻ RTP/đoạn fMP4 giữa node — làm mất lợi thế "độ trễ bằng nhau"
  của một SFU đơn node ([sfu-anatomy.md](sfu-anatomy.md), [server-stream-sync.md](server-stream-sync.md));
  vì vậy mặc định giữ **một Room trên một node** và chỉ scale theo số Room.
- Với Client Playback, đoạn fMP4 hiện nằm trong cache cục bộ của media server
  ([ADR 0003](../adr/0003-client-playback-segments-through-coordinator.md)); sang nhiều node cần object storage chia sẻ
  hoặc sticky routing theo Room để cùng một lượt phát không bị đổi node giữa chừng.
- Singleton của Coordinator ([AGENTS.md](../../AGENTS.md) mục Coordinator) chỉ chạy được một replica nếu state nóng nằm
  trong RAM; muốn nhiều replica phải chuyển sang sticky session theo Room hoặc đưa state nóng sang store dùng chung
  (Redis/RDBMS) — làm thay đổi [ADR 0002](../adr/0002-sqlite-for-coordinator-state.md) và thiết kế Service.

### 4. Chi phí băng thông, TURN và ngân sách

- Upload của server là chi phí chính khi self-host ([self-host-network.md](self-host-network.md) mục 1); với SaaS chi phí
  này tăng tuyến tính theo số Viewer × bitrate và nhân lên nếu phải relay qua TURN (mọi byte đi qua server,
  [RFC 5766](https://www.rfc-editor.org/rfc/rfc5766), [RFC 8445](https://www.rfc-editor.org/rfc/rfc8445)).
- Phải **đo thực tế** bytes đã gửi (ống kê của CDN/TURN/metrics) thay vì chỉ dùng `BEKO_SERVER_UPLOAD_MBPS` do admin khai
  ([self-host-network.md](self-host-network.md) mục 3); đặt hạn mức theo tenant và theo Room, vượt thì hạ Variant hoặc
  Degrade then Skip kèm lý do, **không bắt Viewer chờ** ([quality.md](../product/quality.md) mục 24).
- TURN cần credential tạm thời theo phiên, không dùng secret tĩnh của instance
  ([RFC 5766 §4](https://www.rfc-editor.org/rfc/rfc5766#section-4), [RFC 7635](https://www.rfc-editor.org/rfc/rfc7635)
  cho STUN/TURN URI); nếu không thì một tenant có thể dùng relay của tenant khác.
- CDN chỉ giảm tải cho Client Playback (HTTP fMP4 có thể cache); **Server Stream WebRTC không thông thường đi qua CDN**
  vì là RTP/RTCP tương tác, nên chi phí relay của Server Stream vẫn do hạ tầng Beko chịu
  ([media-delivery.md](media-delivery.md), [RFC 3550](https://www.rfc-editor.org/rfc/rfc3550)).

## Số đo

Đây là tài liệu định hướng, **không có số đo của hệ thống multi-tenant** (Beko chưa chạy đa tenant). Số liệu hiện có chỉ làm
mốc suy luận, không phải dự báo chi phí SaaS: upload đo được `4 520 Mbit/s` qua loopback trên máy dev
([self-host-network.md](self-host-network.md) [T1]) — *không* phải upload internet; p99 Skew 6–14 ms trên prototype 5 tab
([client-playback-sync.md](client-playback-sync.md), [server-stream-sync.md](server-stream-sync.md)) đo trên một instance
đơn tenant. Muốn có số cho SaaS phải đo lại với nhiều tenant đồng thời trên hạ tầng thật.

## Tuỳ chọn đưa vào app

**Không đưa gì vào app.** Không thêm cột `tenant_id`, không thêm auth provider, không đổi compose cho mục đích
multi-tenant trong phạm vi self-host hiện tại ([overview.md](../product/overview.md): "multi-tenant SaaS chỉ tài liệu định hướng").

## Đề xuất

Nếu sau này mở SaaS: làm ADR mới phản biện [ADR 0001](../adr/0001-coordinator-owns-room-state.md) và
[ADR 0002](../adr/0002-sqlite-for-coordinator-state.md) trước khi viết code; ưu tiên theo thứ tự
(1) OIDC + tenant claim, (2) tách DB/cô lập dữ liệu, (3) ngân sách & metering theo tenant, (4) scale media server theo Room.
Giữ nguyên nguyên tắc "một Room trên một media server" để không phá Synchronized Playout.

## Câu hỏi còn mở

- Cô lập dữ liệu theo schema/RLS trong một Postgres hay tách DB hoàn toàn theo tenant (độ phức tạp vận hành vs mức cô lập)?
- Có bán gói Server Stream riêng (chi phí relay cao hơn Client Playback) hay gộp trần upload chung?
- Chính sách lưu trữ Media File và telemetry bao lâu cho mỗi tenant?

## Story tiếp theo

Không tạo story code. Nếu sau này quyết định làm SaaS, mở epic mới với ADR đảo ngược ADR 0001/0002 làm đầu vào.
