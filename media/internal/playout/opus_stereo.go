package playout

import (
	"fmt"
	"strings"
)

// Các mức Opus stereo cho Server Stream (#71, docs/research/audio-quality-model.md §3).
// Nguồn: RFC 7587 [S21][S22] (6–510 kbit/s, FB stereo music sweet spot 64–128 kbit/s),
// libwebrtc mặc định 32 kbit/s/kênh = 64 kbit/s stereo [S24],
// Xiph "Music Streaming" 64–96 / "Music Storage" 96–128 kbit/s [S32].
// Giới hạn gói RTP: 510 kbit/s ở frame 20 ms = 1275 B, sát MTU Ethernet (audio-quality-model.md §3.1),
// nên trần Beko chọn 256 kbit/s = 640 B, có biên an toàn.
const (
	OpusStereoLowBitrateKbps    = 96  // FB stereo music, mức tiết kiệm cho mạng yếu [S22][S32]
	OpusStereoMediumBitrateKbps = 128 // "128 kb/s VBR gần như transparent" [S32], sweet spot [S22]
	OpusStereoHighBitrateKbps   = 256 // Vùng 128–256 kbit/s chất lượng cao cho Server Stream (quality.md §87)

	OpusFrameDurationMs = 20 // frame Opus chuẩn WebRTC [S22]
	OpusClockRateHz     = 48000
	OpusChannelsStereo  = 2
	OpusFmtpStereo      = "minptime=10;useinbandfec=1;stereo=1"
)

// OpusStereoLevels là 3 mức Viewer/Auto có thể hạ dần khi mạng xấu (Degrade then Skip).
var OpusStereoLevels = []int{OpusStereoHighBitrateKbps, OpusStereoMediumBitrateKbps, OpusStereoLowBitrateKbps}

// OpusRtpPayloadBytesMax tính số byte tối đa của một gói Opus ở mức bitrate đã cho, frame 20 ms.
// Dùng để kiểm tra không vượt MTU an toàn (1200 B) trước khi gửi qua Pion.
func OpusRtpPayloadBytesMax(bitrateKbps int) int {
	return bitrateKbps * 1000 * OpusFrameDurationMs / (8 * 1000)
}

// OpusFmtpForStereo trả fmtp bắt buộc để Chrome/Edge giải mã stereo thay vì downmix mono.
// RFC 7587: rtpmap luôn /48000/2; stereo=1 là ưu tiên của bên nhận, lấy từ local description [S25][S29].
func OpusFmtpForStereo(sdp string) string {
	if !strings.Contains(sdp, "stereo=1") {
		return OpusFmtpStereo
	}
	return ""
}

// ValidateOpusStereoLevels kiểm tra 3 mức tăng dần, nằm trong [6, 510] kbit/s và gói không vượt 1200 B.
func ValidateOpusStereoLevels() error {
	if len(OpusStereoLevels) != 3 {
		return fmt.Errorf("cần đúng 3 mức Opus stereo, có %d", len(OpusStereoLevels))
	}
	for i, kbps := range OpusStereoLevels {
		if kbps < 6 || kbps > 510 {
			return fmt.Errorf("mức Opus %d kbit/s ngoài dải RFC 7587 [6, 510]", kbps)
		}
		if OpusRtpPayloadBytesMax(kbps) > 1200 {
			return fmt.Errorf("mức Opus %d kbit/s vượt MTU an toàn 1200 B", kbps)
		}
		if i > 0 && kbps >= OpusStereoLevels[i-1] {
			return fmt.Errorf("mức Opus phải giảm dần: %v", OpusStereoLevels)
		}
	}
	return nil
}
