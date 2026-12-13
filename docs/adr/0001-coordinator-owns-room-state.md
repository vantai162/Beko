# 0001. Coordinator giữ mọi state của Room; media server không giữ state

- Trạng thái: Chấp nhận
- Ngày: 2026-12-12
- Issue: [#29](https://github.com/vantai162/Beko/issues/29)
- Phân tích đầy đủ: [service-boundary](../research/service-boundary.md)

## Bối cảnh

Beko có ba service chạy chung một `docker compose` trên một máy: coordinator (C#), media server (Go + Pion), web
(React). Cần chốt ai giữ state của Room và playhead, ai là nguồn đồng hồ, signaling WebRTC đi đường nào, và các service
nói với nhau ra sao. Sync là lõi của Beko, nên tiêu chí đầu tiên là đúng: state dùng để đồng bộ chỉ có một nơi giữ, và
không service nào restart làm mất Room. Ràng buộc nghiệp vụ: không tài khoản, Host không đi trước, một instance nhiều
Room, Room sống qua restart.

## Quyết định

1. **Coordinator là nguồn sự thật duy nhất** cho Room, quyền, trạng thái Viewer, Sync Policy và playhead. Playhead lưu
   dạng mốc `{positionMs, atServerMs, playing}`; mọi lệnh là lệnh hẹn giờ ở tương lai.
2. **Media server không giữ state lâu dài.** Nó nhận "trạng thái mong muốn" từ coordinator qua `PUT` idempotent và dựng
   lại được hoàn toàn từ đó.
3. **Một đồng hồ cho cả instance**: giờ hệ thống (`CLOCK_REALTIME`) của máy host, mà mọi container đọc chung. Viewer
   sync đồng hồ với coordinator. Media server ghi Sender Report bằng cùng giờ đó.
4. **Trình duyệt chỉ nói với coordinator** qua một SignalR hub, kể cả signaling WebRTC. Media server chỉ mở cổng UDP cho
   media ra ngoài; API của nó chỉ nằm trong mạng nội bộ của Compose.
5. **Coordinator → media server: HTTP + JSON, một chiều, tiền tố `/v1`.** Media server không gọi ngược. Media server
   tạo offer và gom đủ ICE candidate trước khi trả (không trickle từ server).
6. **Versioning**: ba service luôn triển khai cùng một bản; đổi contract ở cả hai phía trong cùng một thay đổi.

## Hệ quả

- Logic sync (Sync Policy, Joining, Wait for All, Drift Correction ở phía server) viết một lần bằng C#, dùng chung cho
  Client Playback và Server Stream. Client Playback làm được trước khi có media server.
- Media server restart: coordinator thấy `bootId` đổi, gửi lại trạng thái; Room không mất gì, Viewer Server Stream đi qua
  Joining.
- Chỉ coordinator cần lưu state để sống qua restart; chọn cách lưu ở [#30](https://github.com/vantai162/Beko/issues/30).
- Lệnh Server Stream đi thêm một chặng HTTP nội bộ; không ảnh hưởng Skew vì lệnh hẹn giờ trước.
- Coordinator và media server phải chạy trên cùng một máy (hoặc cùng một VM của Docker Desktop) để dùng chung đồng hồ.
  Tách sang hai máy thì phải xem lại quyết định 3.
- Không trickle từ server làm kết nối WebRTC khởi động lâu hơn; bật lại cần thêm kênh media server → coordinator.
- Media server thấy mạng của Viewer yếu đi trước nhưng không báo lên: coordinator hỏi số đo định kỳ
  (`GET /v1/streams/{roomId}/stats`), tự quyết hạ Variant theo Viewer Settings và báo Viewer kèm lý do. Phát hiện chậm
  tối đa một chu kỳ hỏi.

## Phương án đã loại

- **Media server giữ playhead và đồng hồ cho Server Stream**: playhead có hai nơi giữ tuỳ Delivery Mode, contract hai
  chiều, hai chỗ phải lưu.
- **Trình duyệt signaling thẳng với media server (kiểu WHIP)**: thêm cổng HTTP công khai, CORS, token, kiểm quyền ở
  hai nơi.
- **gRPC giữa C# và Go**: cần sinh code hai phía; không cần stream hai chiều vì contract một chiều.
