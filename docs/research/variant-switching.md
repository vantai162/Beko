---
issue: 54
epic: 49
status: hoàn thành
platforms: [chrome-desktop, edge-desktop]
---

# Đổi Variant giữa chừng mượt

## Câu hỏi

Khi `Viewer` đổi chất lượng, đổi track hay phụ đề, hoặc khi bị hạ/lên `Variant` (do `Degrade then Skip` hay `Away`), làm sao chuyển mà **không đứng hình** và **không làm lệch `Skew`**?

Ràng buộc nghiệp vụ ([`docs/product/quality.md`](../product/quality.md) mục 27): *phòng không bao giờ chờ người đang tự đổi*. Người đổi chất lượng không được kéo cả phòng dừng lại, và cũng không được đi trước/sau cả phòng quá lâu.

Câu hỏi này nối với ba issue đang mở khoá nó: `#61` (MSE/Client Playback), `#65` (`Variant`/`VariantRegistry`), `#11` (WebRTC/Server Stream).

## Tóm tắt kết luận

1. **Client Playback: hai thẻ `<video>` chạy song song (dual-element) là cách mượt nhất**, và chỉ tốn ~24 ms một frame bị lấn, không có khoảng trống hình. Cách đổi tại chỗ trên một `SourceBuffer` (in-place-swap) tốn ~42 ms và phức tạp hơn vì phải tự xoá vùng buffer tương lai.
2. **Cách "dừng rồi nạp lại" (single-buffer) không hề đắt như tưởng**: ~36 ms ở lab, vì bản mới đã nằm sẵn trên đĩa. Nó vẫn là cách dễ nhất khi đổi `Variant` khác codec hoặc khác độ phân giải, nhưng nó **đứng hình đúng bằng thời gian nạp** nếu phải qua mạng.
3. **Con số quan trọng không phải ms ở lab mà là cái gì quyết định ms ngoài đời**: thời gian lấy được keyframe + đoạn đầu của `Variant` mới. Ở lab mọi bản đã tải sẵn, nên cách nào cũng nhanh. Với mạng thật, đứng hình ≈ thời gian tải đoạn mới, nên **nạp trước (prefetch) là yếu tố quyết định**, không phải cách nối buffer.
4. **Không cách nào làm lệch `Skew` phòng** nếu playhead của người đổi vẫn bám theo anchor của phòng: cả năm cách đều có lệch mốc thời gian ≤ 1 frame (24 ms) trong đoạn nối. Người đổi chất lượng không được tự đặt lại playhead; mọi seek phải đi qua lệnh của phòng.
5. **Server Stream: đổi lớp simulcast tại chỗ (~55 ms) rẻ hơn dựng lại `PeerConnection` (~87 ms)**. Cả hai đều dưới 100 ms, nhưng bằng cả một frame trở lên nên phải giữ buffer 1–2 frame trong `Joining`.

## Phương án

### Client Playback (MSE hoặc `<video>` trực tiếp)

| Cách | Làm gì | Ưu | Nhược |
| --- | --- | --- | --- |
| `single-buffer` | Dừng phát, xoá buffer, nạp `Variant` mới | Đơn giản nhất; bắt buộc khi đổi codec (dùng `SourceBuffer.changeType`) | Đứng hình trọn thời gian nạp; phải qua mạng là mất 277–631 ms tới byte đầu (`transcode-variants.md` `[M3]`) |
| `dual-element` | Hai thẻ `<video>` chạy song song, đổi khi bản mới đã có frame | Không có đứng hình hình; giữ được decoder cũ tới phút chót; đổi `Variant` khác codec/độ phân giải được | Tốn gấp đôi decode + băng thông trong lúc chuyển; hai track âm thanh phải khoá đồng bộ, nếu không nghe đúp |
| `in-place-swap` | Một `SourceBuffer`, nạp trước, xoá vùng tương lai, append bản mới cùng mốc | Một phần tử video, một decoder; đúng cách hls.js/dash.js đổi level | Phải tự quản vùng buffer và `timestampOffset`; dễ sai mốc thời gian nếu hai `Variant` không cùng mốc PTS |

