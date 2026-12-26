package encode

import (
	"math"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestTrackArgsKeepWhatTheTimelineGateNeeds(t *testing.T) {
	cases := []struct {
		name  string
		track Track
		want  string
	}{
		{"HEVC", Track{Kind: KindVideo, Codec: CodecCopy, SourceCodec: "hevc"}, "-map 0:v:0 -c:v copy -tag:v hvc1"},
		{"AAC gốc", Track{Kind: KindAudio, Codec: CodecCopy, SourceCodec: "aac", AudioIndex: 2}, "-map 0:a:2 -c:a copy -bsf:a aac_adtstoasc"},
		{"FLAC", Track{Kind: KindAudio, Codec: CodecFlac}, "-af asetnsamples=n=4096:p=0 -c:a flac"},
		{"AAC", Track{Kind: KindAudio, Codec: CodecAac, BitrateKbps: 640}, "-af aformat=channel_layouts=5.1|stereo|mono -c:a aac -b:a 640k"},
		{"Transcode hình", Track{Kind: KindVideo, Codec: CodecH264, Height: 720, BitrateKbps: 5000},
			"-map 0:v:0 -vf scale=-2:720,format=yuv420p -c:v libx264 -preset veryfast -crf 23 -bf 0 -maxrate 5000k -bufsize 10000k " +
				"-fps_mode passthrough -enc_time_base 1:90000 -video_track_timescale 90000 " +
				"-force_key_frames expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+1))"},
	}
	for _, c := range cases {
		args := TrackArgs(c.track, "/media/a.mkv", 61_250)
		line := strings.Join(args, " ")
		if !strings.HasPrefix(line, "-v error -nostdin -ss 61.250 -copyts -i /media/a.mkv") ||
			!strings.Contains(line, c.want) ||
			!strings.Contains(line, "-avoid_negative_ts disabled") ||
			!slices.Contains(args, "+frag_keyframe+delay_moov+default_base_moof+frag_discont") {
			t.Errorf("%s: %s", c.name, line)
		}
	}
}

func TestLowerFpsKeepsOriginalTimestamps(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("không có ffmpeg")
	}
	source := filepath.Join(t.TempDir(), "a.mkv")
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=128x72:r=60:d=4",
		"-c:v", "libx264", "-g", "120", source).CombinedOutput(); err != nil {
		t.Fatalf("tạo nguồn: %v %s", err, out)
	}
	track := Track{ID: "v", Kind: KindVideo, Codec: CodecH264, Height: 36, MaxFps: 30, BitrateKbps: 500}
	reader, err := OpenTrack(t.Context(), "", track, source, 1_000)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	probe := exec.Command("ffprobe", "-v", "error", "-show_entries", "packet=pts_time", "-of", "csv=p=0", "-")
	probe.Stdin = reader
	out, err := probe.Output()
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Fields(string(out))
	if len(lines) != 90 {
		t.Fatalf("%d frame, cần 90", len(lines))
	}
	for i, line := range lines {
		// MKV ghi mốc theo ms: frame gốc thứ 60+2i nằm ở round(1000 + 2i/60).
		want := math.Round(1000+float64(i)*1000/30) / 1000
		if got, _ := strconv.ParseFloat(strings.TrimRight(line, ","), 64); math.Abs(got-want) > 0.0001 {
			t.Fatalf("frame %d ở %v s, frame gốc ở %v s", i, got, want)
		}
	}
}
