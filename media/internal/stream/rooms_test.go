package stream

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/vantai162/Beko/media/internal/analysis"
	"github.com/vantai162/Beko/media/internal/encode"
)

var testTrack = encode.Track{ID: "video", Kind: encode.KindVideo, Codec: encode.CodecCopy}

// fakeFile giả một file dài durationMs, keyframe mỗi 5 s; mỗi fragment 1 s.
type fakeFile struct {
	durationMs int64
	mu         sync.Mutex
	seeks      []int64
	produced   int
	// Sớm nhất mà lần seek thứ i có thể rơi vào, để giả file không có index.
	landsAt []int64
	fail    error
	// Thời gian để tạo một fragment 1 s.
	pace time.Duration
	// Từ đoạn này trở đi thì theo laterPace.
	laterFromMs int64
	laterPace   time.Duration
	// Thời gian ffmpeg mở file trước khi ra fragment đầu tiên.
	startup time.Duration
}

func (f *fakeFile) open(_ context.Context, _ encode.Track, _ string, seekMs int64) (io.ReadCloser, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return nil, f.fail
	}
	start := seekMs - seekMs%5000
	if len(f.seeks) < len(f.landsAt) {
		start = f.landsAt[len(f.seeks)]
	}
	f.seeks = append(f.seeks, seekMs)
	return &fakeStream{file: f, nextMs: start, buffer: testInit()}, nil
}

type fakeStream struct {
	file   *fakeFile
	nextMs int64
	buffer []byte

	started bool
}

func (s *fakeStream) Close() error { return nil }

func (s *fakeStream) Read(out []byte) (int, error) {
	if len(s.buffer) == 0 {
		if s.nextMs >= s.file.durationMs {
			return 0, io.EOF
		}
		pace := s.file.pace
		if s.file.laterPace > 0 && s.nextMs >= s.file.laterFromMs {
			pace = s.file.laterPace
		}
		if !s.started {
			s.started = true
			pace += s.file.startup
		}
		time.Sleep(pace)
		s.buffer = testFragment(uint32(s.nextMs), 1000, 0, s.nextMs%5000 == 0)
		s.nextMs += 1000
		s.file.mu.Lock()
		s.file.produced++
		s.file.mu.Unlock()
	}
	n := copy(out, s.buffer)
	s.buffer = s.buffer[n:]
	return n, nil
}

func (f *fakeFile) seen() (produced int, seeks []int64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.produced, slices.Clone(f.seeks)
}

func newTestRooms(t *testing.T, file *fakeFile) *Rooms {
	t.Helper()
	rooms, err := NewRooms(t.TempDir(), time.Now, file.open,
		func(context.Context, encode.Track, string, float64, float64) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go rooms.Run(ctx)
	t.Cleanup(func() {
		rooms.Delete("r")
		cancel()
		time.Sleep(max(file.pace, file.laterPace) + file.startup)
		synctest.Wait()
	})
	return rooms
}

func stateAt(revision, positionMs int64, playing bool) RoomState {
	return RoomState{
		Revision: revision, Seq: revision,
		Source: Source{Path: "/media/a.mkv", FileKey: "a", DurationMs: 7_200_000},
		Anchor: Anchor{PositionMs: positionMs, AtServerMs: time.Now().UnixMilli(), Playing: playing},
		Tracks: []encode.Track{testTrack},
	}
}

func segmentAt(t *testing.T, rooms *Rooms, atMs, seq int64) *Segment {
	t.Helper()
	segment, err := rooms.SegmentAt(t.Context(), "r", "video", atMs, seq)
	if err != nil {
		t.Fatalf("đoạn ở %d ms: %v", atMs, err)
	}
	segment.File.Close()
	return segment
}

func TestPausedRoomStopsReadingFarEnoughAhead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		file := &fakeFile{durationMs: 7_200_000}
		rooms := newTestRooms(t, file)
		rooms.Put("r", stateAt(1, 100_000, false))
		time.Sleep(time.Minute)
		// Từ keyframe 95 s tới 160 s, không chép cả phim.
		if produced, _ := file.seen(); produced != 65 {
			t.Errorf("đã tạo %d đoạn, cần 65", produced)
		}
	})
}

