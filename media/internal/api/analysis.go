package api

import (
	"context"
	"os"
	"sync"
	"time"

	"github.com/vantai162/Beko/media/internal/analysis"
)

// Fingerprint nhận ra "file không đổi": đường dẫn, kích thước và mtime. Cùng ba thứ đó thì nội dung coi như cũ, nên
// kết quả đã lưu dùng lại được (quality.md mục 13: phân tích khi thêm file, không phân tích lại mỗi lần mở).
type Fingerprint struct {
	Path    string
	Size    int64
	ModTime int64
}

func FingerprintOf(path string) (Fingerprint, error) {
	info, err := os.Stat(path)
	if err != nil {
		return Fingerprint{}, err
	}
	return Fingerprint{Path: path, Size: info.Size(), ModTime: info.ModTime().UnixNano()}, nil
}

// AnalysisCache là Analyzer có nhớ kết quả theo Fingerprint, giữ trong RAM của media server. Coordinator cũng lưu
// kết quả trong beko.db (sống qua restart); cache này chỉ tránh chạy ffprobe hai lần cho cùng file trong một phiên.
type AnalysisCache struct {
	Tools analysis.Tools
	Now   func() time.Time

	mu      sync.Mutex
	entries map[Fingerprint]AnalyzeResponse
}

func NewAnalysisCache(tools analysis.Tools, now func() time.Time) *AnalysisCache {
	if now == nil {
		now = time.Now
	}
	return &AnalysisCache{Tools: tools, Now: now, entries: map[Fingerprint]AnalyzeResponse{}}
}

func (c *AnalysisCache) Analyze(
	ctx context.Context,
	path string,
	forceIdet bool,
	bitrateHeavyBps int64,
) (AnalyzeResponse, error) {
	fingerprint, err := FingerprintOf(path)
	if err != nil {
		return AnalyzeResponse{}, err
	}

	c.mu.Lock()
	cached, hit := c.entries[fingerprint]
	c.mu.Unlock()
	// forceIdet và ngưỡng bitrate đổi cách phân tích, nên chỉ dùng lại kết quả khi cả hai như lúc đầu.
	if hit && cached.ForceIdet == forceIdet && cached.BitrateHeavyBps == bitrateHeavyBps {
		return cached, nil
	}

	result, err := analysis.Run(ctx, c.Tools, path, bitrateHeavyBps, forceIdet)
	if err != nil {
		return AnalyzeResponse{}, err
	}
	response := FromResult(path, result, c.Now().UnixMilli())
	response.ForceIdet = forceIdet
	response.BitrateHeavyBps = bitrateHeavyBps
	c.mu.Lock()
	c.entries[fingerprint] = response
	c.mu.Unlock()
	return response, nil
}

// FromResult chép kết quả phân tích sang contract của API.
func FromResult(path string, result analysis.Result, analyzedAtMs int64) AnalyzeResponse {
	response := AnalyzeResponse{
		Path:         path,
		FormatName:   result.FormatName,
		DurationMs:   result.DurationMs,
		StartTimeMs:  result.StartTimeMs,
		AnalyzedAtMs: analyzedAtMs,
		Fps: FpsVerdict{
			TrueFps:        result.Fps.TrueFps,
			ClaimedFps:     result.Fps.ClaimedFps,
			Kind:           string(result.Fps.Kind),
			Tier:           string(result.Fps.Tier),
			FieldOrder:     result.Fps.FieldOrder,
			FramesAnalyzed: result.Fps.FramesAnalyzed,
			TelecineFrames: result.Fps.TelecineFrames,
		},
		Audio:     make([]AudioTrack, 0, len(result.Audio)),
		Subtitles: make([]SubtitleTrack, 0, len(result.Subtitles)),
		Warnings:  make([]CostWarning, 0, len(result.Warnings)),
	}
	if result.Video != nil {
		response.Video = &VideoTrack{
			Codec:      result.Video.Codec,
			Width:      result.Video.Width,
			Height:     result.Video.Height,
			PixFmt:     result.Video.PixFmt,
			Hdr:        result.Video.Hdr,
			Interlaced: result.Video.Interlaced,
			BitrateBps: result.Video.BitrateBps,
			Profile:    result.Video.Profile,
			Level:      result.Video.Level,
		}
	}
	for _, track := range result.Audio {
		response.Audio = append(response.Audio, AudioTrack{Codec: track.Codec, Channels: track.Channels, Language: track.Language})
	}
	for _, track := range result.Subtitles {
		response.Subtitles = append(response.Subtitles, SubtitleTrack{Codec: track.Codec, Language: track.Language})
	}
	for _, warning := range result.Warnings {
		response.Warnings = append(response.Warnings, CostWarning{Kind: string(warning.Kind), Detail: warning.Detail})
	}
	return response
}
