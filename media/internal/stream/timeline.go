package stream

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"

	"github.com/vantai162/Beko/media/internal/analysis"
	"github.com/vantai162/Beko/media/internal/encode"
)

const (
	// PTS của hình ở cổng đo lệch tối đa 0,005 ms (media-delivery.md mục 9); 1 ms là độ mịn timestamp của MKV.
	copyToleranceS = 0.001
	// AAC có 1024 mẫu đệm ở đầu (21 ms ở 48 kHz); một block FLAC 4096 mẫu là 85 ms.
	transcodeToleranceS = 0.1
	timelineLookBackS   = 5
	// Đọc gói từ keyframe trước điểm xin tới điểm đó, để thấy cả frame nằm giữa GOP.
	insideGopLookBackS = 0.001
)

// ErrTimelineMismatch: thời gian của đoạn đầu không trùng file gốc. Thà không phát còn hơn phát lệch mà không ai biết.
var ErrTimelineMismatch = errors.New("timeline_mismatch")

// PacketFinder tìm gói của file gốc quanh một thời điểm; test thay bằng hàm giả.
type PacketFinder func(ctx context.Context, path, stream string, ptsS, lookBackS float64) ([]analysis.Packet, error)

// CheckTimeline so đoạn đầu của một run với file gốc. Bản copy phải bắt đầu đúng ở một gói gốc (hình: một keyframe).
// Hình mã hoá lại bắt đầu đúng ở một frame gốc bất kỳ, không trước điểm seek.
// Tiếng mã hoá lại bắt đầu đúng tại điểm seek, hoặc tại gói gốc đầu tiên nếu file chưa có tiếng ở đó.
func CheckTimeline(ctx context.Context, find PacketFinder, track encode.Track, path string, seekS, firstS float64) error {
	tolerance := copyToleranceS
	copiesVideo := track.Kind == encode.KindVideo && track.Codec == encode.CodecCopy
	stream := "v:0"
	if track.Kind == encode.KindAudio {
		stream = "a:" + strconv.Itoa(track.AudioIndex)
	}
	lookBacks := []float64{0, timelineLookBackS}
	if track.Codec != encode.CodecCopy && firstS < seekS-transcodeToleranceS {
		return fmt.Errorf("%w: đoạn đầu ở %.3f s, trước điểm seek %.3f s", ErrTimelineMismatch, firstS, seekS)
	}
	if track.TranscodesVideo() {
		lookBacks[0] = insideGopLookBackS
	} else if track.Codec != encode.CodecCopy {
		if math.Abs(firstS-seekS) <= transcodeToleranceS {
			return nil
		}
		tolerance = transcodeToleranceS
	}
	for _, lookBackS := range lookBacks {
		packets, err := find(ctx, path, stream, firstS, lookBackS)
		if err != nil {
			return err
		}
		for _, packet := range packets {
			if math.Abs(packet.PtsS-firstS) <= tolerance && (packet.Keyframe || !copiesVideo) {
				return nil
			}
		}
	}
	return fmt.Errorf("%w: không có gói gốc nào ở %.3f s", ErrTimelineMismatch, firstS)
}
