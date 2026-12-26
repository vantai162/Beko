package stream

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/vantai162/Beko/media/internal/encode"
)

const (
	// Lựa chọn: dưới timeout 15 s của Wait for All, để Viewer kịp thử lại.
	SegmentWait = 10 * time.Second
	// Nhịp xem lại playhead: chỉ để cho ffmpeg chạy tiếp và xoá đoạn cũ, không ảnh hưởng độ trễ khi seek.
	TickInterval = 500 * time.Millisecond

	// MPEG-TS không có index nên ffmpeg có thể seek vào keyframe sau điểm xin (media-delivery.md mục 5): lùi thêm.
	seekBackStepMs   = 5_000
	seekBackAttempts = 3
	lateStartMs      = 100

	runsDir = "runs"
)

var (
	ErrPending     = errors.New("segment_pending")
	ErrRunReplaced = errors.New("run_replaced")
	ErrOutOfWindow = errors.New("out_of_window")
	ErrEndOfTrack  = errors.New("end_of_track")
)

// RunError: ffmpeg không tạo được luồng.
type RunError struct{ Err error }

func (e *RunError) Error() string { return e.Err.Error() }
func (e *RunError) Unwrap() error { return e.Err }

type Source struct {
	Path        string
	FileKey     string
	StartTimeMs int64
	DurationMs  int64
}

// RoomState là trạng thái mong muốn coordinator gửi (ADR 0003). Seq là lệnh phát mới nhất đã tính vào Anchor.
type RoomState struct {
	Revision int64
	Seq      int64
	Source   Source
	Anchor   Anchor
	Tracks   []encode.Track
}

// Segment là một đoạn đã sẵn sàng; người gọi đóng File.
type Segment struct {
	RunID    string
	Index    int
	StartMs  int64
	EndMs    int64
	Keyframe bool
	// Transcode hình không theo kịp thời gian thực: server quá tải.
	Slow bool
	File *os.File
}

type (
	// TrackOpener mở luồng fMP4 của một track từ seekMs; test thay bằng luồng giả.
	TrackOpener func(ctx context.Context, track encode.Track, path string, seekMs int64) (io.ReadCloser, error)
	// TimelineCheck so đoạn đầu với file gốc (CheckTimeline).
	TimelineCheck func(ctx context.Context, track encode.Track, path string, seekS, firstS float64) error
)

// Rooms giữ các EncodeRun của mọi Room, dựng lại hoàn toàn từ PUT của coordinator.
type Rooms struct {
	dir   string
	now   func() time.Time
	open  TrackOpener
	check TimelineCheck

	mu    sync.Mutex
	rooms map[string]*room
	// Đóng rồi thay mới mỗi khi có gì đổi, để đánh thức mọi yêu cầu đang chờ.
	changed chan struct{}
}

type room struct {
	state RoomState
	runs  map[string]*encodeRun
}

type heldSegment struct {
	startMs, endMs int64
	keyframe       bool
}

type encodeRun struct {
	id      string
	track   encode.Track
	startMs int64
	dir     string
	cancel  context.CancelFunc
	done    chan struct{}

	init     []byte
	segments []heldSegment
	// Số đoạn đã xoá ở đầu: đoạn segments[i] có số thứ tự removed+i.
	removed  int
	finished bool
	// Lúc bắt đầu, và tổng thời gian đã ngừng đọc pipe vì đi trước đủ xa.
	startedAt time.Time
	throttled time.Duration
	pace      paceWindow
	slow      bool
	err       error
	failedAt  time.Time
}

// NewRooms dọn đoạn của lần chạy trước. Chỉ xoá thư mục con do chính nó tạo, vì cacheDir là đường dẫn người dùng đặt.
func NewRooms(cacheDir string, now func() time.Time, open TrackOpener, check TimelineCheck) (*Rooms, error) {
	dir := filepath.Join(cacheDir, runsDir)
	if err := os.RemoveAll(dir); err != nil {
		return nil, fmt.Errorf("dọn cache: %w", err)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("tạo cache: %w", err)
	}
	return &Rooms{
		dir: dir, now: now, open: open, check: check,
		rooms: map[string]*room{}, changed: make(chan struct{}),
	}, nil
}

