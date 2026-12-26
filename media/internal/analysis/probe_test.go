package analysis

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeFakeTool(t *testing.T, name, script string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte("#!/usr/bin/env bash\nset -euo pipefail\n"+script+"\n"), 0o755); err != nil {
		t.Fatalf("ghi tool giả %s: %v", name, err)
	}
	return path
}

// ReadPts phải dùng packet=pts_time (đọc index gói, không giải mã từng frame bằng CPU) và xử lý được B-frame PTS
// không theo thứ tự tăng dần.
func TestReadPtsUsesPacketPtsTimeAndHandlesBFrameOrder(t *testing.T) {
	argsFile := filepath.Join(t.TempDir(), "args.txt")
	fakeFFprobe := writeFakeTool(t, "ffprobe", `
printf '%s\n' "$*" >> "`+argsFile+`"
# Thứ tự decode (DTS) có B-frame: PTS nhảy 0.000, 0.083, 0.042, 0.125, 0.167
printf '0.000\n0.083\n0.042\n0.125\n0.167\n'
`)

	sample, err := ReadPts(context.Background(), Tools{FFprobe: fakeFFprobe}, "movie.mkv")
	if err != nil {
		t.Fatalf("ReadPts lỗi: %v", err)
	}

	rawArgs, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("đọc args: %v", err)
	}
	argsText := string(rawArgs)
	if !strings.Contains(argsText, "packet=pts_time") {
		t.Fatalf("ReadPts phải dùng packet=pts_time, thấy: %s", argsText)
	}
	if strings.Contains(argsText, "frame=pts_time") {
		t.Fatalf("ReadPts không được dùng frame=pts_time (giải mã toàn bộ frame bằng CPU), thấy: %s", argsText)
	}
	for _, interval := range sample.IntervalsS {
		if interval <= 0 {
			t.Fatalf("khoảng PTS sau khi sắp thứ tự hiển thị phải > 0, thấy %v", sample.IntervalsS)
		}
	}
}

// Với file dài (> 2 phút), Run phải lấy mẫu nhiều đoạn (-read_intervals) thay vì quét toàn bộ 180k packet.
func TestRunSamplesPtsForLongFiles(t *testing.T) {
	argsFile := filepath.Join(t.TempDir(), "ffprobe-args.txt")
	fakeFFprobe := writeFakeTool(t, "ffprobe", `
printf '%s\n' "$*" >> "`+argsFile+`"
if [[ "$*" == *"-of json"* ]]; then
  cat <<'JSON'
{
  "streams": [
    {
      "codec_type": "video",
      "codec_name": "hevc",
      "width": 3840,
      "height": 2160,
      "pix_fmt": "yuv420p10le",
      "r_frame_rate": "24000/1001",
      "avg_frame_rate": "24000/1001",
      "field_order": "progressive",
      "color_transfer": "smpte2084"
    }
  ],
  "format": { "format_name": "matroska,webm", "duration": "7200.0" }
}
JSON
  exit 0
fi
# Mỗi cửa sổ mẫu trả 4 packet ở nhịp 23.976 fps (41.708 ms mỗi frame).
printf '100.000000\n100.041708\n100.083417\n100.125125\n'
`)

	result, err := Run(context.Background(), Tools{FFprobe: fakeFFprobe, FFmpeg: "false"}, "long-movie.mkv", 0, false)
	if err != nil {
		t.Fatalf("Run lỗi: %v", err)
	}
	rawArgs, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("đọc args: %v", err)
	}
	argsText := string(rawArgs)
	if !strings.Contains(argsText, "-read_intervals") {
		t.Fatalf("file dài 2 giờ phải dùng -read_intervals để lấy mẫu PTS, thấy:\n%s", argsText)
	}
	if result.Fps.Kind != FpsCFR || result.Fps.TrueFps != 23.976 {
		t.Fatalf("got kind=%s trueFps=%v, want cfr 23.976", result.Fps.Kind, result.Fps.TrueFps)
	}
}

