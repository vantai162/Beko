package encode

import (
	"slices"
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
