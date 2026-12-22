package encode

import (
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"sync"
)

// Trạng thái một việc tạo trước; cùng chuỗi với server/Beko.Server/Domain/PreEncodePolicy.cs.
const (
	StateQueued  = "queued"
	StateRunning = "running"
	StateDone    = "done"
	StateFailed  = "failed"
)

// Job là một việc tạo trước Variant cho một file.
type Job struct {
	ID             string
	Path           string
	OutputPath     string
	TargetHeight   int
	OriginalHeight int
	DurationMs     int64
	Backend        Backend
	State          string
	Reason         string
	Estimate       Estimate
}

// BuildArgs dựng tham số ffmpeg cho một việc tạo trước. Hàm thuần để test không cần chạy ffmpeg.
//
// Không bao giờ upscale (quality.md mục 4): chiều cao ra đúng TargetHeight, đã được hạ về Original trước đó;
// chiều rộng theo tỉ lệ gốc và làm tròn về số chẵn vì H.264 4:2:0 cần kích thước chẵn.
func BuildArgs(job Job) []string {
	args := []string{
		"-hide_banner", "-loglevel", "error", "-y",
		"-i", job.Path,
		"-map", "0:v:0", "-map", "0:a:0?",
		"-vf", fmt.Sprintf("scale=-2:%d:flags=bicubic", job.TargetHeight),
		"-c:v", string(job.Backend),
	}
	switch job.Backend {
	case BackendNvenc:
		args = append(args, "-preset", "p5", "-rc", "vbr", "-cq", strconv.Itoa(QualityValue), "-b:v", "0")
	case BackendQsv:
		args = append(args, "-preset", "veryfast", "-global_quality", strconv.Itoa(QualityValue))
	default:
		args = append(args, "-preset", "veryfast", "-crf", strconv.Itoa(QualityValue))
	}
	return append(args, "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", job.OutputPath)
}

// QualityValue là mức chất lượng không đổi khi tạo trước: CRF/CQ 23, mức đã đo ở [M1][M2].
const QualityValue = 23

// Label gọi việc tạo trước bằng thông số thật, không dùng nhãn trừu tượng (quality.md mục 5).
func (j Job) Label() string {
	return fmt.Sprintf("%dp %s", j.TargetHeight, j.Backend)
}

// Runner giữ các việc tạo trước của một media server và chạy chúng nền, tuần tự để không giành slot mã hoá với
// việc đang phát (quality.md mục 24).
type Runner struct {
	mu   sync.Mutex
	jobs map[string]*Job
	// run thực thi một việc; test thay bằng hàm giả, không cần ffmpeg.
	run func(Job) error
}

// NewRunner tạo runner chạy ffmpeg thật.
func NewRunner(ffmpeg string) *Runner {
	if ffmpeg == "" {
		ffmpeg = "ffmpeg"
	}
	return &Runner{
		jobs: map[string]*Job{},
		run: func(job Job) error {
			cmd := exec.Command(ffmpeg, BuildArgs(job)...)
			var stderr strings.Builder
			cmd.Stderr = &stderr
			if err := cmd.Run(); err != nil {
				if detail := strings.TrimSpace(stderr.String()); detail != "" {
					return fmt.Errorf("%w: %s", err, detail)
				}
				return err
			}
			return nil
		},
	}
}

// NewTestRunner tạo runner với hàm chạy thay thế.
func NewTestRunner(run func(Job) error) *Runner {
	if run == nil {
		run = func(Job) error { return nil }
	}
	return &Runner{jobs: map[string]*Job{}, run: run}
}

// Start nhận một việc đã có ước tính và chạy nó ở nền. Trùng ID thì trả việc cũ, không chạy hai lần.
func (r *Runner) Start(job Job) Job {
	r.mu.Lock()
	if existing, ok := r.jobs[job.ID]; ok {
		snapshot := *existing
		r.mu.Unlock()
		return snapshot
	}
	job.State = StateQueued
	stored := &job
	r.jobs[job.ID] = stored
	snapshot := *stored
	r.mu.Unlock()

	go r.execute(job.ID)
	return snapshot
}

func (r *Runner) execute(id string) {
	r.mu.Lock()
	job := r.jobs[id]
	if job == nil {
		r.mu.Unlock()
		return
	}
	job.State = StateRunning
	running := *job
	r.mu.Unlock()

	err := r.run(running)

	r.mu.Lock()
	defer r.mu.Unlock()
	if current := r.jobs[id]; current != nil {
		if err != nil {
			current.State = StateFailed
			current.Reason = err.Error()
			return
		}
		current.State = StateDone
	}
}

// Status trả trạng thái hiện tại của một việc.
func (r *Runner) Status(id string) (Job, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	job, ok := r.jobs[id]
	if !ok {
		return Job{}, false
	}
	return *job, true
}