// ReadIdet phải chạy thêm pullup với -fps_mode passthrough, giới hạn số frame và lấy dòng frame= CUỐI CÙNG để tách
// telecine (bỏ ~20% frame) khỏi interlaced thật (bỏ ~0%).
func TestReadIdetRunsBoundedPullupAndReadsLastFrameLine(t *testing.T) {
	argsFile := filepath.Join(t.TempDir(), "ffmpeg-args.txt")
	fakeFFmpeg := writeFakeTool(t, "ffmpeg", `
printf '%s\n' "$*" >> "`+argsFile+`"
if [[ "$*" == *"idet"* ]]; then
  echo "[Parsed_idet_1] Multi frame detection: TFF: 120 BFF: 0 Progressive: 0 Undetermined: 0" >&2
  exit 0
fi
if [[ "$*" == *"pullup"* ]]; then
  # Dòng đầu giả lập tiến độ giữa chừng (frame= 12), dòng cuối mới là tổng (frame= 96).
  printf 'frame=   12 fps=0.0 q=-0.0 size=N/A time=00:00:00.50\nframe=   96 fps=0.0 q=-0.0 Lsize=N/A time=00:00:04.00\n' >&2
  exit 0
fi
printf 'frame=   20 fps=0.0 q=-0.0 size=N/A time=00:00:00.67\nframe=  120 fps=0.0 q=-0.0 Lsize=N/A time=00:00:04.00\n' >&2
`)

	sample, err := ReadIdet(context.Background(), Tools{FFmpeg: fakeFFmpeg}, "telecine.mkv")
	if err != nil {
		t.Fatalf("ReadIdet lỗi: %v", err)
	}
	rawArgs, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("đọc args: %v", err)
	}
	argsText := string(rawArgs)
	if !strings.Contains(argsText, "pullup") {
		t.Fatalf("ReadIdet phải chạy pullup để phân biệt telecine với interlaced thật, thấy:\n%s", argsText)
	}
	if !strings.Contains(argsText, "-fps_mode passthrough") {
		t.Fatalf("lệnh pullup phải truyền -fps_mode passthrough, thấy:\n%s", argsText)
	}
	if !strings.Contains(argsText, "trim=end_frame=") {
		t.Fatalf("idet/pullup phải giới hạn số frame đầu vào bằng trim=end_frame=, thấy:\n%s", argsText)
	}
	if sample.Frames != 120 || sample.RepeatedFields != 120 {
		t.Fatalf("got frames=%d repeated=%d, want 120/120", sample.Frames, sample.RepeatedFields)
	}
	// Xác nhận Decide dùng kết quả pullup (96/120 -> bỏ 20%) để kết luận telecine 23.976 thay vì interlaced.
	verdict := Decide(Input{
		Metadata: Metadata{FormatName: "matroska,webm", RFrameRate: "30000/1001", FieldOrder: "tt"},
		Pts:      ptsFromIntervals(1.0/29.97, 1.0/29.97, 1.0/29.97, 1.0/29.97),
		Idet:     &sample,
	})
	if verdict.Fps.Kind != FpsTelecine || verdict.Fps.TrueFps != 23.976 {
		t.Fatalf("got kind=%s trueFps=%v, want telecine 23.976", verdict.Fps.Kind, verdict.Fps.TrueFps)
	}
}

// Web dựng chuỗi codecs= từ profile/level, và coordinator từ chối Direct Play khi mốc thời gian không bắt đầu từ 0 (#47).
func TestParseMetadataKeepsProfileLevelAndStartTime(t *testing.T) {
	meta, err := parseMetadata([]byte(`{
		"streams": [{"codec_type": "video", "codec_name": "h264", "profile": "High 10", "level": 41, "pix_fmt": "yuv420p10le"}],
		"format": {"format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "10.0", "start_time": "0.083333"}
	}`))
	if err != nil {
		t.Fatalf("parseMetadata lỗi: %v", err)
	}
	if meta.Video.Profile != "High 10" || meta.Video.Level != 41 || meta.StartTimeMs != 83 {
		t.Fatalf("thấy profile %q level %d start %d ms", meta.Video.Profile, meta.Video.Level, meta.StartTimeMs)
	}
}
