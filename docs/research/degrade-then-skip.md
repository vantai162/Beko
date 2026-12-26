# Degrade then Skip trong app

Kết quả của [#11](https://github.com/vantai162/Beko/issues/11). Ngưỡng ở [sync-zones](sync-zones.md) (#6), quyết định nghiệp vụ ở
[sync-policy](../product/sync-policy.md) mục 9 và [quality](../product/quality.md) mục 17–22. Cặp chạy được hôm nay:
(Client Playback, Media File).

## Ai quyết định gì

| Phần | Ở đâu | Quyết định |
|---|---|---|
| Khi nào hạ, lên, nhảy | Trình duyệt: [`degrade.ts`](../../web/src/lib/sync/degrade.ts), [`degradeController.ts`](../../web/src/lib/sync/degradeController.ts) | Theo vùng của chính Viewer, mỗi tick 100 ms. Không gửi lệnh nào cho Room |
| Các mức đi qua | Trình duyệt: [`degradeSteps.ts`](../../web/src/lib/playback/degradeSteps.ts) | Các mức dưới mức Viewer chọn mà server còn cấp được |
| Có những mức nào, còn chỗ không | Coordinator: `VideoVariantPolicy`, `PlaybackAdmissionPolicy` | Độ phân giải rồi fps; hết chỗ thì mức thấp hơn hoặc giữ thứ đang phát ([ADR 0004](../adr/0004-encode-slots-from-playback-tickets.md) mục 12) |
| Wait for All thôi chờ ai | Coordinator: `WaitForAll` | `RoomViewer.fallenBack`; thời gian phát ở mức đã hạ không tính là ổn định |

Room không chờ là hệ quả của cách chia này: mọi việc hạ, lên, nhảy chỉ đụng tới video trên một máy.

Pattern ([java-design-patterns](https://github.com/iluwatar/java-design-patterns)): **State Machine** cho `nextDegrade` và controller
(trạng thái là mức, đợt Lagging, lần đổi gần nhất), vì hysteresis cần nhớ quá khứ mà vẫn test được bằng hàm thuần. Mỗi tick O(k), k là số đợt
Lagging trong cửa sổ 20 s; danh sách mức O(v), v ≤ 6.

## Các mức

- **Độ phân giải** xuống tới 360p, rồi **fps** còn một nửa ở mức thấp nhất, rồi **Skip**. fps chỉ hạ khi một nửa vẫn ≥ 24000/1001,
  nên phim 24–30 fps không có bậc này: bỏ một nửa số frame của phim thì giật rõ (lựa chọn UX).
- **Âm thanh** không hạ ở Client Playback. Bậc âm thanh thuộc Server Stream, chưa có trong app.
- **"Chỉ âm thanh"** không nằm trong danh sách. Thông báo khi lag có nút để Viewer tự bấm.
- **HDR, External URL, Viewer tắt "cho tạm hạ khi lag"**: không có mức để hạ, chỉ nhảy.

## Chi tiết dễ sai

- **Mức tính theo thứ server cấp**, không theo thứ đã xin, vì server có thể cấp mức khác khi hết chỗ.
- **Lựa chọn của Viewer nằm ở state riêng**; lần tự hạ không ghi vào đó, nên hết lag chỉ cần xin lại nó.
- **Đồng hồ của controller chỉ chạy lúc đang xem**: Away, Room dừng, Joining thường và máy ngủ không tính là ổn định cũng không tính là lag.
- **Mức vừa đổi mà không nạp nổi**: được 5 s để nạp, sau đó tính là đang lag và hạ tiếp sau 5 s nữa. Không có luật này thì một mức quá
  nặng giữ Viewer ở Joining mãi.
- **Host đổi sang policy khác giữa lúc đang hạ**: về mức đã chọn ngay, vì không còn ai điều khiển việc lên lại.

## Số đo

2026-12-26, `scripts/lab.sh run --playback direct --scenarios degradeLadder,degradeOff --viewers 4`: Chrome 159 headless, Apple M3 Pro
11 CPU, file 720p60 ~5 Mbit/s, mạng của Viewer cuối bị bóp 300 kbit/s tới khi bị nhảy rồi mở lại. Một lượt mỗi ô. Giây tính từ lệnh Play.

| Sự kiện của Viewer bị nghẽn | Degrade then Skip | Wait for All |
|---|---|---|
| Phòng dừng chờ | không | 3,9–19,0 |
| 720p60 → 480p60 | 8,7 | 24,2 |
| → 360p60 | 18,7 | 34,2 |
| → 360p30 | 28,8 | 44,4 |
| Nhảy (mạng mở lại từ đây) | 62,5 | 76,9 |
| → 360p60 | 122,5 | 136,8 |
| → 480p60 | 183,7 | 198,0 |
| → 720p60, đúng mức đã chọn | 245,0 | 259,3 |
| Lệnh khác tới Room | 0 | 0 |
| p99 Skew lúc ổn định | 48 ms | 48 ms |

- Dưới Wait for All, phòng chờ đúng một đợt rồi thôi; từ đó người bị nghẽn tự hạ như cột bên trái.
- **Tắt "cho tạm hạ khi lag"** (`degradeOff`, 60 s): không lần hạ nào, nhảy ở giây 26,3, 40,1 và 55,9; Room không dừng.
- **Phòng không ai lag** (`steady`, `reconnect`, 5 Viewer, Direct Play và phòng trộn): không ai bị hạ, 0 Lagging, p99 ổn định 48–64 ms, 0/1 973 frame
  lệch số in.
- Lên lại mất 3 × ~61 s với file này, theo `upgradeStableMs`.

## Giới hạn

- **Đổi mức làm hình ngắt một lúc**: thẻ video bị thay, Viewer đi qua Joining ~1 s khi mạng tốt. Đổi liền mạch cần hai thẻ video hoặc
  đổi đoạn trong cùng `MediaSource`; chưa làm.
- **Lag do mạng yếu thì lượt hạ đầu chậm**: phải lag ~5 s mới hạ và mỗi mức cần ~10 s để biết là không nạp nổi. Với file 720p60 và mạng
  dưới cả mức thấp nhất, từ lúc Play tới mức cuối mất ~28 s.
- **"Mạng" hay "máy"** suy từ việc video có thiếu dữ liệu hay không khi lag; chưa đo trên máy yếu thật.
- Mỗi ô mới có một lượt, nên thời điểm là ví dụ chứ không phải phân phối; thứ tự các bước thì lab tự kiểm.
- Lab bóp mạng bằng DevTools trên một máy, chưa thử trên mạng thật.
