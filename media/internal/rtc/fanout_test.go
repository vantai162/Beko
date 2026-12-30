package rtc

import (
	"context"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/vantai162/Beko/media/internal/playout"
)

func TestFanoutToFiveViewersWithPerViewerLayer(t *testing.T) {
	infos := []LayerInfo{
		{ID: "1080", Height: 1080, MaxFps: 60, Bitrate: 4000},
		{ID: "720", Height: 720, MaxFps: 60, Bitrate: 2500},
		{ID: "360", Height: 360, MaxFps: 30, Bitrate: 800},
	}
	b, err := NewBroadcaster(infos, 1_700_000_000_000, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = b.Close() }()

	wants := []ViewerLayer{
		{Height: 1080, MaxFps: 60}, {Height: 720, MaxFps: 60}, {Height: 360, MaxFps: 30},
		{Height: 720, MaxFps: 30}, {Height: 480, MaxFps: 60},
	}
	expected := []string{"1080", "720", "360", "360", "360"}
	for i, want := range wants {
		offer, oerr := b.AddViewer(string(rune('a'+i)), want)
		if oerr != nil {
			t.Fatalf("Viewer %d không xin được Offer: %v", i, oerr)
		}
		sdp := offer.SDP
		if !strings.Contains(sdp, "m=video") || !strings.Contains(sdp, "m=audio") {
			t.Fatalf("Offer thiếu video/audio: %s", sdp)
		}
		if got := b.viewers[string(rune('a'+i))].videoSender.Track().ID(); got == "" {
			t.Fatal("track video rỗng")
		}
		chosen, cerr := chooseTestLayer(infos, want)
		if cerr != nil || chosen.ID != expected[i] {
			t.Fatalf("Viewer %d: muốn %+v, kỳ vọng layer %s, có %s (%v)", i, want, expected[i], chosen.ID, cerr)
		}
	}
	if b.ViewerCount() != MaxViewers {
		t.Fatalf("phải có đúng 5 Viewer, có %d", b.ViewerCount())
	}
	// Viewer thứ 6 bị từ chối kèm lỗi rõ ràng (không âm thầm hạ chất lượng của người khác).
	if _, err := b.AddViewer("f", ViewerLayer{Height: 360}); !errors.Is(err, ErrRoomFull) {
		t.Fatalf("Viewer thứ 6 phải nhận ErrRoomFull, có %v", err)
	}
}

func chooseTestLayer(infos []LayerInfo, want ViewerLayer) (LayerInfo, error) {
	return VariantLayerInfos(infos, want.Height, want.MaxFps)
}

func TestChangeLayerDoesNotRecreatePeerConnection(t *testing.T) {
	infos := []LayerInfo{{ID: "1080", Height: 1080}, {ID: "720", Height: 720}, {ID: "360", Height: 360}}
	b, err := NewBroadcaster(infos, 1_700_000_000_000, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = b.Close() }()
	if _, err := b.AddViewer("v0", ViewerLayer{Height: 1080}); err != nil {
		t.Fatal(err)
	}
	pcBefore := b.viewers["v0"].PC
	layerID, err := b.SetLayer("v0", ViewerLayer{Height: 360})
	if err != nil {
		t.Fatal(err)
	}
	if layerID != "360" {
		t.Fatalf("Degrade then Skip phải hạ xuống 360, có %s", layerID)
	}
	if b.viewers["v0"].PC != pcBefore {
		t.Fatal("đổi layer không được tạo lại PeerConnection")
	}
}

func TestStereoOpusFmtpAndBitrateLevels(t *testing.T) {
	if got := OpusStereoTrack().SDPFmtpLine; got != playout.OpusFmtpStereo || !strings.Contains(got, "stereo=1") {
		t.Fatalf("track Opus phải có stereo=1: %q", got)
	}
	if OpusStereoTrack().Channels != 2 || OpusStereoTrack().ClockRate != playout.OpusClockRateHz {
		t.Fatal("Opus phải là stereo 48 kHz")
	}
	for _, tc := range []struct{ want, got int }{{0, 256}, {100, 96}, {150, 128}, {300, 256}, {40, 96}} {
		if got := OpusBitrate(tc.want); got != tc.got {
			t.Fatalf("OpusBitrate(%d) = %d, muốn %d", tc.want, got, tc.got)
		}
	}
}