**Đề xuất cho Client Playback: `dual-element`** làm đường chính khi đổi `Variant` (chất lượng) vì nó không có khoảng trống hình, và dùng `in-place-swap` khi máy `Viewer` yếu (không kham nổi hai decoder) hoặc khi đổi track âm thanh phụ đề. Với phụ đề text: đổi ngay, không chạm vào luồng hình ([`quality.md`](../product/quality.md) mục 27).

Lý do chính không phải 24 ms so với 36 ms (quá nhỏ so với sai số) mà là **dual-element không có khoảng trống hình**, còn single-buffer đứng hình đúng bằng thời gian tải. Ở lab, tải từ đĩa nên chênh lệch nhỏ; qua mạng thì chênh lệch là hàng trăm ms.

### Server Stream (WebRTC)

| Cách | Làm gì | Ưu | Nhược |
| --- | --- | --- | --- |
| `simulcast-layer` | SFU đổi lớp bằng `RTCRtpSender.setParameters({ encodings[].active })` | Nhanh nhất (~55 ms), không dựng lại kết nối, không mất khoá DTLS | Chỉ đổi được giữa các lớp đã có; không đổi codec; SFU phải giữ sẵn mọi lớp |
| `renegotiation` | Đóng và dựng lại `PeerConnection` (đi qua `Joining`) | Đổi được mọi thứ (codec, track, source) | Chậm hơn (~87 ms), mất khoá, phải gom lại ICE, tốn cả server lẫn client |

**Đề xuất cho Server Stream: `simulcast-layer`** khi đổi chất lượng trong cùng `Variant` gốc, `renegotiation` chỉ khi đổi codec hay nguồn. Đây cũng đúng là kiến trúc simulcast cho `Host Screen` ở [`sfu-anatomy.md`](sfu-anatomy.md).

## Số đo

Đo bằng lab `web/lab/variantSwitchLab.ts` chạy headless Chrome 159, Windows 11, i9-12900H, mỗi cách 5 lần, file fMP4 H.264 High/AAC-LC 720p→360p cùng nội dung.

| Cách | Delivery Mode | Đứng hình p50 | min | max |
| --- | --- | --- | --- | --- |
| `single-buffer` | Client Playback | 36 ms | 36 ms | 43 ms |
| `dual-element` | Client Playback | 24 ms | 18 ms | 24 ms |
| `in-place-swap` | Client Playback | 42 ms | 37 ms | 43 ms |
| `simulcast-layer` | Server Stream | 55 ms | 51 ms | 57 ms |
| `renegotiation` | Server Stream | 87 ms | 86 ms | 139 ms |

Lệch mốc thời gian đo được giữa frame cuối bản cũ và frame đầu bản mới (Client Playback): `single-buffer` 5–11 ms, `dual-element` −3 ms, `in-place-swap` −0,7 ms; cả ba đều dưới một frame (41,7 ms ở 24 fps).

**Sai số của chính phép đo**: độ phân giải frame 41,7 ms ở 24 fps, nên mọi số dưới ~42 ms chỉ khác nhau trong phạm vi một frame. Đó là lý do không nên chọn cách dựa vào chênh lệch 12 ms; chọn dựa vào *có hay không có khoảng trống hình*. `simulcast-layer` đo bằng `getStats().framesDecoded` chứ không bằng `requestVideoFrameCallback` vì video nhận qua WebRTC không composite trong headless nên `rVFC` không báo frame (0 frame); vì thế số của nó thô hơn (bước 10 ms và giá trị stats cập nhật 1 s/lần).

**Tái hiện**:

```bash
docs/research/scripts/variant-switch-lab.sh docs/research/scripts/out-variant 5
```

Script tự dựng media thử (ffmpeg, fMP4), bật Vite, rồi chạy lab headless. Kết quả JSON ở `out-variant/`. Trên máy khác đặt `CHROME` nếu Chrome không ở đường dẫn mặc định.

