# Beko

Watch party tự host cho nhóm nhỏ (4–5 người): mọi người thấy **cùng một frame cùng lúc** (Synchronized Playout), để
phản ứng của người này không spoil cảnh đó cho người khác. Voice/text chat dùng Discord, Meet hoặc Teams.

**Đọc trước:** [`CONTEXT.md`](CONTEXT.md) (glossary) → [`docs/README.md`](docs/README.md) (tài liệu nghiệp vụ, research,
quy trình) → [`AGENTS.md`](AGENTS.md) (quy tắc làm việc trong repo).

## Kiến trúc đã chốt

| Phần | Công nghệ | Vai trò |
|---|---|---|
| Media server | Go + Pion | SFU tự viết, tối ưu cho phòng nhỏ và độ trễ *bằng nhau*; Server Stream, Virtual Browser, Host Screen |
| Coordinator | C# / ASP.NET Core | Room, quyền, playhead, Sync Policy, signaling |
| Web client | React + Vite + TypeScript | Chỉ Chrome/Edge desktop |
| Triển khai | `docker compose` | Chỉ self-host, coturn tuỳ chọn, admin password qua env, không tài khoản |

Ranh giới giữa các service: [ADR 0001](docs/adr/0001-coordinator-owns-room-state.md). Lưu state:
[ADR 0002](docs/adr/0002-sqlite-for-coordinator-state.md).

## Chạy

```bash
cp .env.example .env             # rồi đặt BEKO_ADMIN_PASSWORD trong .env; thiếu thì Beko từ chối khởi động
docker compose up --build -d     # mở http://localhost:5173
```

HTTPS qua tên miền: trong `.env` đặt thêm `COMPOSE_PROFILES=https` và `BEKO_DOMAIN=<tên miền>`, trỏ tên miền về máy này và mở
cổng 80, 443. Caddy tự lấy và gia hạn chứng chỉ. Đã có reverse proxy hay tunnel riêng thì trỏ nó vào cổng 5173 (nhận mọi
tên miền, có WebSocket) và đặt `BEKO_PUBLIC_URL`.

`beko.db` và chứng chỉ nằm trong volume, còn nguyên sau `docker compose down`; thêm `-v` là xoá. Chưa có phần coturn và GPU:
media server chưa dùng WebRTC, và image của nó chưa có encoder GPU.

Sửa code: dùng `compose.dev.yaml` hoặc `make dev` (xem [`AGENTS.md`](AGENTS.md#lệnh)).

Thêm phim: mở Library rồi kéo thả file vào, hoặc chép thẳng vào `./media-files` (đổi thư mục bằng `BEKO_MEDIA_DIR`). Trên
Linux, coordinator chạy bằng uid 1654, nên muốn tải lên từ Library thì cho uid đó ghi vào thư mục phim, ví dụ
`sudo setfacl -m u:1654:rwx media-files`. Không muốn Beko ghi vào thư mục phim: thêm `:ro` vào volume đó trong `compose.yaml`.

Mời bạn bè: mở Beko bằng địa chỉ mà bạn bè cũng vào
được, hoặc đặt địa chỉ đó vào `BEKO_PUBLIC_URL` để link mời luôn dùng nó. Link mời có `localhost` chỉ chạy trên máy của Host.
Các biến khác ở [`.env.example`](.env.example). Hướng dẫn đầy đủ Linux/Windows, HTTPS, mạng NAT/TURN và xử lý sự cố:
[`docs/self-host.md`](docs/self-host.md).

## Thư mục

| Thư mục | Nội dung | Trạng thái |
|---|---|---|
| `web/` | React + Vite + TS | Đã có khung, CI |
| `server/` | Coordinator ASP.NET Core | Đã có khung (health, SignalR hub), CI |
| `media/` | Media server Go + Pion | Đã có khung (`/v1/health`), CI; chưa có Pion |
| `docs/` | Tài liệu nghiệp vụ, research, quy trình | Có |
| `.github/` | CI, template issue (epic, user story, issue nghiên cứu) | Có |

## Đóng góp

Việc được giao qua GitHub Issues (epic → story / issue nghiên cứu). Mỗi issue có quyết định nghiệp vụ liên quan,
acceptance criteria và mục "Khi có câu hỏi"; đọc mục đó trước khi hỏi domain expert.

Ai đang làm gì, ở đợt nào: bảng [GitHub Project Beko](https://github.com/users/LyyHua/projects/1) (trường Đợt, Slice, Status).
Kéo thẻ sang In Progress khi bắt đầu, Done khi merge. Cách chia làn: [`docs/process/backlog.md`](docs/process/backlog.md).