func TestIngestArgsEncodesEachVariantOnceAndStereoAudio(t *testing.T) {
	cfg := IngestConfig{
		Path: "movie.mkv", AudioIdx: 0, AudioBitrateKbps: 128,
		Layers: []LayerInfo{{ID: "1080", Height: 1080, Bitrate: 4000}, {ID: "720", Height: 720, Bitrate: 2500}},
	}
	args, err := IngestArgs(cfg)
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	if count := strings.Count(joined, "-map 0:v:0"); count != 2 {
		t.Fatalf("mỗi Variant phải map video đúng 1 lần (tổng 2), có %d", count)
	}
	if !strings.Contains(joined, "-ac 2 -ar 48000 -c:a libopus -b:a 128k") {
		t.Fatalf("thiếu Opus stereo 128 kbit/s: %s", joined)
	}
	if !strings.Contains(joined, "scale=-2:1080") || !strings.Contains(joined, "scale=-2:720") {
		t.Fatalf("thiếu 2 mức độ phân giải: %s", joined)
	}
}

func TestSplitAnnexBFramesDetectsKeyframes(t *testing.T) {
	// IDR (type 5) + P-frame (type 1), mỗi frame bắt đầu bằng 00 00 00 01.
	data := []byte{0, 0, 0, 1, 0x65, 0xaa, 0, 0, 0, 1, 0x41, 0xbb}
	frames := SplitAnnexBFrames(data)
	if len(frames) != 2 {
		t.Fatalf("phải tách được 2 frame, có %d", len(frames))
	}
	if !frames[0].Keyframe || frames[1].Keyframe {
		t.Fatal("chỉ frame IDR là keyframe")
	}
}

func TestParseOggOpusPagesReadsGranuleAndPayload(t *testing.T) {
	var page []byte
	page = append(page, "OggS"...)
	page = append(page, 0, 0) // version, header_type
	var granule [8]byte
	binary.LittleEndian.PutUint64(granule[:], 48000) // 1 s ở 48 kHz
	page = append(page, granule[:]...)
	page = append(page, make([]byte, 12)...) // serial, seq, crc
	page = append(page, 1, 3)                // 1 segment, độ dài 3
	page = append(page, 0x01, 0x02, 0x03)    // payload
	packets, err := ParseOggOpusPages(page)
	if err != nil || len(packets) != 1 {
		t.Fatalf("đọc Ogg Opus thất bại: %v, %d gói", err, len(packets))
	}
	if packets[0].PTSMS != 1000 || string(packets[0].Payload) != "\x01\x02\x03" {
		t.Fatalf("sai PTS hoặc payload: %+v", packets[0])
	}
}

func TestEncodeVariantsCallsFfmpegOncePerLayerPlusAudio(t *testing.T) {
	dir := t.TempDir()
	ffmpeg := filepath.Join(dir, "ffmpeg-fake")
	var script string
	if runtime.GOOS == "windows" {
		ffmpeg += ".cmd"
		script = "@echo off\r\necho %*>>\"%LOGFILE%\"\r\n"
	} else {
		script = "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >> \"$LOGFILE\"\n"
	}
	if err := os.WriteFile(ffmpeg, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	logFile := filepath.Join(dir, "calls.log")
	t.Setenv("LOGFILE", logFile)
	cfg := IngestConfig{
		Path: "movie.mkv",
		Layers: []LayerInfo{
			{ID: "1080", Height: 1080, Bitrate: 4000},
			{ID: "720", Height: 720, Bitrate: 2500},
		},
		AudioBitrateKbps: 128,
	}
	outputs, err := EncodeVariants(context.Background(), cfg, dir, ffmpeg)
	if err != nil {
		t.Fatal(err)
	}
	if len(outputs) != 3 {
		t.Fatalf("phải mã hoá 2 layer + 1 audio = 3 lần, có %d", len(outputs))
	}
	log, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	if lines := strings.Count(string(log), "\n"); lines != 3 {
		t.Fatalf("ffmpeg phải chạy đúng 3 lần, có %d: %s", lines, log)
	}
}
