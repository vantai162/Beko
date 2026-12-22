package encode

import (
	"slices"
	"strings"
	"testing"
	"time"
)

// Lệnh ffmpeg phải không bao giờ upscale và dùng đúng tham số chất lượng đã đo.
func TestBuildArgsNeverUpscalesAndUsesMeasuredQuality(t *testing.T) {
	args := BuildArgs(Job{Path: "in.mkv", OutputPath: "out.mp4", TargetHeight: 720, Backend: BackendCpu})
	joined := strings.Join(args, " ")

	if !strings.Contains(joined, "scale=-2:720") {
		t.Errorf("phải scale chiều cao cố định, giữ tỉ lệ: %s", joined)
	}
	if strings.Contains(joined, "2160") {
		t.Errorf("không được xin mức cao hơn: %s", joined)
	}
	for _, want := range []string{"-crf 23", "-c:v libx264", "out.mp4"} {
		if !strings.Contains(joined, want) {
			t.Errorf("thiếu %q trong %s", want, joined)
		}
	}

	nvenc := strings.Join(BuildArgs(Job{TargetHeight: 720, Backend: BackendNvenc, OutputPath: "o.mp4"}), " ")
	if !strings.Contains(nvenc, "h264_nvenc") || !strings.Contains(nvenc, "-cq 23") {
		t.Errorf("NVENC phải dùng chất lượng không đổi -cq 23: %s", nvenc)
	}
}

// Một việc chạy đúng một lần dù xin hai lần cùng ID, và trạng thái đi từ queued/running tới done.
func TestRunnerRunsOncePerJobAndReportsDone(t *testing.T) {
	var runs int
	done := make(chan Job)
	runner := NewTestRunner(func(job Job) error {
		runs++
		done <- job
		return nil
	})

	job := Job{ID: "job-1", TargetHeight: 720, Backend: BackendCpu}
	first := runner.Start(job)
	second := runner.Start(job)

	if first.ID != second.ID {
		t.Fatalf("cùng ID phải trả cùng việc: %q vs %q", first.ID, second.ID)
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("việc không chạy nền")
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if status, _ := runner.Status("job-1"); status.State == StateDone {
			if runs != 1 {
				t.Fatalf("chạy %d lần, muốn đúng 1", runs)
			}
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("việc không về done")
}

// Lỗi khi chạy phải được ghi lại kèm lý do, không im lặng.
func TestRunnerRecordsFailureReason(t *testing.T) {
	runner := NewTestRunner(func(Job) error { return errFake })

	runner.Start(Job{ID: "job-fail", TargetHeight: 720, Backend: BackendCpu})

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if status, _ := runner.Status("job-fail"); status.State == StateFailed {
			if !strings.Contains(status.Reason, "hết dung lượng") {
				t.Errorf("lý do = %q, muốn chứa lỗi thật", status.Reason)
			}
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("việc lỗi không được ghi lại")
}

// Nhãn gọi bằng thông số thật (quality.md mục 5).
func TestJobLabelUsesRealSpecs(t *testing.T) {
	labels := []string{
		Job{TargetHeight: 720, Backend: BackendCpu}.Label(),
		Job{TargetHeight: 1080, Backend: BackendNvenc}.Label(),
	}
	for _, label := range labels {
		if label == "" || label == "Cao" || label == "Thấp" {
			t.Errorf("nhãn phải là thông số thật, nhận %q", label)
		}
	}
	if !slices.Equal(labels, []string{"720p libx264", "1080p h264_nvenc"}) {
		t.Errorf("nhãn = %v", labels)
	}
}

type fakeError struct{}

func (fakeError) Error() string { return "hết dung lượng đĩa" }

var errFake = fakeError{}
