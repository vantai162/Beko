# Giải phẫu SFU: LiveKit, Neko, Pion interceptors

Issue: [#28](https://github.com/vantai162/Beko/issues/28). Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md).

## Nguồn và phiên bản đã đọc

| Repo | Commit | Ngày | License | Phần đã đọc |
|---|---|---|---|---|
| `livekit/livekit` | [`a8a97d4`](https://github.com/livekit/livekit/tree/a8a97d4b0fa313c167163d8b036e019c3aeda76f) | 2026-12-11 | Apache-2.0; `pkg/sfu` có thêm phần MIT từ ion-sfu ([NOTICE](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/NOTICE#L1)) | `pkg/sfu`, `pkg/rtc/transport.go`, `config-sample.yaml` |
| `m1k1o/neko` | [`a678890`](https://github.com/m1k1o/neko/tree/a6788900099ace2695fdf8371198ee2b590f29b1) | 2026-12-10 | Apache-2.0 | `server/internal/webrtc`, `server/internal/capture`, `client/core/src/transport` |
| `pion/webrtc` | [`3ac6c79`](https://github.com/pion/webrtc/tree/3ac6c796a462100baacbfe84aa09379b2d2bd0a3) | 2026-12-10 | MIT | `interceptor.go`, `track_local_static.go`, `examples/` |
| `pion/interceptor` | [`82fda55`](https://github.com/pion/interceptor/tree/82fda559e19336350074dc4dc37077415d7347e3) | 2026-12-11 | MIT | `pkg/{report,nack,intervalpli,jitterbuffer,gcc,twcc,flexfec,pacing,ccfb}` |
| `pion/rtp` | [`b1c5abc`](https://github.com/pion/rtp/tree/b1c5abc1bf4fefea362a9b8f6802bb78dd17aa31) | 2026-12-11 | MIT | `abscapturetimeextension.go`, `playoutdelayextension.go` |

Mọi link code là permalink theo commit trên. Lấy lại đúng mã nguồn và in các con số được trích:
[`scripts/sfu-anatomy.sh`](scripts/sfu-anatomy.sh) (`docs/research/scripts/sfu-anatomy.sh <thư-mục>`).

Tham chiếu ngắn dùng trong bảng: **LK** = LiveKit, **NK** = Neko, **PW** = `pion/webrtc`, **PI** = `pion/interceptor`,
**PR** = `pion/rtp`.

---

## Câu hỏi

Media server của Beko cần những chức năng SFU nào (must/should/won't), học được gì từ LiveKit, Neko và hệ interceptors
của Pion? Kết quả mở khoá [#29](https://github.com/vantai162/Beko/issues/29) (ranh giới service),
[#70](https://github.com/vantai162/Beko/issues/70) (prototype fan-out) và
[#72](https://github.com/vantai162/Beko/issues/72) (story media server).

## Tóm tắt kết luận

- **Beko phần lớn không phải SFU, mà là "media server gửi một chiều".** Với Media File và Virtual Browser, server tự mã
  hoá rồi gửi RTP cho 4–5 Viewer. Không có publisher, nên phần lớn độ phức tạp của LiveKit (đổi layer simulcast, viết lại
  sequence number và timestamp, chuyển tiếp Sender Report của publisher) không áp dụng. Chỉ **Host Screen** (ưu tiên
  cuối) mới là SFU thật: trình duyệt của Host publish, server chuyển tiếp.
- **Phần quan trọng nhất cho Synchronized Playout là RTCP Sender Report (SR).** SR gắn timestamp RTP với giờ NTP của
  bên gửi ([RFC 3550 §6.4.1](https://www.rfc-editor.org/rfc/rfc3550#section-6.4.1)). Nếu giờ đó là **đồng hồ server
  đã đồng bộ với coordinator** và timestamp RTP suy ra từ **PTS của media**, Viewer biết được frame nào ứng với giờ server
  nào. Interceptor SR mặc định của Pion lấy giờ *lúc gói được ghi ra* chứ không phải giờ của media
  ([PI sender_stream.go#L38-L72](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/report/sender_stream.go#L38-L72)),
  nên Beko cần tự viết interceptor SR (nhỏ, vài chục dòng).
- **Variant mã hoá một lần, mỗi Viewer đăng ký một Variant**, như Neko chọn pipeline cho từng peer
  ([NK streamselector.go#L68-L158](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/capture/streamselector.go#L68-L158)).
  Không dùng simulcast từ trình duyệt cho Server Stream. Mọi Variant dùng chung trục timestamp RTP suy từ PTS, nên đổi
  Variant không làm lệch timeline. LiveKit phải dùng SR để căn các layer
  ([LK forwarder.go#L1891-L1919](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/forwarder.go#L1891-L1919));
  Beko không cần, vì tự sinh timestamp.
- **NACK là must, FEC là won't (cho giờ).** Media File chấp nhận độ trễ đầu-cuối lớn ([skew-targets](../product/skew-targets.md)),
  nên còn thời gian để gửi lại gói. Buffer NACK mặc định của Pion là 1024 gói; ở 20 Mbit/s nó chỉ phủ tối đa ~0,49 s.
  Cỡ buffer phải tính theo Quality Ceiling.
- **Không có jitter buffer phía server.** LiveKit không có ([LK buffer_base.go#L674-L690](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/buffer/buffer_base.go#L674-L690)
  lấy gói ra ngay). Jitter buffer của Pion là cho phía *nhận*. Chênh lệch mạng nằm sau server, nên cân bằng độ trễ phải làm
  ở Viewer (`jitterBufferTarget`, xem [drift-and-resync §3.4](drift-and-resync.md)).
- **Congestion control: TWCC + GCC là should, ở chế độ chỉ đo.** Ước lượng băng thông là đầu vào cho Auto và Degrade then
  Skip, nhưng **không tự đổi Variant của Viewer** nếu Viewer không chọn Auto. LiveKit và Neko đều tự hạ chất lượng
  ([LK config-sample.yaml#L132-L146](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/config-sample.yaml#L132-L146),
  [NK peer.go#L125-L336](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/peer.go#L125-L336));
  Beko không được làm vậy theo nguyên tắc "không ép Viewer lên hay xuống chất lượng".
- **Đề xuất: Pion + registry interceptor tự chọn** (phương án C bên dưới). Dùng thư viện Pion (MIT) làm dependency, chỉ
  bê *ý tưởng* từ LiveKit và Neko. Chưa có đoạn code nào cần copy nguyên văn.

## Bối cảnh: ba đường đi của media trong Server Stream

| Source | Ai mã hoá | Server làm gì | Có phải SFU? |
|---|---|---|---|
| Media File | Server (ffmpeg/GStreamer), mỗi Variant một lần | Đọc file, mã hoá, gói RTP, gửi tới từng Viewer | Không: một chiều, server là bên gửi |
| Virtual Browser | Server (capture + encoder), như Neko | Như trên, cộng nhận input từ Viewer | Không |
| Host Screen | Trình duyệt Host | Nhận RTP từ Host, chuyển tiếp cho Viewer | **Có** |

Pion có sẵn cả hai kiểu. Kiểu "server gửi": [`rtp-to-webrtc`](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/examples/rtp-to-webrtc/main.go#L37-L57)
(nhận RTP từ ffmpeg qua UDP rồi đưa vào `TrackLocalStaticRTP`), [`play-from-disk`](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/examples/play-from-disk/main.go#L89-L150).
Kiểu SFU: [`broadcast`](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/examples/broadcast/main.go#L94-L110).
Một `TrackLocalStaticRTP` ghi cho mọi peer trong một vòng lặp, mỗi peer được đổi SSRC và payload type riêng
([PW track_local_static.go#L195-L215](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/track_local_static.go#L195-L215)).
Đây chính là fan-out "mã hoá một lần" mà [#72](https://github.com/vantai162/Beko/issues/72) cần.

---

## Bảng must/should/won't

**Must** = cần cho bản đầu của Server Stream (Media File). **Should** = nên có, làm sau khi lõi chạy hoặc khi có số đo.
**Won't** = không làm, kèm lý do; mở lại nếu có số đo ngược lại.

| Chức năng | Beko | LiveKit | Neko | Pion | Lý do |
|---|---|---|---|---|---|
| Simulcast từ trình duyệt (Host Screen) | **Should**, chỉ khi làm Host Screen | Đổi layer ở keyframe [simulcast.go#L87-L141](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/videolayerselector/simulcast.go#L87-L141); căn timestamp giữa các layer bằng SR [forwarder.go#L1891-L1919](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/forwarder.go#L1891-L1919) | Không có | Đăng ký header `mid`/`rid`/`repair-rid` [interceptor.go#L252-L273](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/interceptor.go#L252-L273); ví dụ [simulcast/main.go#L128-L150](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/examples/simulcast/main.go#L128-L150) | [quality](../product/quality.md) đã chốt: Source live dùng simulcast, Host chọn số mức. Host Screen là Source ưu tiên cuối |
| Variant mã hoá phía server (Media File, Virtual Browser) | **Must** | Không áp dụng (LiveKit không mã hoá) | Nhiều pipeline, chọn theo peer [streamselector.go#L68-L158](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/capture/streamselector.go#L68-L158); đổi stream [track.go#L129-L158](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/track.go#L129-L158); chờ keyframe trước khi gửi [streamsink.go#L273-L296](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/capture/streamsink.go#L273-L296) | `TrackLocalStaticRTP` fan-out [track_local_static.go#L195-L215](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/track_local_static.go#L195-L215) | Đây là "simulcast phía server": mỗi Viewer một Variant, Variant mã hoá một lần (CONTEXT: Variant, Server Stream) |
| SVC (VP9/AV1, dependency descriptor) | **Won't** | Có [videolayerselector/](https://github.com/livekit/livekit/tree/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/videolayerselector) | Không | Không có selector | Variant do server mã hoá đã thay vai trò này; SVC tăng chi phí encoder và chỉ có lợi khi chuyển tiếp |
| Congestion control phía gửi: TWCC + GCC | **Should**, chế độ chỉ đo | Tự viết BWE (JitterPath) [send_side_bwe.go#L29-L52](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/bwe/sendsidebwe/send_side_bwe.go#L29-L52); GCC của Pion chỉ là tuỳ chọn [transport.go#L506-L528](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/rtc/transport.go#L506-L528); mặc định dùng REMB/RR, tự pause track [config-sample.yaml#L132-L146](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/config-sample.yaml#L132-L146) | GCC của Pion, tắt mặc định [manager.go#L239-L268](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/manager.go#L239-L268), [config/webrtc.go#L110-L166](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/config/webrtc.go#L110-L166); có chế độ `passive` (chỉ đo) | `gcc.NewSendSideBWE` [send_side_bwe.go#L114](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/gcc/send_side_bwe.go#L114) + `ConfigureTWCCHeaderExtensionSender` [interceptor.go#L171-L194](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/interceptor.go#L171-L194) | Cần ước lượng băng thông cho Auto ([quality](../product/quality.md)) và hiển thị "server đang dùng X/Y Mbit/s". Không tự đổi Variant ngoài Auto. Thuật toán: [draft-ietf-rmcat-gcc-02](https://datatracker.ietf.org/doc/html/draft-ietf-rmcat-gcc-02), [TWCC draft](https://datatracker.ietf.org/doc/html/draft-holmer-rmcat-transport-wide-cc-extensions-01) |
| Congestion feedback RFC 8888 (CCFB) | **Won't** (bây giờ) | Không dùng | Không dùng | Có [pkg/ccfb](https://github.com/pion/interceptor/tree/82fda559e19336350074dc4dc37077415d7347e3/pkg/ccfb), [interceptor.go#L231](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/interceptor.go#L231) | Cả LiveKit và Neko đều đi đường TWCC; chưa có lý do đổi ([RFC 8888](https://www.rfc-editor.org/rfc/rfc8888)) |
| Pacing | **Won't** (bây giờ), đo ở #70 | Mặc định `no-queue` (không giới hạn tốc độ) [config-sample.yaml#L139-L146](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/config-sample.yaml#L139-L146) | `NewNoOpPacer` [manager.go#L248](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/manager.go#L248) | Có [pacing/interceptor.go#L81](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/pacing/interceptor.go#L81) | Cả hai hệ thống tham khảo đều không pace. Keyframe lớn có thể gây burst; cần số đo mất gói trước khi thêm |
| NACK (gửi lại gói) | **Must** | Tự viết: mỗi gói gửi lại tối đa 3 lần, bỏ NACK lặp trong min(100 ms, 2×RTT) [sequencer.go#L28-L31](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/sequencer.go#L28-L31), [#L394](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/sequencer.go#L394), [downtrack.go#L2509](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/downtrack.go#L2509); giữ 500 gói video [config-sample.yaml#L176](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/config-sample.yaml#L176); giới hạn byte gửi lại [config-sample.yaml#L190-L200](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/config-sample.yaml#L190-L200) | Responder mặc định của Pion [manager.go#L268](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/manager.go#L268) | Responder, buffer 1024 gói [responder_interceptor.go#L30](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/nack/responder_interceptor.go#L30), cỡ phải là luỹ thừa của 2 [rtpbuffer.go#L28-L31](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/internal/rtpbuffer/rtpbuffer.go#L28-L31) | Media File có ngân sách độ trễ lớn nên gửi lại kịp. Cỡ buffer phải theo độ trễ mục tiêu, không theo con số của app hội thoại; xem mục Số đo ([RFC 4585 §6.2.1](https://www.rfc-editor.org/rfc/rfc4585#section-6.2.1)) |
| PLI / FIR (xin keyframe) | **Must** | Chuyển PLI về publisher, gửi một lần mỗi gói RTCP [downtrack.go#L2116-L2156](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/downtrack.go#L2116-L2156); throttle 500 ms [buffer_base.go#L274](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/buffer/buffer_base.go#L274), [config-sample.yaml#L182-L186](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/config-sample.yaml#L182-L186) | Không xử lý PLI từ Viewer; chỉ phát keyframe khi có người mới [streamsink.go#L273-L296](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/capture/streamsink.go#L273-L296); PLI định kỳ 3 s cho luồng webcam vào [manager.go#L48-L49](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/manager.go#L48-L49) | `intervalpli` 3 s cho phía nhận [generator_interceptor.go#L52](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/intervalpli/generator_interceptor.go#L52) | Joining và đổi Variant cần keyframe. Variant dùng chung cho nhiều Viewer nên mỗi keyframe tốn băng thông của cả nhóm → throttle. **Encoder phải nhận lệnh keyframe**: Neko gửi event `force-key-unit` của GStreamer [gst.c#L216](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/pkg/gst/gst.c#L216); ffmpeg CLI chỉ đặt keyframe theo lịch (`-force_key_frames`, [docs](https://ffmpeg.org/ffmpeg.html#Advanced-Video-options)). Ảnh hưởng chọn encoder ở #72 ([RFC 4585 §6.3.1](https://www.rfc-editor.org/rfc/rfc4585#section-6.3.1)) |
| FEC video (FlexFEC) | **Won't** (bây giờ) | Có, tắt mặc định [config-sample.yaml#L150-L166](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/config-sample.yaml#L150-L166), [downtrack_fec.go#L31](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/downtrack_fec.go#L31) | Không | `ConfigureFlexFEC03` [interceptor.go#L275](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/interceptor.go#L275), encoder [encoder_interceptor.go#L37](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/flexfec/encoder_interceptor.go#L37) | FEC đổi băng thông lấy độ trễ thấp; Beko có độ trễ dư cho NACK. LiveKit cũng tắt mặc định. Mở lại nếu #70 đo thấy NACK không đủ ([RFC 8627](https://www.rfc-editor.org/rfc/rfc8627)) |
| RED cho âm thanh (Opus) | **Won't** (bây giờ) | Có [redprimaryreceiver.go#L32](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/redprimaryreceiver.go#L32) | Không | Không có interceptor riêng | Cùng lý do với FEC ([RFC 2198](https://www.rfc-editor.org/rfc/rfc2198)) |
| Jitter buffer phía server | **Won't** | Không có: buffer chỉ giữ gói cho NACK, lấy ra ngay [buffer_base.go#L392-L407](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/buffer/buffer_base.go#L392-L407), [#L674-L690](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/buffer/buffer_base.go#L674-L690) | Không có | Có, cho phía nhận, mặc định chờ 50 gói [receiver_interceptor.go#L42-L58](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/jitterbuffer/receiver_interceptor.go#L42-L58), [jitter_buffer.go#L99](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/jitterbuffer/jitter_buffer.go#L99) | Chênh lệch mạng tới từng Viewer xảy ra *sau* server; buffer ở server không cân bằng được. Cân bằng ở Viewer ([drift-and-resync §3.4](drift-and-resync.md)). Chỉ cần nếu server phải giải mã luồng Host Screen |
| RTCP Sender Report | **Must**, tự viết | Viết lại SR: theo giờ publisher hoặc giờ SFU [rtpstats_sender.go#L865-L892](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/rtpstats/rtpstats_sender.go#L865-L892); gửi 3 s một lần [participant.go#L3123](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/rtc/participant.go#L3123); xử lý SR qua pause/đổi layer [forwarder.go#L821-L873](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/forwarder.go#L821-L873) | SR mặc định của Pion [manager.go#L268](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/manager.go#L268) | 1 s một lần, đồng hồ thay được [sender_interceptor.go#L27-L28](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/report/sender_interceptor.go#L27-L28), [sender_option.go#L42-L49](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/report/sender_option.go#L42-L49); nhưng ánh xạ RTP→NTP lấy theo **lúc ghi gói** [sender_stream.go#L38-L72](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/report/sender_stream.go#L38-L72) | SR là chỗ duy nhất theo chuẩn để Viewer đổi timestamp RTP ra giờ của bên gửi ([RFC 3550 §6.4.1](https://www.rfc-editor.org/rfc/rfc3550#section-6.4.1)); `estimatedPlayoutTimestamp` được định nghĩa từ ánh xạ này ([webrtc-stats](https://w3c.github.io/webrtc-stats/#dom-rtcinboundrtpstreamstats-estimatedplayouttimestamp)). Beko cần NTP = đồng hồ server đã sync, RTP = PTS của media, không phụ thuộc lúc gói ra khỏi socket |
| `abs-capture-time` | **Should**, sau khi #70 xác nhận Chrome đọc được | Negotiate cho audio và video [config.go#L155-L174](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/rtc/config.go#L155-L174); giữ nguyên hoặc viết lại theo đồng hồ SFU [downtrack.go#L1166-L1198](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/downtrack.go#L1166-L1198) | Không có | Kiểu dữ liệu sẵn [abscapturetimeextension.go#L12-L33](https://github.com/pion/rtp/blob/b1c5abc1bf4fefea362a9b8f6802bb78dd17aa31/abscapturetimeextension.go#L12-L33), [#L117](https://github.com/pion/rtp/blob/b1c5abc1bf4fefea362a9b8f6802bb78dd17aa31/abscapturetimeextension.go#L117) | Gắn giờ NTP vào từng gói, không cần chờ SR ([spec libwebrtc](https://webrtc.googlesource.com/src/+/refs/heads/main/docs/native-code/rtp-hdrext/abs-capture-time/README.md)). Có ích cho đo Skew ([#19](https://github.com/vantai162/Beko/issues/19)) nếu Chrome đưa ra JS; chưa xác nhận, xem Câu hỏi còn mở |
| `playout-delay` (ngoài danh sách của issue, liên quan trực tiếp) | **Should**, quyết ở [#5](https://github.com/vantai162/Beko/issues/5) | Theo từng subscriber, `jitter × 10`, đổi tối đa 80 ms/s [playoutdelay.go#L28-L34](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/playoutdelay.go#L28-L34); min/max 100/2000 ms [config-sample.yaml#L289-L295](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/config-sample.yaml#L289-L295) | Client đặt `jitterBufferTarget = 0` [webrtc.ts#L169](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/client/core/src/transport/webrtc.ts#L169) | Kiểu dữ liệu sẵn [playoutdelayextension.go#L12](https://github.com/pion/rtp/blob/b1c5abc1bf4fefea362a9b8f6802bb78dd17aa31/playoutdelayextension.go#L12) | Một trong hai đòn bẩy chỉnh độ trễ của Viewer (phương án D trong [drift-and-resync](drift-and-resync.md)) |
| Recording | **Won't** | Tách thành service riêng (`livekit/egress`), server chỉ gọi RPC [egress.go#L85](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/service/egress.go#L85) | Đẩy RTMP qua GStreamer [broadcast.go#L43](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/capture/broadcast.go#L43) | Ví dụ ghi file [save-to-disk/main.go#L122-L126](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/examples/save-to-disk/main.go#L122-L126) | Không có trong lời hứa sản phẩm ([overview](../product/overview.md)); Media File đã nằm trên đĩa. Lab đo Skew ghi log số, không ghi media |
| Data channel | **Should**, chỉ cho Virtual Browser; kênh cho sync quyết ở [#29](https://github.com/vantai162/Beko/issues/29) | Ba kênh negotiated: reliable, lossy (`maxRetransmits=0`), data track [transportmanager.go#L458-L489](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/rtc/transportmanager.go#L458-L489) | Một kênh reliable mặc định cho con trỏ và input [manager.go#L353](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/manager.go#L353) | `DataChannelInit` đủ ordered/maxRetransmits/maxPacketLifeTime [datachannel.go#L104-L106](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/datachannel.go#L104-L106) | Virtual Browser cần input độ trễ thấp ([#84](https://github.com/vantai162/Beko/issues/84)). Lệnh playhead và clock sync đi qua coordinator (SignalR) hay data channel tới media server là câu hỏi ranh giới của #29 |

---

## Phương án

### A. Bê `pkg/sfu` của LiveKit

- **Pros**: đầy đủ nhất, đã chạy production; xử lý sẵn những ca khó (SR qua pause, căn layer, giới hạn byte gửi lại,
  BWE riêng).
- **Cons**: lớn: riêng `forwarder.go`, `downtrack.go`, `streamallocator.go` là 7054 dòng (xem Số đo). Phụ thuộc
  `livekit/protocol` và `mediatransportutil`. Gần như toàn bộ là logic chuyển tiếp từ publisher, mà Media File không có
  publisher. Mục tiêu khác Beko: chống giật cho từng người, không cân bằng độ trễ
  ([drift-and-resync §3.4](drift-and-resync.md)). [`AGENTS.md`](../../AGENTS.md) ghi rõ không dùng LiveKit làm thành
  phần; bê nguyên gói gần như là vậy.

### B. Pion trần với `RegisterDefaultInterceptors` (kiểu Neko)

Mặc định gồm NACK (generator + responder), RTCP report, header simulcast, stats, TWCC feedback cho phía nhận
([PW interceptor.go#L33-L74](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/interceptor.go#L33-L74)).
Neko thêm GCC khi bật estimator ([NK manager.go#L239-L268](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/webrtc/manager.go#L239-L268)).

- **Pros**: ít code nhất; chạy được ngay cho [#70](https://github.com/vantai162/Beko/issues/70).
- **Cons**: SR lấy giờ lúc ghi gói, không phải giờ của media. Buffer NACK 1024 gói ngắn khi bitrate cao. Không có đường
  từ PLI tới encoder.

### C. Pion với registry tự chọn (đề xuất)

Lấy đúng những interceptor Beko cần, thay interceptor SR bằng bản tự viết:

1. NACK responder, cỡ buffer tính từ Quality Ceiling (`nack.ResponderSize`).
2. RTCP receiver report của Pion (lấy RTT, tỉ lệ mất gói của từng Viewer).
3. **Interceptor SR của Beko**: NTP = đồng hồ server (cùng nguồn với clock sync của coordinator), RTP = timestamp suy từ
   PTS. Đồng hồ là tham số `now()`, đúng quy tắc trong `AGENTS.md`.
4. TWCC header extension + GCC ở chế độ chỉ đo (như `passive` của Neko). Kết quả cho Auto và cho UI.
5. Phía app: "phòng chờ keyframe" cho Joining và đổi Variant (ý tưởng từ Neko `streamsink`), PLI throttle.
6. Sau khi #70 xác nhận: header `abs-capture-time`, và `playout-delay` nếu #5 chọn phương án D.

- **Pros**: nhỏ, hiểu được hết; thời gian là đầu vào nên test được; đúng mục tiêu "độ trễ bằng nhau".
- **Cons**: phải tự viết và test interceptor SR; tự chịu các ca khó mà LiveKit đã gặp (ví dụ SR khi pause, xem ghi chú
  ở [LK forwarder.go#L821-L873](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/forwarder.go#L821-L873)).
  Host Screen về sau vẫn cần logic chuyển tiếp simulcast.

### So sánh

| | A. Bê LiveKit | B. Pion mặc định | C. Pion tự chọn |
|---|---|---|---|
| Lượng code phải hiểu | Lớn nhất | Nhỏ nhất | Nhỏ |
| SR theo đồng hồ server và PTS | Có tuỳ chọn (không passthrough) nhưng gắn với publisher | Không | **Có** |
| Hợp Media File (không publisher) | Kém | Tốt | Tốt |
| Hợp Host Screen | Tốt nhất | Kém | Trung bình (thêm sau) |
| Test với đồng hồ cố định | Khó | Được một phần (`SenderNow`) | **Được** |

---

## Số đo

Issue này đọc code, không đo hệ thống chạy thật. Các con số trong tài liệu là **hằng số trích từ code** (link ở trên)
hoặc **suy ra** từ chúng. Tái hiện tất cả bằng:

```bash
docs/research/scripts/sfu-anatomy.sh /tmp/sfu-src 5 10 20 40
```

Script lấy đúng 5 commit ở đầu file, in `wc -l` của các file đã nhắc, `grep` các hằng số, rồi tính bảng dưới. Chạy lại
không tải lại nếu đã đúng commit. Môi trường đã chạy: Linux, bash, git, awk; một lần chạy, kết quả là tất định.

**Cỡ code** (`wc -l`): LiveKit `forwarder.go` 2641, `downtrack.go` 2939, `streamallocator.go` 1474, `simulcast.go` 161,
`sequencer.go` 515. Neko `track.go` 222, `peer.go` 545, `streamsink.go` 526, `streamselector.go` 205.

**Cận trên cửa sổ NACK** (*suy ra*). Pion đóng gói RTP tối đa 1200 byte
([PW constants.go#L43](https://github.com/pion/webrtc/blob/3ac6c796a462100baacbfe84aa09379b2d2bd0a3/constants.go#L43)).
Buffer N gói giữ được tối đa `N × 1200 × 8 / bitrate` giây; gói thật nhỏ hơn 1200 byte nên cửa sổ thật ngắn hơn.

| Bitrate video | 1024 gói (mặc định Pion) | 4096 gói |
|---|---|---|
| 5 Mbit/s | 1,97 s | 7,86 s |
| 10 Mbit/s | 0,98 s | 3,93 s |
| 20 Mbit/s | 0,49 s | 1,97 s |
| 40 Mbit/s | 0,25 s | 0,98 s |

Bitrate trong bảng là tham số ví dụ, không phải bitrate của Variant nào. Gói bị NACK sau khi đã ra khỏi buffer thì không
gửi lại được, Viewer phải chờ keyframe.

**Chưa đo, chuyển sang [#70](https://github.com/vantai162/Beko/issues/70)**: sai số ánh xạ RTP→giờ server của SR kiểu Pion
so với SR theo PTS; Chrome có đưa `abs-capture-time` ra JS không; tỉ lệ hồi phục bằng NACK khi mất gói (giả lập bằng
`tc netem` trong container); burst khi gửi keyframe có gây mất gói không (quyết pacing).

## Tuỳ chọn đưa vào app

Theo nguyên tắc "research → configurable". Mặc định in đậm.

| Tuỳ chọn | Mức | Ai đặt | Trade-off | Mitigation khi không kham nổi |
|---|---|---|---|---|
| Variant của Viewer | **Auto** / từng Variant trong Quality Ceiling | Viewer | Auto dùng ước lượng GCC; chọn tay thì có thể giật nếu mạng yếu | Degrade then Skip (nếu Viewer cho phép) |
| Ước lượng băng thông | tắt / **chỉ đo** / đo và áp cho Auto | Instance (env) | Đo tốn ít CPU; tắt thì Auto mất đầu vào | Tắt trên máy chủ yếu |
| Cửa sổ NACK | **tính từ Quality Ceiling** / ghi đè | Instance (env) | Cửa sổ dài tốn RAM (`N × 1200` byte mỗi track mỗi Viewer) | Giảm cửa sổ |
| FEC (FlexFEC video, RED audio) | **tắt** / bật | Instance (env), sau #70 | Tốn băng thông upload của server, đổi lại ít phải gửi lại | Tắt |
| Chu kỳ SR | **1 s** / ghi đè | Instance (env) | SR dày giúp Viewer bắt kịp thay đổi nhanh hơn; chi phí rất nhỏ | không cần |
| `abs-capture-time` | **tắt** cho tới khi #70 xác nhận / bật | Instance | Thêm 8 hoặc 16 byte dữ liệu mỗi gói có extension ([spec](https://webrtc.googlesource.com/src/+/refs/heads/main/docs/native-code/rtp-hdrext/abs-capture-time/README.md)) | Tắt |
| Đòn bẩy độ trễ của Viewer | `jitterBufferTarget` (client) / `playout-delay` (server) | Quyết ở #5 | Xem [drift-and-resync](drift-and-resync.md) | |

Không tuỳ chọn nào ở đây cho phép Host hay server ép Viewer đổi Variant, theo nguyên tắc thường trực.

## Đề xuất

**Phương án C.** Lý do:

1. Media File và Virtual Browser không có publisher; phần lớn LiveKit giải bài chuyển tiếp mà Beko không có.
2. SR là điểm nối giữa media và đồng hồ chung, là lõi của Synchronized Playout. Phải do Beko kiểm soát và test được với
   đồng hồ giả. Interceptor mặc định của Pion không đáp ứng.
3. Pion (MIT) dùng làm dependency, không phải copy; LiveKit và Neko (Apache-2.0) chỉ bê ý tưởng. Tránh được nghĩa vụ
   license khi copy code (xem dưới).

**Named constant đề xuất** (đặt trong `media/` khi dựng, theo `AGENTS.md`):

| Tên | Giá trị | Nguồn |
|---|---|---|
| `SenderReportInterval` | 1 s | Mặc định Pion [sender_interceptor.go#L27](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/pkg/report/sender_interceptor.go#L27); LiveKit dùng 3 s [participant.go#L3123](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/rtc/participant.go#L3123). Chọn mức dày hơn vì SR là đầu vào sync; xem lại sau #70 |
| `NackWindow` | 2 s | *Lựa chọn*: lớn hơn trần `jitterBufferTarget` thường dùng của Chrome để còn thời gian gửi lại; xem lại khi #5 chọn độ trễ mục tiêu |
| `NackResponderSize` | luỹ thừa của 2 nhỏ nhất ≥ `ceilingBitrate × NackWindow / (8 × 1200)`, tối đa 32768 | Suy ra (mục Số đo); giới hạn `uint16` và luỹ thừa 2 của [rtpbuffer.go#L28-L31](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/internal/rtpbuffer/rtpbuffer.go#L28-L31) |
| `KeyframeRequestThrottle` | 500 ms | LiveKit [buffer_base.go#L274](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/buffer/buffer_base.go#L274); đo lại ở #70 |
| `GccInitialBitrate` | 1 Mbit/s | Cả LiveKit [transport.go#L512](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/rtc/transport.go#L512) và Neko [config/webrtc.go#L127](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/config/webrtc.go#L127) |
| Ngưỡng Auto (ổn định 12 s, không ổn 6 s, chênh 15 %) | như Neko | [config/webrtc.go#L132-L166](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/server/internal/config/webrtc.go#L132-L166); điểm xuất phát, [#68](https://github.com/vantai162/Beko/issues/68) chốt |

### License

| Nguồn | License | Nghĩa vụ khi copy code | Beko định dùng thế nào |
|---|---|---|---|
| `pion/*` | MIT ([LICENSE](https://github.com/pion/interceptor/blob/82fda559e19336350074dc4dc37077415d7347e3/LICENSE)) | Giữ copyright và permission notice | **Dependency Go module**, không copy |
| LiveKit | Apache-2.0 ([LICENSE](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/LICENSE)); `pkg/sfu` có phần MIT từ ion-sfu ([NOTICE](https://github.com/livekit/livekit/blob/a8a97d4b0fa313c167163d8b036e019c3aeda76f/pkg/sfu/NOTICE)) | Giữ header license, kèm bản Apache-2.0, ghi rõ file đã sửa, giữ NOTICE ([Apache-2.0 §4](https://www.apache.org/licenses/LICENSE-2.0#redistribution)) | Chỉ ý tưởng: căn timestamp layer bằng SR, bộ điều khiển `playout-delay` đổi tối đa 80 ms/s, giới hạn byte gửi lại. **Không copy** |
| Neko | Apache-2.0 ([LICENSE](https://github.com/m1k1o/neko/blob/a6788900099ace2695fdf8371198ee2b590f29b1/LICENSE)) | Như trên | Chỉ ý tưởng: phòng chờ keyframe, chọn pipeline theo peer, ngưỡng estimator. **Không copy** |

Nếu sau này copy một đoạn cụ thể (ứng viên: `getRefLayerRTPTimestamp` của LiveKit khi làm Host Screen), giữ header gốc,
ghi "modified by Beko" và thêm vào một file `THIRD_PARTY_NOTICES` ở gốc repo trong cùng PR.

### ADR và `docs/scenarios.md`

- Không có ADR ở issue này. Dùng Go + Pion đã là quyết định nền tảng ([overview](../product/overview.md)). Quyết định khó
  đảo ngược tiếp theo (SR theo đồng hồ server và PTS là contract giữa media server và web client) thuộc ranh giới service,
  sẽ ghi ADR ở [#29](https://github.com/vantai162/Beko/issues/29).
- Không cập nhật `docs/scenarios.md`: issue này không phải cơ chế cho một cặp (Delivery Mode, Source). Mục tiêu Skew cho
  (Server Stream, Media File) do [#5](https://github.com/vantai162/Beko/issues/5) đề xuất.

## Câu hỏi còn mở

Mỗi câu kèm mặc định đang dùng; không chặn việc khác.

1. **Chrome có đưa `abs-capture-time` ra JS không** (`RTCRtpSynchronizationSource.captureTimestamp` trong
   [webrtc-extensions](https://w3c.github.io/webrtc-extensions/)), và có cần
   negotiate gì thêm? Mặc định: tắt, dựa vào SR. Kiểm ở #70 bằng `getSynchronizationSources()`.
2. **Encoder nào nhận lệnh keyframe khi đang chạy?** GStreamer có event `force-key-unit` (Neko dùng); ffmpeg CLI chỉ đặt keyframe theo lịch, chưa tìm thấy cách xin keyframe khi đang chạy. Mặc định: GOP cố
   định ngắn + PLI throttle; #72 chọn encoder.
3. **Pacing có cần không?** Mặc định: không, như LiveKit và Neko; #70 đo mất gói khi gửi keyframe.
4. **Kênh cho lệnh playhead và clock sync**: SignalR qua coordinator hay data channel tới media server? Quyết ở #29.
5. **Chrome có negotiate FlexFEC-03 với server Pion không?** Chỉ cần nếu #70 cho thấy NACK không đủ.
6. **License của chính Beko** chưa có file `LICENSE` ở gốc repo. Không ảnh hưởng tới phương án C (chỉ dùng dependency
   MIT), nhưng cần trước khi copy code Apache-2.0. Mặc định: không copy code.

## Story tiếp theo

- [#70](https://github.com/vantai162/Beko/issues/70) Prototype Pion fan-out tới 5 tab: thêm các phép đo ở mục Số đo
  ("Chưa đo") và câu hỏi 1, 3, 5.
- [#72](https://github.com/vantai162/Beko/issues/72) Media server: ingest, mã hoá một lần, fan-out: dùng các dòng Must
  làm acceptance criteria; câu hỏi 2.
- [#29](https://github.com/vantai162/Beko/issues/29) Ranh giới service: contract SR (NTP = đồng hồ server, RTP = PTS),
  câu hỏi 4.
- [#5](https://github.com/vantai162/Beko/issues/5) Synchronized Playout cho Server Stream: chọn `jitterBufferTarget` hay
  `playout-delay`.
- [#84](https://github.com/vantai162/Beko/issues/84) Virtual Browser: data channel cho input, keyframe theo yêu cầu.
- Story Host Screen (chưa có số): chuyển tiếp simulcast, tham khảo LiveKit `simulcast.go` và `getRefLayerRTPTimestamp`.