func TestPlayingRoomKeepsAWindowAroundThePlayhead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rooms := newTestRooms(t, &fakeFile{durationMs: 7_200_000})
		rooms.Put("r", stateAt(1, 100_000, true))
		time.Sleep(100*time.Second + TickInterval)

		segment := segmentAt(t, rooms, 200_000, 1)
		if segment.StartMs != 200_000 || !segment.Keyframe {
			t.Errorf("đoạn vào = %d ms, keyframe %v", segment.StartMs, segment.Keyframe)
		}
		if _, err := rooms.SegmentAt(t.Context(), "r", "video", 160_000, 1); !errors.Is(err, ErrOutOfWindow) {
			t.Errorf("đoạn đã xoá: %v", err)
		}
		if _, err := rooms.SegmentByIndex(t.Context(), "r", "video", segment.RunID, 0); !errors.Is(err, ErrOutOfWindow) {
			t.Errorf("số thứ tự đã xoá: %v", err)
		}
		files, _ := filepath.Glob(filepath.Join(rooms.dir, "*", "*.m4s"))
		if len(files) < 90 || len(files) > 97 {
			t.Errorf("trên đĩa còn %d đoạn, cần khoảng 90 s", len(files))
		}
	})
}

func TestSeekOutsideTheWindowReplacesTheRun(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		file := &fakeFile{durationMs: 7_200_000}
		rooms := newTestRooms(t, file)
		rooms.Put("r", stateAt(1, 0, false))
		before := segmentAt(t, rooms, 0, 1)
		synctest.Wait()

		rooms.Put("r", stateAt(2, 20_000, false))
		if same := segmentAt(t, rooms, 20_000, 2); same.RunID != before.RunID {
			t.Error("seek trong khoảng đang có phải giữ run")
		}
		rooms.Put("r", stateAt(3, 3_600_000, false))
		after := segmentAt(t, rooms, 3_600_000, 3)
		if _, seeks := file.seen(); after.StartMs != 3_600_000 || seeks[len(seeks)-1] != 3_599_000 {
			t.Errorf("run mới: đoạn %d ms, seek %v", after.StartMs, seeks)
		}
		if _, err := rooms.SegmentByIndex(t.Context(), "r", "video", before.RunID, 5); !errors.Is(err, ErrRunReplaced) {
			t.Errorf("run cũ: %v", err)
		}
		synctest.Wait()
		if runs, _ := os.ReadDir(rooms.dir); len(runs) != 1 {
			t.Errorf("còn %d thư mục run, run cũ phải bị xoá", len(runs))
		}
	})
}

// Viewer biết lệnh seek trước khi PUT tới: phải chờ, không được nhận đoạn hay 410 của vị trí cũ.
func TestRequestWaitsForTheCommandItKnowsAbout(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rooms := newTestRooms(t, &fakeFile{durationMs: 7_200_000})
		rooms.Put("r", stateAt(1, 0, false))
		go func() {
			time.Sleep(200 * time.Millisecond)
			rooms.Put("r", stateAt(2, 3_600_000, false))
		}()
		if segment := segmentAt(t, rooms, 3_600_000, 2); segment.StartMs != 3_600_000 {
			t.Errorf("đoạn = %d ms", segment.StartMs)
		}

		started := time.Now()
		_, err := rooms.SegmentAt(t.Context(), "r", "video", 0, 99)
		if !errors.Is(err, ErrPending) || time.Since(started) != SegmentWait {
			t.Errorf("lệnh không bao giờ tới: %v sau %v", err, time.Since(started))
		}
	})
}

func TestOlderStateArrivingLateIsIgnored(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rooms := newTestRooms(t, &fakeFile{durationMs: 7_200_000})
		rooms.Put("r", stateAt(5, 3_600_000, false))
		rooms.Put("r", stateAt(4, 0, false))
		if segment := segmentAt(t, rooms, 3_600_000, 5); segment.StartMs != 3_600_000 {
			t.Errorf("đoạn = %d ms", segment.StartMs)
		}
	})
}