// Run cho playhead trôi: ffmpeg chạy tiếp, đoạn cũ bị xoá, run hỏng được thử lại.
func (r *Rooms) Run(ctx context.Context) {
	ticker := time.NewTicker(TickInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			r.mu.Lock()
			for id := range r.rooms {
				r.reconcileLocked(id)
			}
			r.wakeLocked()
			r.mu.Unlock()
		}
	}
}

// Put nhận trạng thái mong muốn; bản cũ hơn bản đang giữ bị bỏ qua vì hai PUT có thể tới ngược thứ tự.
func (r *Rooms) Put(roomID string, state RoomState) {
	r.mu.Lock()
	defer r.mu.Unlock()
	current, ok := r.rooms[roomID]
	switch {
	case !ok:
		current = &room{runs: map[string]*encodeRun{}}
		r.rooms[roomID] = current
	case state.Revision <= current.state.Revision:
		return
	case state.Source.FileKey != current.state.Source.FileKey:
		stopRuns(current)
	}
	current.state = state
	r.reconcileLocked(roomID)
	r.wakeLocked()
}

func (r *Rooms) Clear() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for id, current := range r.rooms {
		stopRuns(current)
		delete(r.rooms, id)
	}
	r.wakeLocked()
}

func (r *Rooms) Delete(roomID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if current, ok := r.rooms[roomID]; ok {
		stopRuns(current)
		delete(r.rooms, roomID)
		r.wakeLocked()
	}
}

// SegmentAt trả đoạn có keyframe gần nhất không sau atMs, để Viewer vào hoặc seek. Chờ tới khi trạng thái có lệnh seq đã
// tới và đoạn đã tạo xong. O(k), k = số đoạn đang giữ (≤ 90 s, khoảng 1 đoạn mỗi giây).
func (r *Rooms) SegmentAt(ctx context.Context, roomID, trackID string, atMs, seq int64) (*Segment, error) {
	return r.await(ctx, func() (*Segment, error) {
		current, ok := r.rooms[roomID]
		if !ok || current.state.Seq < seq {
			return nil, ErrPending
		}
		run, err := readyRun(current, trackID)
		if err != nil {
			return nil, err
		}
		if len(run.segments) == 0 {
			return nil, run.whenMissing()
		}
		if first := run.segments[0]; atMs < first.startMs {
			// Chưa xoá đoạn nào: file không có gì sớm hơn (tiếng vào muộn hơn hình).
			if run.removed == 0 && run.startMs <= atMs {
				return run.open(0)
			}
			return nil, ErrOutOfWindow
		}
		if atMs >= run.producedToMs() {
			return nil, run.whenMissing()
		}
		for i := len(run.segments) - 1; i >= 0; i-- {
			if run.segments[i].keyframe && run.segments[i].startMs <= atMs {
				return run.open(i)
			}
		}
		return nil, ErrOutOfWindow
	})
}

// SegmentByIndex trả đoạn tiếp theo của run mà Viewer đang phát.
func (r *Rooms) SegmentByIndex(ctx context.Context, roomID, trackID, runID string, index int) (*Segment, error) {
	return r.await(ctx, func() (*Segment, error) {
		current, ok := r.rooms[roomID]
		if !ok {
			return nil, ErrPending
		}
		run, err := readyRun(current, trackID)
		switch {
		case err != nil:
			return nil, err
		case run.id != runID:
			return nil, ErrRunReplaced
		case index < run.removed:
			return nil, ErrOutOfWindow
		case index >= run.removed+len(run.segments):
			return nil, run.whenMissing()
		}
		return run.open(index - run.removed)
	})
}

func (r *Rooms) Init(roomID, trackID, runID string) ([]byte, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if current, ok := r.rooms[roomID]; ok {
		if run, ok := current.runs[trackID]; ok && run.id == runID && run.init != nil {
			return run.init, nil
		}
	}
	return nil, ErrRunReplaced
}

func readyRun(current *room, trackID string) (*encodeRun, error) {
	run, ok := current.runs[trackID]
	if !ok {
		return nil, ErrPending
	}
	if run.err != nil {
		return nil, &RunError{run.err}
	}
	return run, nil
}

// await gọi find dưới khoá, thử lại mỗi khi có gì đổi cho tới khi hết ErrPending hoặc hết SegmentWait.
func (r *Rooms) await(ctx context.Context, find func() (*Segment, error)) (*Segment, error) {
	ctx, cancel := context.WithTimeout(ctx, SegmentWait)
	defer cancel()
	for {
		r.mu.Lock()
		segment, err := find()
		changed := r.changed
		r.mu.Unlock()
		if !errors.Is(err, ErrPending) {
			return segment, err
		}
		select {
		case <-changed:
		case <-ctx.Done():
			return nil, ErrPending
		}
	}
}

