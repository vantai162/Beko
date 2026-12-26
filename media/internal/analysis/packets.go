package analysis

import (
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

// Đủ vượt qua một nhóm frame B hay vài gói tiếng quanh điểm cần tìm mà không đọc cả GOP.
const packetsAroundPoint = 50

// Packet là một gói trong file gốc.
type Packet struct {
	PtsS     float64
	Keyframe bool
}

// PacketsAt đọc vài gói của một track quanh ptsS mà không giải mã. stream theo cú pháp của ffprobe: "v:0", "a:1".
// lookBackS lùi điểm seek: file không có index (MPEG-TS) có thể seek vào sau điểm xin.
func PacketsAt(ctx context.Context, tools Tools, path, stream string, ptsS, lookBackS float64) ([]Packet, error) {
	interval := fmt.Sprintf("%.6f%%+#%d", ptsS, packetsAroundPoint)
	if lookBackS > 0 {
		interval = fmt.Sprintf("%.6f%%%.6f", max(0, ptsS-lookBackS), ptsS+1)
	}
	out, err := exec.CommandContext(ctx, tools.FFprobe, "-v", "error", "-select_streams", stream,
		"-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", "-read_intervals", interval, path).Output()
	if err != nil {
		return nil, fmt.Errorf("ffprobe gói %s: %w", path, err)
	}
	var packets []Packet
	for line := range strings.Lines(string(out)) {
		pts, flags, _ := strings.Cut(strings.TrimSpace(line), ",")
		if value, err := strconv.ParseFloat(pts, 64); err == nil {
			packets = append(packets, Packet{PtsS: value, Keyframe: strings.Contains(flags, "K")})
		}
	}
	return packets, nil
}