func TestEndOfFilmIsNotAnError(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rooms := newTestRooms(t, &fakeFile{durationMs: 20_000})
		rooms.Put("r", stateAt(1, 0, false))
		last := segmentAt(t, rooms, 15_000, 1)
		if _, err := rooms.SegmentByIndex(t.Context(), "r", "video", last.RunID, 20); !errors.Is(err, ErrEndOfTrack) {
			t.Errorf("sau đoạn cuối: %v", err)
		}
		if _, err := rooms.SegmentAt(t.Context(), "r", "video", 25_000, 1); !errors.Is(err, ErrEndOfTrack) {
			t.Errorf("sau hết phim: %v", err)
		}
	})
}

func TestStartIsMovedBackWhenTheFileSeeksPastTheTarget(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		file := &fakeFile{durationMs: 7_200_000, landsAt: []int64{62_000, 55_000}}
		rooms := newTestRooms(t, file)
		rooms.Put("r", stateAt(1, 61_000, false))
		if segment := segmentAt(t, rooms, 61_000, 1); segment.StartMs > 61_000 {
			t.Errorf("đoạn bắt đầu ở %d ms, sau điểm cần", segment.StartMs)
		}
		if _, seeks := file.seen(); len(seeks) != 2 || seeks[1] != 55_000 {
			t.Errorf("các lần seek: %v", seeks)
		}
	})
}

// Tiếng vào muộn hơn hình 12 s: xin ở 0 vẫn phải nhận được đoạn đầu tiên.
func TestTrackThatStartsLateIsServedFromItsBeginning(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rooms := newTestRooms(t, &fakeFile{durationMs: 7_200_000, landsAt: []int64{15_000}})
		rooms.Put("r", stateAt(1, 0, false))
		if segment := segmentAt(t, rooms, 0, 1); segment.StartMs != 15_000 {
			t.Errorf("đoạn = %d ms", segment.StartMs)
		}
	})
}

func TestFailedRunIsReportedAndRetried(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		file := &fakeFile{durationMs: 7_200_000, fail: errors.New("file hỏng")}
		rooms := newTestRooms(t, file)
		rooms.Put("r", stateAt(1, 0, false))
		var runError *RunError
		if _, err := rooms.SegmentAt(t.Context(), "r", "video", 0, 1); !errors.As(err, &runError) {
			t.Fatalf("run hỏng: %v", err)
		}
		file.mu.Lock()
		file.fail = nil
		file.mu.Unlock()
		time.Sleep(RunRetryMs*time.Millisecond + TickInterval)
		segmentAt(t, rooms, 0, 1)
	})
}

func TestStartupClearsOnlyItsOwnCache(t *testing.T) {
	dir := t.TempDir()
	stale := filepath.Join(dir, runsDir, "old", "0.m4s")
	keep := filepath.Join(dir, "anh-cuoi.jpg")
	for _, path := range []string{stale, keep} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := NewRooms(dir, time.Now, nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Error("đoạn của lần chạy trước phải bị xoá")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Error("file khác trong thư mục cache phải còn nguyên")
	}
}

func TestTimelineCheckRejectsAShiftedStart(t *testing.T) {
	source := []analysis.Packet{{PtsS: 10, Keyframe: true}, {PtsS: 10.042}, {PtsS: 10.083}, {PtsS: 15, Keyframe: true}}
	find := func(context.Context, string, string, float64, float64) ([]analysis.Packet, error) { return source, nil }
	audioCopy := encode.Track{Kind: encode.KindAudio, Codec: encode.CodecCopy}
	flac := encode.Track{Kind: encode.KindAudio, Codec: encode.CodecFlac}
	h264 := encode.Track{Kind: encode.KindVideo, Codec: encode.CodecH264}
	cases := []struct {
		name          string
		track         encode.Track
		seekS, firstS float64
		ok            bool
	}{
		{"hình đúng keyframe", testTrack, 12, 10, true},
		// Lỗi của empty_moov: lệch 83 ms, trúng một frame thường.
		{"hình lệch hai frame", testTrack, 12, 10.083, false},
		{"hình lệch lẻ", testTrack, 12, 10.02, false},
		{"tiếng copy trúng gói", audioCopy, 12, 10.042, true},
		{"FLAC tại điểm seek", flac, 12, 12, true},
		{"FLAC sớm hơn điểm seek", flac, 12, 11.5, false},
		{"tiếng vào muộn", flac, 12, 15.05, true},
		{"FLAC muộn mà file không có gì ở đó", flac, 12, 13, false},
		{"hình mã hoá lại trúng một frame gốc", h264, 10.05, 10.083, true},
		{"hình mã hoá lại lệch nửa frame", h264, 10.05, 10.062, false},
		{"hình mã hoá lại sớm hơn điểm seek", h264, 12, 10.083, false},
	}
	for _, c := range cases {
		err := CheckTimeline(t.Context(), find, c.track, "a", c.seekS, c.firstS)
		if (err == nil) != c.ok || err != nil && !errors.Is(err, ErrTimelineMismatch) {
			t.Errorf("%s: %v", c.name, err)
		}
	}
}

