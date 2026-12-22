package stream

import (
	"fmt"
	"sort"
	"time"
)

// VariantKey nhận dạng một Variant đang mã hoá (docs/research/transcode-variants.md §6). Không chứa Viewer: hai
// Viewer cùng máy xem cùng file phải dùng chung một encoder.
type VariantKey struct {
	SourceID      string
	VideoHeight   int
	VideoCodec    string
	AudioTrackID  string
	AudioCodec    string
	AudioChannels int
	HdrMode       string
}

// VariantSpec là thông số thật của một Variant, dùng để gọi tên trên UI thay vì nhãn trừu tượng (quality.md mục 5).
type VariantSpec struct {
	Key        VariantKey
	Width      int
	Height     int
	Fps        float64
	BitrateBps int64
	IsOriginal bool
}

// Label gọi Variant bằng thông số thật của nó.
func (v VariantSpec) Label() string {
	if v.IsOriginal {
		return fmt.Sprintf("Original %dp%g", v.Height, v.Fps)
	}
	return fmt.Sprintf("%dp%g %s", v.Height, v.Fps, v.Key.VideoCodec)
}

// ViewerLimit là mức máy một Viewer giải mã được, dò theo từng track (quality.md mục 10). Phía trình duyệt dò bằng
// mediaCapabilities rồi gửi lên; media server chỉ so sánh.
type ViewerLimit struct {
	MaxHeight        int
	MaxFps           float64
	VideoCodecs      []string
	AudioCodecs      []string
	MaxAudioChannels int
	SupportsHdr      bool
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

// Allows nói máy Viewer này có phát được Variant đó không. Giới hạn nào bỏ trống (0, rỗng) thì không chặn, để lúc chưa
// dò được không tự hạ chất lượng ai (quality.md mục 10: dò được gì mới quyết cái đó).
func (l ViewerLimit) Allows(v VariantSpec) bool {
	if l.MaxHeight > 0 && v.Height > l.MaxHeight {
		return false
	}
	if l.MaxFps > 0 && v.Fps > l.MaxFps+0.001 {
		return false
	}
	if len(l.VideoCodecs) > 0 && !contains(l.VideoCodecs, v.Key.VideoCodec) {
		return false
	}
	if len(l.AudioCodecs) > 0 && !contains(l.AudioCodecs, v.Key.AudioCodec) {
		return false
	}
	if l.MaxAudioChannels > 0 && v.Key.AudioChannels > l.MaxAudioChannels {
		return false
	}
	return l.SupportsHdr || v.Key.HdrMode == "" || v.Key.HdrMode == "sdr"
}

// ClampToOriginal hạ một Variant yêu cầu xuống không vượt Original: không upscale, không Variant nào cao hơn Original
// (quality.md mục 4). Xin cao bằng hoặc hơn Original thì nhận chính Original.
func ClampToOriginal(original VariantSpec, wanted VariantSpec) VariantSpec {
	if wanted.Height >= original.Height {
		return original
	}
	if wanted.Fps > original.Fps && original.Fps > 0 {
		wanted.Fps = original.Fps
	}
	wanted.Width = wanted.Height * original.Width / max(original.Height, 1)
	wanted.IsOriginal = false
	return wanted
}

// DeriveLadder dựng tập Variant từ Original thay vì ladder cố định (quality.md mục 4): mỗi mức yêu cầu được hạ về
// không quá Original, trùng khoá thì gộp, Original luôn có mặt và đứng đầu.
func DeriveLadder(original VariantSpec, requested []VariantSpec) []VariantSpec {
	original.IsOriginal = true
	byKey := map[VariantKey]VariantSpec{original.Key: original}
	for _, want := range requested {
		if want.Height <= 0 {
			continue
		}
		clamped := ClampToOriginal(original, want)
		if existing, ok := byKey[clamped.Key]; !ok || clamped.BitrateBps > existing.BitrateBps {
			byKey[clamped.Key] = clamped
		}
	}
	ladder := make([]VariantSpec, 0, len(byKey))
	for _, spec := range byKey {
		ladder = append(ladder, spec)
	}
	sort.Slice(ladder, func(i, j int) bool {
		if ladder[i].Height != ladder[j].Height {
			return ladder[i].Height > ladder[j].Height
		}
		if ladder[i].Fps != ladder[j].Fps {
			return ladder[i].Fps > ladder[j].Fps
		}
		return ladder[i].Key.VideoCodec < ladder[j].Key.VideoCodec
	})
	return ladder
}

// AcquireKind là kết quả khi một Viewer xin một Variant.
type AcquireKind string

const (
	// AcquireRunning: Variant đã chạy sẵn, gắn Viewer vào.
	AcquireRunning AcquireKind = "running"
	// AcquireStart: chưa có, còn slot mã hoá, khởi động encoder mới.
	AcquireStart AcquireKind = "start"
	// AcquireShared: hết slot, dùng chung Variant đang chạy thấp hơn mức xin.
	AcquireShared AcquireKind = "shared"
	// AcquireSkip: hết slot và không có Variant đang chạy nào máy Viewer phát được.
	AcquireSkip AcquireKind = "skip"
)

// AcquireDecision là Variant Viewer nhận được và lý do, để UI luôn hiện kèm lý do khi không được mức mong muốn
// (quality.md mục 10, 21, 24).
type AcquireDecision struct {
	Kind    AcquireKind
	Variant VariantSpec
	Reason  string
}

type runningVariant struct {
	spec      VariantSpec
	viewers   map[string]struct{}
	idleSince time.Time
}

// VariantRegistry là sổ Variant đang mã hoá của một Room: đếm tham chiếu theo VariantKey, giới hạn số slot, và giữ
// encoder sống thêm một grace period sau khi người cuối rời (transcode-variants.md §6).
type VariantRegistry struct {
	maxSlots int
	grace    time.Duration
	now      func() time.Time
	variants map[VariantKey]*runningVariant
	byViewer map[string]VariantKey
}

// NewVariantRegistry tạo sổ cho một Room. grace là thời gian giữ encoder sau khi hết người xem.
func NewVariantRegistry(maxSlots int, grace time.Duration, now func() time.Time) *VariantRegistry {
	if now == nil {
		now = time.Now
	}
	return &VariantRegistry{
		maxSlots: maxSlots,
		grace:    grace,
		now:      now,
		variants: map[VariantKey]*runningVariant{},
		byViewer: map[string]VariantKey{},
	}
}

// Running trả các Variant đang chạy, cao xuống thấp.
func (r *VariantRegistry) Running() []VariantSpec {
	specs := make([]VariantSpec, 0, len(r.variants))
	for _, running := range r.variants {
		specs = append(specs, running.spec)
	}
	sort.Slice(specs, func(i, j int) bool {
		if specs[i].Height != specs[j].Height {
			return specs[i].Height > specs[j].Height
		}
		return specs[i].Fps > specs[j].Fps
	})
	return specs
}

// Acquire cấp Variant cho một Viewer: có sẵn thì dùng, còn slot thì mở mới, hết slot thì dùng chung bản đang chạy
// không cao hơn mức máy Viewer xem được, không có thì Skip. Không bao giờ trả về Variant cao hơn Original.
func (r *VariantRegistry) Acquire(viewerID string, original VariantSpec, wanted VariantSpec, limit ViewerLimit) AcquireDecision {
	wanted = ClampToOriginal(original, wanted)

	if running, ok := r.variants[wanted.Key]; ok && limit.Allows(running.spec) {
		r.attach(viewerID, running)
		return AcquireDecision{Kind: AcquireRunning, Variant: running.spec}
	}

	if len(r.variants) < r.maxSlots {
		running := &runningVariant{spec: wanted, viewers: map[string]struct{}{}}
		r.variants[wanted.Key] = running
		r.attach(viewerID, running)
		return AcquireDecision{Kind: AcquireStart, Variant: wanted, Reason: "Bắt đầu mã hoá mức bạn cần."}
	}

	best, ok := r.bestSharedLocked(wanted, limit)
	if !ok {
		return AcquireDecision{
			Kind: AcquireSkip,
			Reason: "Server đã dùng hết slot mã hoá và không có Variant đang chạy nào máy bạn phát được; " +
				"bạn bị bỏ qua thay vì phải chờ (quality.md mục 24).",
		}
	}
	r.attach(viewerID, best)
	return AcquireDecision{
		Kind:    AcquireShared,
		Variant: best.spec,
		Reason: fmt.Sprintf(
			"Server đang mã hoá tối đa; bạn xem %s thay vì %s để không ai phải chờ.",
			best.spec.Label(), wanted.Label()),
	}
}

// bestSharedLocked chọn Variant đang chạy tốt nhất mà Viewer phát được và không cao hơn mức họ xin.
func (r *VariantRegistry) bestSharedLocked(wanted VariantSpec, limit ViewerLimit) (*runningVariant, bool) {
	var best *runningVariant
	for _, running := range r.variants {
		if running.spec.Height > wanted.Height {
			continue
		}
		if !limit.Allows(running.spec) {
			continue
		}
		if best == nil || running.spec.Height > best.spec.Height ||
			(running.spec.Height == best.spec.Height && running.spec.Fps > best.spec.Fps) {
			best = running
		}
	}
	return best, best != nil
}

func (r *VariantRegistry) attach(viewerID string, running *runningVariant) {
	if previous, ok := r.byViewer[viewerID]; ok && previous != running.spec.Key {
		r.detach(viewerID)
	}
	running.viewers[viewerID] = struct{}{}
	running.idleSince = time.Time{}
	r.byViewer[viewerID] = running.spec.Key
}

// Release bỏ Viewer khỏi Variant của họ; encoder sống tiếp tới hết grace period.
func (r *VariantRegistry) Release(viewerID string) {
	r.detach(viewerID)
}

func (r *VariantRegistry) detach(viewerID string) {
	key, ok := r.byViewer[viewerID]
	if !ok {
		return
	}
	delete(r.byViewer, viewerID)
	running, ok := r.variants[key]
	if !ok {
		return
	}
	delete(running.viewers, viewerID)
	if len(running.viewers) == 0 {
		running.idleSince = r.now()
	}
}

// Expire dừng các encoder đã rỗng người quá grace period và trả về các Variant vừa dừng.
func (r *VariantRegistry) Expire() []VariantSpec {
	now := r.now()
	var stopped []VariantSpec
	for key, running := range r.variants {
		if len(running.viewers) > 0 || running.idleSince.IsZero() {
			continue
		}
		if now.Sub(running.idleSince) < r.grace {
			continue
		}
		stopped = append(stopped, running.spec)
		delete(r.variants, key)
	}
	return stopped
}
