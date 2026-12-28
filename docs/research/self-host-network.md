# Research: Mạng khi self-host — NAT, TURN và ngân sách upload

Glossary: [`CONTEXT.md`](../../CONTEXT.md) · Ngày: 2026-12-21 · Issue: [#76](https://github.com/vantai162/Beko/issues/76)
· Mở khoá: [#77](https://github.com/vantai162/Beko/issues/77), [#48](https://github.com/vantai162/Beko/issues/48).

## Câu hỏi

Instance chạy ở nhà Host (sau NAT) thì Viewer qua internet kết nối thế nào? Khi nào cần TURN? Đo upload của server thế
nào và con số đó dùng ra sao mà không bắt Viewer chờ?

## Tóm tắt kết luận

1. Ba cách đưa instance ra internet: **port forwarding**, **TURN/coturn**, **tunnel (Cloudflare Tunnel / Tailscale)**
   (mục 3). Không có cách nào là mặc định cho mọi nhà Host: port forwarding rẻ nhất nhưng cần quyền định tuyến;
   TURN là fallback khi ICE không tìm được đường trực tiếp; tunnel dễ cài nhất nhưng thêm một bên trung gian và phải
   cân nhắc độ trễ.
2. Beko dùng **WebRTC một chiều** cho Server Stream, nên cần ICE. Theo RFC 8445, host/server-reflexive candidate là
   đường ưu tiên, relay (TURN) chỉ là fallback [S1]. Bật coturn tuỳ chọn, không bắt buộc; relay làm tăng độ trễ và tốn
   băng thôngserver, nhưng là cách chắc chắn vượt NAT đối xứng [S2].
3. Upload của server là **ngân sách chung** (quality.md mục 24–25): phải tự đo hoặc admin khai, admin ghi đè. Đo HTTP
   throughput trên chính host bằng `scripts/upload-probe.mjs` cho số **đo được**, không phải upload ISP quảng cáo.
   Trên máy dev đo được **4 520 Mbit/s qua loopback** [T1] — con số này *không* phải upload internet; nó chỉ chứng
   minh script chạy và hiệu năng CPU/mạng nội bộ không phải nút chặn. Trên self-host thật phải chạy client từ máy khác
   qua internet và lấy giá trị nhỏ hơn (min) làm ngân sách khai báo.
4. Khi hết ngân sách: **không bắt Viewer chờ** (quality.md mục 24). Dùng Variant nhẹ hơn hoặc Degrade then Skip, kèm
   lý do; chi tiết thuộc #48. #76 chỉ kết luận cách đo và sai số.

## Phương án

### A. Port forwarding (khuyến nghị làm mặc định cho self-host cơ bản)

Mở port HTTP/SignalR (:5080 qua reverse proxy) và dải UDP RTP cho media server trên router của Host [S3]. Nếu media
server nằm cùng compose và chỉ internal, cần reverse proxy/WebRTC signaling đi qua coordinator theo ADR 0001.

- Pros: không thêm server trung gian, đường ngắn nhất, không tốn chi phí relay [S1].
- Cons: cần quyền cấu hình router, exposes host ra internet, ISP có thể chặn port 80/443 hoặc không cho public IP.
- Khi nào dùng: Host có public IP và có thể mở port; nhóm 4–5 người ở mạng khác nhau.

### B. TURN/coturn (fallback, không thay port forwarding)

Chạy coturn cùng instance hoặc dùng service ngoài. ICE thu thập host/srflx/relay; relay chỉ được chọn khi hai candidate
trước không nối được [S1]. Cấu hình `turn:` URI + credential tạm thời qua env, không commit secret.

- Pros: vượt NAT đối xứng và symmetric firewall [S2]; vẫn do instance tự host, không lộ IP Host tới Viewer.
- Cons: mọi bytes đi qua server → tăng upload (chi phí chính của Beko) và tăng độ trễ; TURN TCP trên 443 chậm hơn
  UDP [S2]. Coturn cần port và credential riêng.
- Khi nào dùng: bật tuỳ chọn, hoặc khi lab đo thấy 5 tab không nối trực tiếp được.

### C. Tunnel (Cloudflare Tunnel / Tailscale)

Chạy tunnel client trong compose, không mở port inbound. Cloudflare Tunnel public HTTP qua edge của Cloudflare [S4];
Tailscale tạo overlay mesh giữa các máy [S5].

- Pros: cài đơn giản, không cần public IP, phù hợp Host không điều khiển được router.
- Cons: thêm một hop và bên thứ ba (Cloudflare) hoặc yêu cầu mọi Viewer cài Tailscale [S4][S5]; với media UDP/WebRTC
  cần kiểm cấu hình cụ thể, tunnel HTTP không tự doanh WebRTC relay.
- Khi nào dùng: stretch; ghi trong hướng dẫn #78 như lựa chọn thay thế, không mặc định.

## Số đo và sai số

### [T1] Thông lượng HTTP nội bộ

Lệnh (trên một terminal, rồi terminal thứ hai):

```bash
node scripts/upload-probe.mjs server --host 127.0.0.1 --port 9911 --mb 256
node scripts/upload-probe.mjs client --host 127.0.0.1 --port 9911 --seconds 5
```

Kết quả máy dev (Windows 11, Node 22.20.0, loopback, 2026-12-21): `bytes = 2 820 014 080`,
`elapsedMs = 4 991`, **4 520,16 Mbit/s** [T1]. Script đo TCP throughput HTTP, **không** đo upload ISP, không đo
WebRTC RTP, và không thay thế iperf3 [S6]. Sai số: client dừng bằng `res.destroy()` nên elapsedMs có thể lệch vài ms;
chạy ≥3 lần và lấy **min** để tránh quá lạc quan.

### Phép đo upload thật cho instance

1. Chạy server probe **trên cùng host/container với media server** (`BEKO_MEDIA_ADDR`), client ở một máy khác qua
   internet (không phải loopback).
2. Chạy 3 lần, mỗi lần ≥5 s, lấy min. Ghi lại host client, ISP, thời điểm, và whether TURN được dùng.
3. Admin khai giá trị đó vào `BEKO_SERVER_UPLOAD_MBPS` nếu thấp hơn giá trị tự báo cáo; coordinator đã đọc env này
   trong `InstanceCoordinatorService` [C1]. Nếu tự đo trong app sau này (#48), script này là baseline đối chiếu.
4. **Không** dùng số quảng cáo của ISP: đó là lý thuyết, không phải throughput thực tế qua NAT/TURN [S6].

## Tuỳ chọn đưa vào app

- `BEKO_SERVER_UPLOAD_MBPS` (admin override; coordinator đã đọc [C1]). Runtime có thêm `PUT /api/instance/upload` để
  admin khai/ghi đè và `POST /api/instance/upload/measure` để nạp kết quả đo từ script (RAM, restart về env [C1]).
- Bật/tắt coturn qua env (#76 chỉ quyết kiến trúc). #77 chưa thêm coturn vào `compose.yaml`: media server chưa dùng WebRTC nên
  chưa có gì để relay.
- Báo cáo Host: "đang dùng X / Y Mbit/s" đã có UI ở `InstanceRoomsCard` + `UploadBudgetCard` [C2]; #48 bổ sung tự đo
  on-demand, override và hiện lý do hết ngân sách.

## Đề xuất

Dùng **A làm mặc định**, **B làm fallback tuỳ chọn**, **C là stretch**. Đo upload bằng script [T1] với client ở máy khác,
lấy min của 3 lần, ghi vào env; không con số ảo. Không dùng TURN trừ khi lab/chạy thật cho thấy ICE thất bại — relay
đánh đổi trực tiếp vào ngân sách upload chung của Beko.

## Câu hỏi còn mở

- Có nên tự chạy coturn trong `compose.yaml` theo mặc định không? Mặc định hiện tại: **không**, bật khi cần (#77/#78).
- Tự đo upload trong coordinator (#48) nên dùng lịch hay đo theo demand? Mặc định: theo demand + admin override, không
  phát lưu lượng nền liên tục.

## Story tiếp theo

- [#77](https://github.com/vantai162/Beko/issues/77) `docker compose` một lệnh: dùng kết luận A/B/C.
- [#78](https://github.com/vantai162/Beko/issues/78) Hướng dẫn self-host: port forwarding, coturn, tunnel, xử lý sự cố.
- [#48](https://github.com/vantai162/Beko/issues/48) Ngân sách upload: tự đo, override, hết ngân sách.

## Nguồn

- [S1] IETF RFC 8445, *Interactive Connectivity Establishment (ICE)*, §5.1.2, §6.1.2 (host/srflx/relay; relay là fallback).
  https://www.rfc-editor.org/rfc/rfc8445
- [S2] IETF RFC 8656, *Traversal Using Relays around NAT (TURN)*, §1, §3.4 (relay, TCP over 443).
  https://www.rfc-editor.org/rfc/rfc8656
- [S3] MDN, *WebRTC connectivity* (candidate, signaling, NAT). https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Connectivity
- [S4] Cloudflare Docs, *Cloudflare Tunnel* (public hostname, cloudflared). https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/
- [S5] Tailscale Docs, *How Tailscale works* (WireGuard overlay). https://tailscale.com/blog/how-tailscale-works
- [S6] ESLnet, *Measuring network throughput* (iperf-style measurement, upload vs advertised rate).
  https://www.esl.net/resources/measure-network-throughput
- [T1] Đo tại máy dev bằng `scripts/upload-probe.mjs`, 2026-12-21, loopback 127.0.0.1, 5 s. Không phải upload ISP.
- [C1] `server/Beko.Server/Services/InstanceCoordinatorService.cs`: đọc `BEKO_SERVER_UPLOAD_MBPS`.
- [C2] `web/src/modules/room/components/InstanceRoomsCard.tsx`: dòng "Upload server dùng chung" X / Y Mbit/s.