func TestSegmentBytesReachTheViewerUnchanged(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rooms := newTestRooms(t, &fakeFile{durationMs: 7_200_000})
		rooms.Put("r", stateAt(1, 0, false))
		segment, err := rooms.SegmentAt(t.Context(), "r", "video", 0, 1)
		if err != nil {
			t.Fatal(err)
		}
		defer segment.File.Close()
		data, _ := io.ReadAll(segment.File)
		init, err := rooms.Init("r", "video", segment.RunID)
		if err != nil || !bytes.Equal(init, testInit()) || !bytes.Equal(data, testFragment(0, 1000, 0, true)) {
			t.Errorf("init hoặc đoạn bị đổi: %v", err)
		}
	})
}

func TestClearForgetsEveryRoom(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rooms := newTestRooms(t, &fakeFile{durationMs: 7_200_000})
		rooms.Put("r", stateAt(5, 0, true))
		segmentAt(t, rooms, 0, 5)

		rooms.Clear()

		if _, err := rooms.SegmentAt(t.Context(), "r", "video", 0, 0); !errors.Is(err, ErrPending) {
			t.Errorf("Room cũ vẫn còn: %v", err)
		}
		// Coordinator mới đếm revision lại từ đầu cũng không bị coi là bản cũ.
		rooms.Put("r", stateAt(1, 0, true))
		segmentAt(t, rooms, 0, 1)
	})
}

func TestOnlyAVideoTranscodeBelowRealtimeIsReportedSlow(t *testing.T) {
	h264 := encode.Track{ID: "video", Kind: encode.KindVideo, Codec: encode.CodecH264}
	cases := []struct {
		name  string
		track encode.Track
		pace  time.Duration
		later time.Duration
		want  bool
	}{
		{"chậm hơn thời gian thực", h264, 1200 * time.Millisecond, 0, true},
		{"nhanh lúc đầu rồi chậm dần", h264, 100 * time.Millisecond, 1200 * time.Millisecond, true},
		// Đi trước đủ xa rồi bị hãm: thời gian chờ không tính là chậm.
		{"đủ nhanh", h264, 100 * time.Millisecond, 0, false},
		{"Remux trên ổ đĩa chậm", testTrack, 1200 * time.Millisecond, 0, false},
	}
	for _, c := range cases {
		synctest.Test(t, func(t *testing.T) {
			rooms := newTestRooms(t, &fakeFile{
				durationMs: 7_200_000, pace: c.pace, laterFromMs: 40_000, laterPace: c.later,
			})
			state := stateAt(1, 0, true)
			state.Tracks = []encode.Track{c.track}
			rooms.Put("r", state)
			time.Sleep(30 * time.Second)
			if segment := segmentAt(t, rooms, 15_000, 1); segment.Slow != c.want {
				t.Errorf("%s: Slow = %v", c.name, segment.Slow)
			}
		})
	}
}

// Nguồn 4K mất ~3,3 s mới ra đoạn đầu (docs/research/media-delivery.md mục 9) nhưng sau đó theo kịp.
func TestSlowStartupIsNotReportedAsSlowEncoding(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rooms := newTestRooms(t, &fakeFile{
			durationMs: 7_200_000, pace: 800 * time.Millisecond, startup: 3300 * time.Millisecond,
		})
		state := stateAt(1, 0, true)
		state.Tracks = []encode.Track{{ID: "video", Kind: encode.KindVideo, Codec: encode.CodecH264}}
		rooms.Put("r", state)
		time.Sleep(12 * time.Second)
		if segmentAt(t, rooms, 5_000, 1).Slow {
			t.Error("tính cả thời gian ffmpeg khởi động vào tốc độ mã hoá")
		}
	})
}