func (r *Rooms) wakeLocked() {
	close(r.changed)
	r.changed = make(chan struct{})
}

func (r *Rooms) playheadLocked(current *room) int64 {
	return PlayheadAt(current.state.Anchor, r.now().UnixMilli(), current.state.Source.DurationMs)
}

// reconcileLocked đưa các run về đúng trạng thái mong muốn: dừng run thừa hoặc sai chỗ, mở run còn thiếu.
func (r *Rooms) reconcileLocked(roomID string) {
	current := r.rooms[roomID]
	playheadMs := r.playheadLocked(current)
	wanted := make(map[string]encode.Track, len(current.state.Tracks))
	for _, track := range current.state.Tracks {
		wanted[track.ID] = track
	}
	for id, run := range current.runs {
		if track, ok := wanted[id]; !ok || track != run.track || !r.keepLocked(run, playheadMs) {
			run.stop()
			delete(current.runs, id)
		}
	}
	for id, track := range wanted {
		if run, ok := current.runs[id]; ok {
			run.dropBefore(playheadMs - RunBehindMs)
		} else {
			current.runs[id] = r.startLocked(roomID, current.state.Source, track, RunStartMs(playheadMs))
		}
	}
}

func (r *Rooms) keepLocked(run *encodeRun, playheadMs int64) bool {
	if run.err != nil {
		return r.now().Sub(run.failedAt) < RunRetryMs*time.Millisecond
	}
	return KeepRun(run.span(), playheadMs)
}

func (r *Rooms) startLocked(roomID string, source Source, track encode.Track, startMs int64) *encodeRun {
	ctx, cancel := context.WithCancel(context.Background())
	id := rand.Text()
	run := &encodeRun{
		id: id, track: track, startMs: startMs,
		dir: filepath.Join(r.dir, id), cancel: cancel, done: make(chan struct{}), startedAt: r.now(),
	}
	log.Printf("Room %s: run %s cho %s từ %d ms", roomID, id, track.ID, startMs)
	go func() {
		defer close(run.done)
		err := r.produce(ctx, roomID, source, run)
		r.mu.Lock()
		defer r.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		run.finished, run.slow = err == nil, false
		if err != nil {
			run.err, run.failedAt = err, r.now()
			log.Printf("Room %s: run %s cho %s hỏng: %v", roomID, id, track.ID, err)
		}
		r.wakeLocked()
	}()
	return run
}

func (r *Rooms) produce(ctx context.Context, roomID string, source Source, run *encodeRun) error {
	if err := os.MkdirAll(run.dir, 0o755); err != nil {
		return err
	}
	stream, reader, init, fragment, err := r.openAtOrBefore(ctx, source, run)
	if stream != nil {
		defer stream.Close()
	}
	if errors.Is(err, io.EOF) {
		return nil // Không có gì từ điểm này tới hết file.
	}
	if err != nil {
		return err
	}
	for index := 0; ; index++ {
		if err := os.WriteFile(run.segmentPath(index), fragment.Data, 0o644); err != nil {
			return fmt.Errorf("ghi cache: %w", err)
		}
		if err := r.publishAndThrottle(ctx, roomID, source, run, init, fragment); err != nil {
			return err
		}
		if fragment, err = reader.Next(); errors.Is(err, io.EOF) {
			return nil
		} else if err != nil {
			return err
		}
	}
}

