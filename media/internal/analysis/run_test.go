package analysis

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
)

// manifestFile là một mục trong testdata/media/manifest.json (#50); fps nằm trong track hình.
type manifestFile struct {
	ID    string `json:"id"`
	File  string `json:"file"`
	Video struct {
		Fps  string `json:"fps"`
		Kind string `json:"fpsKind"`
	} `json:"video"`
}

type manifest struct {
	Files []manifestFile `json:"files"`
}

func hasKind(result Result, kind WarningKind) bool {
	return slices.ContainsFunc(result.Warnings, func(w Warning) bool { return w.Kind == kind })
}

// TestRunMatchesManifest chạy đủ ba tầng trên bộ file test #50 và so fps thật với đáp án của manifest.
// Bỏ qua khi không có ffprobe/ffmpeg hoặc chưa tạo file test (CI không tải media).
func TestRunMatchesManifest(t *testing.T) {
	tools := DefaultTools(os.Getenv)
	if _, err := exec.LookPath(tools.FFprobe); err != nil {
		t.Skip("không có ffprobe")
	}
	if _, err := exec.LookPath(tools.FFmpeg); err != nil {
		t.Skip("không có ffmpeg")
	}
	root := os.Getenv("BEKO_TESTDATA_DIR")
	if root == "" {
		root = filepath.Join("..", "..", "..", "testdata", "media")
	}
	raw, err := os.ReadFile(filepath.Join(root, "manifest.json"))
	if err != nil {
		t.Skipf("không đọc được manifest: %v", err)
	}
	var m manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("manifest hỏng: %v", err)
	}

	checked := 0
	for _, entry := range m.Files {
		path := filepath.Join(root, "out", entry.File)
		if _, err := os.Stat(path); err != nil {
			continue
		}
		checked++
		t.Run(entry.ID, func(t *testing.T) {
			result, err := Run(context.Background(), tools, path, 40_000_000, false)
			if err != nil {
				t.Fatalf("Run: %v", err)
			}
			want := ParseRational(entry.Video.Fps)
			wantKind := FpsKind(entry.Video.Kind)
			if entry.Video.Kind == "" {
				wantKind = FpsCFR
			}
			switch wantKind {
			case FpsCFR:
				// File CFR: fps thật phải bằng fps danh nghĩa của manifest. Ngoại lệ duy nhất là telecine: container
				// khai 29.97 cfr nhưng nội dung thật 23.976 ([F1]), nên phát hiện được telecine là đúng.
				detectedTelecine := result.Fps.Kind == FpsTelecine && math.Abs(result.Fps.TrueFps-want*4/5) <= 0.05
				if !detectedTelecine && math.Abs(result.Fps.TrueFps-want) > 0.05 {
					t.Errorf("trueFps = %.3f, want %.3f (%s)", result.Fps.TrueFps, want, entry.Video.Fps)
				}
			case FpsVFR:
				// File VFR: manifest ghi fps danh nghĩa, còn fps thật là trung bình đo được (19.161 theo [F2] của
				// media-analysis-fps.md), nên chỉ kiểm loại VFR và rằng nó khác fps danh nghĩa đủ rõ.
				if math.Abs(result.Fps.TrueFps-want) <= 0.05 {
					t.Errorf("VFR nhưng trueFps %.3f trùng fps danh nghĩa %.3f: phép đo không phân biệt được", result.Fps.TrueFps, want)
				}
			case FpsTelecine:
				// Telecine: container khai 29.97 nhưng nội dung thật là 23.976 = 29.97 × 4/5 ([F1]).
				if math.Abs(result.Fps.TrueFps-want*4/5) > 0.05 {
					t.Errorf("trueFps = %.3f, want %.3f (%.3f × 4/5)", result.Fps.TrueFps, want*4/5, want)
				}
			}
			if result.Fps.Kind != wantKind && !(wantKind == FpsCFR && result.Fps.Kind == FpsTelecine) {
				t.Errorf("kind = %s, want %s", result.Fps.Kind, wantKind)
			}
			// Telecine: container khai sai fps nên Host phải được báo.
			if result.Fps.Kind == FpsTelecine && !hasKind(result, WarnTelecine) {
				t.Errorf("telecine nhưng thiếu cảnh báo: %v", result.Warnings)
			}
			// Lệch fps khai vs thật ở mọi trường hợp khác cũng phải cảnh báo, không im lặng.
			if result.Fps.TrueFps > 0 && math.Abs(result.Fps.ClaimedFps-result.Fps.TrueFps)/result.Fps.TrueFps > FpsClaimMismatchRatio &&
				!hasKind(result, WarnClaimMismatch) && result.Fps.Kind != FpsTelecine {
				t.Errorf("lệch fps khai %.3f vs thật %.3f nhưng thiếu cảnh báo", result.Fps.ClaimedFps, result.Fps.TrueFps)
			}
		})
	}
	if checked == 0 {
		t.Skip("chưa có file test: chạy scripts/test-media.sh")
	}
}
