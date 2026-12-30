# Hướng dẫn self-host Beko (#78)

Beko chỉ chạy bằng `docker compose`, không tài khoản, admin password qua biến môi trường. Phù hợp nhóm 4–5 người,
mọi Viewer dùng **Chrome hoặc Edge desktop**. Xem trước: [`../CONTEXT.md`](../CONTEXT.md) (glossary) và
[`../docs/product/overview.md`](../docs/product/overview.md) (phạm vi, nguyên tắc thường trực).

## 1. Yêu cầu

- Docker Engine + Docker Compose v2 (`docker compose version`).
- CPU đủ cho Remux; nếu muốn Transcode 4K/ HDR khi phát thì cần GPU và image có encoder (xem mục "GPU" bên dưới).
- `ffmpeg`/`ffprobe` đã có trong image media server; không cần cài trên máy Host.
- Phim đặt trong `./media-files` (đổi bằng `BEKO_MEDIA_DIR` trong `.env`), container mount **chỉ đọc**.

## 2. Cài đặt nhanh (Linux)

```bash
git clone <repo-url> Beko && cd Beko
cp .env.example .env
# Mở .env, đặt BEKO_ADMIN_PASSWORD=<mật khẩu mạnh>  (bắt buộc; thiếu thì coordinator từ chối khởi động)
mkdir -p media-files
docker compose up --build -d
```

Mở `http://localhost:5173`. Đăng nhập admin bằng mật khẩu vừa đặt, rồi tạo Room và mời bạn bè.

## 3. Windows (PowerShell)

Cài Docker Desktop (bật WSL 2 backend), rồi trong thư mục repo:

```powershell
Copy-Item .env.example .env
# Mở .env bằng notepad .env, đặt BEKO_ADMIN_PASSWORD=...
New-Item -ItemType Directory -Force media-files
docker compose up --build -d
```

Mở `http://localhost:5173`. Nếu Docker Desktop không thấy ổ chứa phim, đặt `BEKO_MEDIA_DIR` trong `.env` thành đường dẫn
tuyệt đối có dấu ngoặc kép, ví dụ `BEKO_MEDIA_DIR="D:/Phim"`; compose mount đường dẫn đó thành `/media` trong cả
coordinator và media server.

> Không commit `.env`: file thật đã được gitignore, chỉ commit `.env.example`.

## 4. Mời được bạn bè ở máy khác

Link mời có `localhost` **chỉ mở được trên chính máy Host** (`isThisMachineOnlyUrl` chặn và cảnh báo trên UI).
Chọn một trong các cách, rồi đặt địa chỉ đó vào `BEKO_PUBLIC_URL` trong `.env` (ví dụ `http://192.168.1.10:5173`
hoặc `https://beko.example.org`) để link mời tự dùng địa chỉ này:

1. **LAN (dễ nhất để thử)**: mở cổng TCP 5173 trên firewall Windows/Linux, dùng IP LAN của Host. `BEKO_PUBLIC_URL=http://<IP-LAN>:5173`.
2. **HTTPS qua tên miền (khuyến nghị khi mời qua internet)**: trong `.env` bỏ comment hai dòng
   `COMPOSE_PROFILES=https` và `BEKO_DOMAIN=beko.example.org`, trỏ tên miền về IP Host, mở cổng TCP 80/443 và
   **UDP 443** (cho WebRTC media sau này). Caddy tự lấy/gia hạn chứng chỉ; `docker compose up --build -d` lại.
   Tên miền nội bộ (`.internal`, `.local`) dùng chứng chỉ tự ký → từng máy Viewer phải tin CA của Caddy.
   Nếu đã có reverse proxy/tunnel riêng, trỏ nó vào cổng 5173 (phải chuyển được WebSocket `/hubs`) và đặt `BEKO_PUBLIC_URL`.
3. **Không có public IP / không điều khiển được router**: Cloudflare Tunnel hoặc Tailscale như lựa chọn thay thế
   (không phải mặc định). Đọc phân tích đầy đủ ở [`research/self-host-network.md`](research/self-host-network.md) mục 3:
   tunnel HTTP không tự relay WebRTC UDP, cần kiểm cấu hình cụ thể; TURN/coturn chỉ là fallback khi ICE không nối trực tiếp.

## 5. Cấu hình chất lượng và tải

