// Package rtc (#72): ingest Media File đã mã hoá sẵn thành từng Variant, rồi fan-out một lần cho mọi Viewer.
// Mọi con số ngưỡng ở đây có nguồn ở docs/research/sfu-anatomy.md, docs/research/opus-stereo-levels.md và RFC.
package rtc

import (
	"errors"
	"math"
	"strings"

	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"

	"github.com/vantai162/Beko/media/internal/playout"
)

const (
	// VideoClockRate chuẩn RTP H.264 (RFC 6184); AudioClockRate chuẩn RTP Opus (RFC 7587).
	VideoClockRate = 90000
	AudioClockRate = playout.OpusClockRateHz

	// RTPMTU theo hằng số đóng gói của Pion (docs/research/sfu-anatomy.md); nhỏ hơn MTU Ethernet 1500 B.
	RTPMTU = 1200

	// MaxViewers là quy mô phòng Beko (overview.md: nhóm 4–5 người), dư một chỗ cho Host/thêm bạn.
	MaxViewers = 5

	// H264Fmtp giữ cấu hình Baseline đã kiểm trong #70 để mọi Viewer Chrome/Edge giải mã được.
	H264Fmtp = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"

	// ABS_CAPTURE_TIME_URI theo libwebrtc rtp-hdrext/abs-capture-time (#28, #5).
	AbsCaptureTimeURI = "http://www.webrtc.org/experiments/rtp-hdrext/abs-capture-time"

	// SenderReportInterval theo docs/research/sfu-anatomy.md (Phương án C: SR ánh xạ RTP↔NTP từ PTS).
	SenderReportIntervalMS = 1000
	// Gửi SR đầu tiên sớm để Viewer có ánh xạ RTP↔NTP ngay từ đầu phát.
	FirstSenderReportDelayMS = 200
	// NackResponderSizeDefault theo docs/research/sfu-anatomy.md: 4096 gói (~2 s ở 20 Mbit/s).
	NackResponderSizeDefault = 4096
	// KeyframeIntervalFrames: số frame giữa hai IDR (lựa chọn UX: 1 s ở 30 fps, đổi layer không chờ lâu;
	// docs/research/variant-switching.md đo dual-decode trên 1080p và GOP ngắn để đổi mức nhanh).
	KeyframeIntervalFrames = 30
	// DefaultStreamFps là tần suất phát mặc định khi phát lại file Variant đã mã hoá sẵn (lựa chọn UX: 30 fps).
	DefaultStreamFps = 30

	// ntpEpochOffsetSeconds là số giây giữa 1900-01-01 và 1970-01-01 (RFC 5905 §6).
	ntpEpochOffsetSeconds = 2208988800
)

// MediaClock ánh xạ tuyến tính giữa mốc wall-clock của server và timestamp RTP (playout/).
type MediaClock struct {
	BaseWall  int64 // UTC epoch milliseconds
	BaseRTP   uint32
	ClockRate uint32
}

// RTPAt đổi thời điểm wall-clock (UTC epoch ms) sang RTP timestamp.
func (c MediaClock) RTPAt(wallMs int64) uint32 {
	ticks := int64(math.Round(float64(wallMs-c.BaseWall) * float64(c.ClockRate) / 1000.0))
	return uint32(int64(c.BaseRTP) + ticks)
}

// WallAt đổi RTP timestamp về wall-clock (UTC epoch ms), hỗ trợ wrap-around 32-bit theo nửa vòng gần nhất.
func (c MediaClock) WallAt(rtpTS uint32) int64 {
	diff := int32(rtpTS - c.BaseRTP)
	return c.BaseWall + (int64(diff) * 1000) / int64(c.ClockRate)
}

// NTPAt đổi wall-clock (UTC epoch ms) sang NTP 64-bit (RFC 5905 §6).
func NTPAt(wallMs int64) uint64 {
	sec := uint64(wallMs/1000 + ntpEpochOffsetSeconds)
	frac := uint64(math.Round(float64(wallMs%1000) * (float64(uint64(1)<<32) / 1000.0)))
	if frac >= (1 << 32) {
		sec++
		frac = 0
	}
	return (sec << 32) | (frac & 0xffffffff)
}

// Layer là một mức video đã mã hoá một lần; height=0 là bản gốc (Direct Play/Remux, không hạ).
type Layer struct {
	ID          string
	Height      int
	MaxFps      int
	BitrateKbps int
	KeyframeStep int // số frame giữa hai keyframe; dùng để đổi layer an toàn
}

// VariantLayerInfos chọn layer cao nhất không vượt trần của Viewer (không ép lên hay xuống).
// Layers được truyền theo thứ tự cao → thấp; mức 0 nghĩa là không giới hạn.
func VariantLayerInfos(infos []LayerInfo, maxHeight, maxFps int) (LayerInfo, error) {
	if len(infos) == 0 {
		return LayerInfo{}, errors.New("không có Variant nào để fan-out")
	}
	best := infos[len(infos)-1]
	for _, info := range infos {
		if (maxHeight <= 0 || info.Height == 0 || info.Height <= maxHeight) &&
			(maxFps <= 0 || info.MaxFps == 0 || info.MaxFps <= maxFps) {
			best = info
			break // danh sách đã xếp cao → thấp: mức đầu tiên khớp là mức tốt nhất
		}
	}
	return best, nil
}

// H264Payloader đóng gói một frame thành các gói RTP ≤ RTPMTU, đánh dấu marker ở gói cuối.
// Mã hoá một lần ở server, mỗi PeerConnection nhận cùng payload này (không encode lại theo Viewer).
func H264Payloader(payload []byte, rtpTS uint32, seq uint16) []*rtp.Packet {
	payloader := &codecs.H264Payloader{}
	chunks := payloader.Payload(RTPMTU, payload)
	if len(chunks) == 0 {
		return nil
	}
	out := make([]*rtp.Packet, 0, len(chunks))
	for i, p := range chunks {
		out = append(out, &rtp.Packet{
			Header:  rtp.Header{Version: 2, PayloadType: 96, SequenceNumber: seq + uint16(i), Timestamp: rtpTS, Marker: i == len(chunks)-1},
			Payload: p,
		})
	}
	return out
}

// OpusStereoTrack trả capability Opus stereo đúng #71: bắt buộc stereo=1, clock 48 kHz, 2 kênh.
func OpusStereoTrack() webrtc.RTPCodecCapability {
	return webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeOpus,
		ClockRate:   AudioClockRate,
		Channels:    playout.OpusChannelsStereo,
		SDPFmtpLine: playout.OpusFmtpStereo,
	}
}

// H264VideoTrack trả capability video dùng chung cho mọi layer.
func H264VideoTrack() webrtc.RTPCodecCapability {
	return webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeH264,
		ClockRate:   VideoClockRate,
		SDPFmtpLine: H264Fmtp,
	}
}

// SdpRequestsStereo kiểm tra local/remote SDP có stereo=1 cho Opus chưa (bẫy mono của Chrome, #71 [S25][S29]).
func SdpRequestsStereo(sdp string) bool {
	for _, line := range strings.Split(sdp, "\n") {
		if strings.Contains(line, "a=fmtp:") && strings.Contains(strings.ToLower(line), "opus") ||
			strings.HasPrefix(strings.TrimSpace(line), "a=fmtp:") {
			if strings.Contains(strings.ToLower(line), "stereo=1") {
				return true
			}
		}
	}
	return false
}