// openAtOrBefore mở luồng và đọc fragment đầu tiên, lùi điểm seek khi file cho ra đoạn đầu muộn hơn điểm xin. Lùi mà không
// sớm hơn thì track vào muộn thật, dùng luôn.
func (r *Rooms) openAtOrBefore(ctx context.Context, source Source, run *encodeRun) (
	stream io.ReadCloser, reader *FragmentReader, init []byte, first Fragment, err error,
) {
	startS := float64(source.StartTimeMs) / 1000
	previousS := 0.0
	for attempt := int64(0); ; attempt++ {
		seekMs := max(0, run.startMs-attempt*seekBackStepMs)
		stream, err = r.open(ctx, run.track, source.Path, seekMs)
		if err != nil {
			return nil, nil, nil, Fragment{}, err
		}
		reader = NewFragmentReader(stream)
		if init, err = reader.Init(); err != nil {
			return stream, reader, nil, Fragment{}, err
		}
		if first, err = reader.Next(); err != nil {
			return stream, reader, nil, Fragment{}, err
		}
		late := toMs(first.StartS-startS) > run.startMs+lateStartMs
		improving := attempt == 0 || first.StartS < previousS
		if late && improving && seekMs > 0 && attempt < seekBackAttempts {
			previousS = first.StartS
			stream.Close()
			continue
		}
		seekS := startS + float64(seekMs)/1000
		return stream, reader, init, first, r.check(ctx, run.track, source.Path, seekS, first.StartS)
	}
}

// publishAndThrottle đưa đoạn vừa ghi cho Viewer, rồi chờ khi đã đi trước playhead đủ xa.
func (r *Rooms) publishAndThrottle(
	ctx context.Context, roomID string, source Source, run *encodeRun, init []byte, fragment Fragment,
) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	startS := float64(source.StartTimeMs) / 1000
	run.init = init
	run.segments = append(run.segments, heldSegment{
		startMs: toMs(fragment.StartS - startS), endMs: toMs(fragment.EndS - startS), keyframe: fragment.Keyframe,
	})
	throttledAt := r.now()
	activeMs := (throttledAt.Sub(run.startedAt) - run.throttled).Milliseconds()
	if len(run.segments) == 1 {
		// Đo từ đoạn đầu tiên: thời gian ffmpeg mở file không phải tốc độ mã hoá.
		run.pace = paceWindow{activeMs, run.producedToMs() - run.startMs}
	} else if slow, ok := run.pace.slow(activeMs, run.producedToMs()-run.startMs); ok {
		run.slow = slow && run.track.TranscodesVideo()
	}
	defer func() { run.throttled += r.now().Sub(throttledAt) }()
	r.wakeLocked()
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if ShouldProduce(run.producedToMs(), r.playheadLocked(r.rooms[roomID])) {
			return nil
		}
		changed := r.changed
		r.mu.Unlock()
		select {
		case <-changed:
		case <-ctx.Done():
		}
		r.mu.Lock()
	}
}

func toMs(seconds float64) int64 { return int64(math.Round(seconds * 1000)) }

func (run *encodeRun) segmentPath(index int) string {
	return filepath.Join(run.dir, strconv.Itoa(index)+".m4s")
}

func (run *encodeRun) producedToMs() int64 {
	if len(run.segments) == 0 {
		return run.startMs
	}
	return run.segments[len(run.segments)-1].endMs
}

func (run *encodeRun) span() RunSpan {
	from := run.startMs
	if len(run.segments) > 0 {
		if first := run.segments[0].startMs; run.removed > 0 || first < from {
			from = first
		}
	}
	return RunSpan{HeldFromMs: from, ProducedToMs: run.producedToMs(), Finished: run.finished}
}

func (run *encodeRun) whenMissing() error {
	if run.finished {
		return ErrEndOfTrack
	}
	return ErrPending
}

func (run *encodeRun) open(i int) (*Segment, error) {
	held := run.segments[i]
	file, err := os.Open(run.segmentPath(run.removed + i))
	if err != nil {
		return nil, &RunError{err}
	}
	return &Segment{
		RunID: run.id, Index: run.removed + i,
		StartMs: held.startMs, EndMs: held.endMs, Keyframe: held.keyframe, Slow: run.slow, File: file,
	}, nil
}

// dropBefore xoá đoạn cũ nhưng giữ từ keyframe gần nhất trước mốc: thiếu nó thì các đoạn sau không giải mã được.
func (run *encodeRun) dropBefore(ms int64) {
	keep := 0
	for i, segment := range run.segments {
		if segment.startMs > ms {
			break
		}
		if segment.keyframe {
			keep = i
		}
	}
	for i := range keep {
		_ = os.Remove(run.segmentPath(run.removed + i))
	}
	run.segments = run.segments[keep:]
	run.removed += keep
}

func (run *encodeRun) stop() {
	run.cancel()
	go func() {
		<-run.done
		_ = os.RemoveAll(run.dir)
	}()
}

func stopRuns(current *room) {
	for id, run := range current.runs {
		run.stop()
		delete(current.runs, id)
	}
}
