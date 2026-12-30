package playout

import (
	"strings"
	"testing"
)

func TestOpusStereoLevelsStayWithinRfc7587AndMtu(t *testing.T) {
	if err := ValidateOpusStereoLevels(); err != nil {
		t.Fatalf("mức Opus stereo không hợp lệ: %v", err)
	}
	if got := OpusRtpPayloadBytesMax(OpusStereoHighBitrateKbps); got != 640 {
		t.Fatalf("mức 256 kbit/s frame 20 ms phải là 640 B, có %d B", got)
	}
	if got := OpusRtpPayloadBytesMax(OpusStereoLowBitrateKbps); got != 240 {
		t.Fatalf("mức 96 kbit/s frame 20 ms phải là 240 B, có %d B", got)
	}
}

func TestOpusFmtpForcesStereoOnlyWhenBrowserLacksIt(t *testing.T) {
	// Chrome mặc định decode mono nếu local SDP không có stereo=1 [S25][S29].
	without := "a=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n"
	if got := OpusFmtpForStereo(without); got != OpusFmtpStereo || !strings.Contains(got, "stereo=1") {
		t.Fatalf("phải thêm stereo=1, có %q", got)
	}
	with := "a=fmtp:111 minptime=10;useinbandfec=1;stereo=1\r\n"
	if got := OpusFmtpForStereo(with); got != "" {
		t.Fatalf("đã có stereo=1 thì không munging lại, có %q", got)
	}
}