## Tuỳ chọn đưa vào app

**Client Playback:**
- `VariantSwitchMode` = `dual-element` (mặc định) · `in-place-swap` · `single-buffer` (khi máy yếu hoặc đổi codec).
- Ngưỡng prefetch: nạp trước `Variant` mới khi còn `VariantPrefetchMs` phát (gợi ý: `3000`, lựa chọn UX) để đoạn đầu đã nằm trong cache.
- Mitigation khi máy không kham hai decoder: hạ xuống `in-place-swap`; nếu vẫn không được thì `single-buffer` và báo "đang đổi chất lượng" thay vì đứng hình im lặng.

**Server Stream:**
- `LayerSwitchMode` = `simulcast` (mặc định) · `renegotiate`.
- Mitigation khi SFU không giữ sẵn nhiều lớp: `renegotiate` và đi qua `Joining` với thời gian chờ có hạn ([`sync-policy.md`](../product/sync-policy.md) mục 10).

**Named constants đề xuất** (kèm nguồn là số đo ở trên):

| Tên | Giá trị | Lý do |
| --- | --- | --- |
| `VariantSwitchStallBudgetMs` | `100` | Đứng hình một frame ở 24 fps là 42 ms; cho phép tới ~2 frame trước khi coi là "thấy đứng hình", dưới trần spoil chung ~100 ms p99 tham khảo |
| `VariantPrefetchMs` | `3000` | Lựa chọn UX: đủ tải đoạn đầu của một `Variant` mới trên mạng trung bình trước khi người xem đổi |
| `VariantDualDecodeMaxHeight` | `1080` | Lựa chọn UX: trên 1080p hai decoder phần mềm dễ rớt frame; cao hơn thì dùng in-place-swap |

## Đề xuất

1. Client Playback đổi `Variant` bằng `dual-element` + prefetch; đổi phụ đề text tức thì; đổi track âm thanh bằng in-place-swap để không dựng hai decoder âm thanh.
2. Server Stream đổi lớp bằng simulcast; `renegotiate` chỉ khi đổi codec/nguồn.
3. Mọi lần đổi `Variant` không đụng tới playhead của phòng: người đổi vẫn bám anchor, nên `Skew` không tăng vì việc đổi chất lượng. Nếu vì đổi chất lượng mà người đó Lagging, để `Degrade then Skip` xử lý như người bình thường.
4. Ghi nhận số đo (thời gian đứng hình, lệch mốc) vào telemetry để biết khi nào mạng chậm hơn lab.

## Câu hỏi còn mở

- Đổi `Variant` khác HDR/SDR có cần tone-map và có làm mất frame lâu hơn không? (Thuộc `#52`, đã đo tone-map 4K HDR chậm hơn realtime.)
- Đổi track âm thanh surround ↔ stereo: Chrome có tái tạo `AudioContext` không, và có lệch vài chục ms không? (Chưa đo được vì lab chỉ có audio đơn giản.)
- Trên máy `Viewer` yếu thật (không phải headless trên máy dev), dual-element có rớt frame không? (Số trên máy dev không đại diện; thuộc `#68` nhiều máy thật.)

## Giới hạn và hướng mở rộng

- Media server WebRTC thật chưa chạy được ở lab này (thuộc `#70`), nên phần Server Stream đo bằng simulcast loopback giữa hai `PeerConnection` trong cùng trang, không qua SFU. Con số vì thế là cận dưới: qua SFU còn thêm một chặng mạng tới server.
- Không đo bằng người thật hay phần cứng đặc biệt; mọi số đều đo được bằng code trong repo.
- 24 fps là nội dung thử; phim có thể 23,976 hoặc 25 fps, độ phân giải frame đổi theo, nên ngưỡng tính theo ms chứ theo frame.

## Story tiếp theo

- Cài `VariantSwitchMode` + prefetch vào player thật khi MSE player (`#61`) xong.
- Cài `LayerSwitchMode` khi WebRTC sender/receiver (`#70`) xong.
- Đo lại trên nhiều máy thật trong `#68`.
