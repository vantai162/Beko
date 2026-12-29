# #71 — Các mức Opus stereo của Server Stream

## Câu hỏi

Server Stream (WebRTC/Opus) nên đặt những mức bitrate nào cho stereo để vừa giữ chất lượng nhạc/phim, vừa hạ được khi mạng xấu, và làm sao để Chrome/Edge không downmix về mono?

## Tóm tắt kết luận

Ba mức giảm dần, khai báo ở `media/internal/playout/opus_stereo.go`:

| Mức | Bitrate | Gói frame 20 ms | Nguồn |
| --- | --- | --- | --- |
| High | **256 kbit/s** | 640 B | Vùng 128–256 kbit/s cho Server Stream (`quality.md`), dưới trần MTU an toàn 1200 B |
| Medium | **128 kbit/s** | 320 B | "128 kb/s VBR gần như transparent", FB stereo sweet spot [S22][S32] |
| Low | **96 kbit/s** | 240 B | "Music Streaming" stereo 64–96 kbit/s [S32], mức cứu mạng yếu |

Bắt buộc `stereo=1` trong fmtp Opus của SDP (`OpusFmtpStereo`); nếu thiếu, libwebrtc decoder mặc định 1 kênh và downmix stereo về mono [S25][S29]. RTCP sender report và timestamp RTP vẫn dùng chung clock 48 kHz / 2 kênh [S22].

## Phương án và nguồn

- **Dải Opus**: 6–510 kbit/s, đổi được trong phiên [S21][S22]. Ở 510 kbit/s / 20 ms mỗi gói 1275 B, sát MTU Ethernet sau trừ header RTP/UDP/IP → không chọn làm mức cao nhất (`audio-quality-model.md` §3.1).
- **Mặc định libwebrtc**: 32 kbit/s × 2 kênh = 64 kbit/s stereo nếu không đặt `maxaveragebitrate` [S24]. Con số này thấp hơn sweet spot 64–128 kbit/s [S22], nên Beko phải đặt tường minh.
- **Stereo**: RFC 7587 `rtpmap` luôn `/48000/2`, stereo nằm trong bitstream; `stereo=1` là ưu tiên phía nhận lấy từ local description của chính trình duyệt [S25][S29]. Prototype #70 đã đặt `stereo=1` trong `media/cmd/pion-fanout/broadcaster.go`.
- **Không làm surround**: RFC 7587 RTP chỉ mono/stereo; `multiopus` không chuẩn, Chrome không quảng bá [S26][S27][M0] → thuộc #74 (đang bị block bởi #71).

## Số đo và cách tái hiện

Chưa đo M2/M3 trên bản Server Stream hoàn chỉnh (#5, #70, #72, #73 chưa xong). Các con số trên là nguồn tài liệu [S22][S24][S32] + biên MTU tính được; được kiểm bằng unit test `media/internal/playout/opus_stereo_test.go`:

- 3 mức nằm trong [6, 510] kbit/s, giảm dần, gói ≤ 1200 B;
- `OpusFmtpForStereo` chỉ chèn `stereo=1` khi local SDP chưa có.

Cách measurement M2/M3 khi có luồng thật: chạy 5 Viewer trên LAN + Slow-4G, đổi mức 256 → 128 → 96 kbit/s bằng `maxaveragebitrate`, đọc `getStats()` (`audioBytesReceived`, `decodedSamplesPerSecond`, `totalAudioEnergy`, số kênh giải mã) và đối chiếu cảm nhận nghe nhạc/stereo.

## Tuỳ chọn đưa vào app

`OpusStereoLevels` dùng làm thứ tự hạ của Degrade then Skip cho nhánh audio của Server Stream; `OpusFmtpForStereo` là hàm thuần để `rtc/` gọi trước `setLocalDescription` (không munging trùng nếu SDP đã có).

## Đề xuất

Giữ 3 mức này làm named constants; khi làm #72/#73 thì gắn `OpusFmtpForStereo` vào Pion PeerConnection và đo M2/M3 để xác nhận chất lượng stereo thực tế trước khi mở #74.

## Câu hỏi còn mở

- Trên Chrome/Edge desktop Windows, sau khi thêm `stereo=1`, `getStats()` có báo đúng 2 kênh trong mọi trường hợp không? [M0] từng ghi nhận vẫn cần tự kiểm.
- Mức 96 kbit/s có đủ cho nhạc/phim stereo khi có nền nhiều người nói không (cần M2/M3)?

## Story tiếp theo

#72 (media server ingest, mã hoá một lần, fan-out 5 Viewer), #73 (Server Stream cho Media File), rồi mở khoá #74 (surround).