Các biến trong `.env.example` đặt **trần của instance** (admin), Room của Host không bao giờ vượt:

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `BEKO_MAX_HEIGHT`, `BEKO_MAX_FPS` | `2160`, `60` | Trần độ phân giải / fps của instance; hiện trên UI Host dạng khoá kèm lý do |
| `BEKO_MAX_ENCODE_SLOTS` | `4` | Số luồng mã hoá đồng thời dùng chung |
| `BEKO_SERVER_UPLOAD_MBPS` | `100` | Ngân sách upload dùng chung; tự đo bằng `scripts/upload-probe.mjs` từ máy khác, lấy giá trị nhỏ hơn |
| `BEKO_ALLOW_PRE_ENCODE` | `true` | Tạo trước Variant; tắt thì Viewer yếu có thể bị Skip thay vì hạ chất lượng khi hết slot |
| `BEKO_MEDIA_DIR` | `./media-files` | Thư mục phim, mount chỉ đọc |
| `BEKO_ROOM_EXPIRY_MS` | `86400000` (24h) | Thời hạn Room trống |

`@media-cache` chứa đoạn fMP4 của Remux/Transcode (~900 MB cho một Room bản 80 Mbit/s), dọn lúc khởi động.
`beko-data` chứa `beko.db` (state Room/playhead, ADR 0002) và chứng chỉ nằm ở `caddy-data` → **sống qua
`docker compose down`**; chỉ `docker compose down -v` là xoá hết.

**GPU**: image hiện tại chưa bật encoder GPU. Để Transcode bằng NVENC trên Linux, cần driver NVIDIA + `nvidia-container-toolkit`
và thêm `deploy.resources.reservations.devices` cho service `media` trong compose override; chưa có GPU thì Beko vẫn chạy
với Direct Play/Remux và CPU transcode chậm hơn (xem hệ quả ở `PreEncodePolicy` và `docs/research/transcode-variants.md`).

## 6. Xử lý sự cố

| Triệu chứng | Nguyên nhân | Cách xử lý |
| --- | --- | --- |
| `Instance chưa cấu hình BEKO_ADMIN_PASSWORD` | Thiếu password trong `.env` hoặc chạy thẳng `dotnet run` không export env | Đặt `BEKO_ADMIN_PASSWORD` trong `.env`, chạy lại `docker compose up -d`; khi chạy thẳng thì `$env:BEKO_ADMIN_PASSWORD="..."` (PowerShell) / `export BEKO_ADMIN_PASSWORD=...` (bash) |
| `The request was canceled due to the configured HttpClient.Timeout of 2 seconds elapsing` | Coordinator không gọi được media server (service `media` chưa chạy hoặc chưa mở `:8080`) | `docker compose ps`, `docker compose logs media`; chạy thẳng thì khởi động `cd media && go run .` trước |
| Link mời báo "chỉ chạy trên máy này" | Địa chỉ là `localhost` / `127.0.0.1` | Đặt `BEKO_PUBLIC_URL` thành địa chỉ LAN hoặc tên miền thật, rồi `docker compose up -d` |
| Không thấy phim trong Library | `./media-files` trống hoặc `BEKO_MEDIA_DIR` sai đường dẫn | Kiểm tra thư mục trên Host và volume mount `docker compose exec server ls /media` |
| Viewer không vào được Room từ máy khác | Firewall chặn 5173, hoặc reverse proxy không chuyển WebSocket `/hubs` | Mở cổng, kiểm `curl http://<host>:5173/api/health` và WebSocketupgrade `/hubs/room` |
| Chất lượng bị khoá ở mức thấp / tất cả Variant bị khoá | Trần instance (`BEKO_MAX_HEIGHT`/`BEKO_MAX_FPS`) hoặc Quality Ceiling của Room thấp hơn | Xem dòng "Trần của instance" trong Room Settings; muốn nâng phải sửa `.env` của admin (Host không vượt được) |
| Máy Viewer rớt frame / đứng hình | Giải mã không kịp (xem [`research/frame-drop-threshold.md`](research/frame-drop-threshold.md)) | Bật "Cho phép tạm hạ khi lag" hoặc tự hạ mức; Host không ép được chất lượng của Viewer |
| Mất state sau restart | Đã chạy `docker compose down -v` (xoá volume) | Bỏ `-v` khi restart; sao lưu volume `beko-data` nếu cần giữ `beko.db` |

Kiểm tra nhanh sau khi deploy: `scripts/dev-smoke.sh` (web → coordinator → media server, SignalR qua proxy, đo độ trễ
C# → Go). Lab nhiều Viewer: `scripts/lab.sh run` (xem [`docs/lab.md`](lab.md)).
