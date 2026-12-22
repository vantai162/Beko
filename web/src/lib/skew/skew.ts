// Đo Skew từ thời điểm frame lên màn hình (docs/research/skew-measurement.md).
// Skew của other so với reference = lúc other hiện một frame − lúc reference hiện chính frame đó (dương: other chậm hơn).

export type FrameSample = {
  // PTS của frame (rVFC mediaTime, đổi ra ms). Cùng PTS = cùng frame giữa các Viewer xem cùng Media File.
  mediaTimeMs: number;
  // Lúc frame dự kiến hiện lên (rVFC expectedDisplayTime), đã đổi sang đồng hồ server (UTC epoch ms).
  presentedAtMs: number;
};

export type SkewSummary = { count: number; mean: number; p50: number; p99: number; maxAbs: number };

// Hai frame cách nhau quá khoảng này trên timeline phim thì không nội suy qua (seek, frame bị bỏ hàng loạt).
export const MAX_INTERPOLATION_GAP_MS = 250;

// Mẫu tham chiếu cho một cửa sổ, đúng phần coordinator còn giữ khi tính cửa sổ đó (TelemetryService.ComputeWindowsLocked):
// từ 2 × MAX_INTERPOLATION_GAP_MS trước mép đầu, tới SkewWindowLatenessMs (MaxCommandLeadMs 3 000 + 1 000) sau mép cuối.
// Phân tích lại cả timeline mà không giới hạn thì sau một lần seek lùi, mẫu bị ghép với lần phát trước của cùng frame.
export const WINDOW_KEEP_BEFORE_MS = 2 * MAX_INTERPOLATION_GAP_MS;
export const WINDOW_LATENESS_MS = 4_000;

export function windowReference(samples: readonly FrameSample[], startMs: number, windowMs: number): FrameSample[] {
  return samples.filter(
    (s) =>
      s.presentedAtMs >= startMs - WINDOW_KEEP_BEFORE_MS && s.presentedAtMs < startMs + windowMs + WINDOW_LATENESS_MS,
  );
}

const frameKey = (mediaTimeMs: number) => Math.round(mediaTimeMs * 1000);

export function matchedFrameSkewMs(reference: readonly FrameSample[], other: readonly FrameSample[]): number[] {
  const shownAt = new Map(reference.map((s) => [frameKey(s.mediaTimeMs), s.presentedAtMs]));
  const skews: number[] = [];
  for (const s of other) {
    const referenceAt = shownAt.get(frameKey(s.mediaTimeMs));
    if (referenceAt !== undefined) {
      skews.push(s.presentedAtMs - referenceAt);
    }
  }
  return skews;
}

// Dùng khi hai bên không báo cùng các frame (lấy mẫu thưa, frame bị bỏ): ước lượng lúc reference hiện frame đó bằng
// nội suy tuyến tính giữa hai mẫu kề của reference.
export function interpolatedSkewMs(
  reference: readonly FrameSample[],
  other: readonly FrameSample[],
  maxGapMs = MAX_INTERPOLATION_GAP_MS,
): number[] {
  const sorted = [...reference].sort((a, b) => a.mediaTimeMs - b.mediaTimeMs);
  const skews: number[] = [];
  for (const s of other) {
    const i = upperBound(sorted, s.mediaTimeMs);
    if (i === 0 || i === sorted.length) {
      continue;
    }
    const before = sorted[i - 1];
    const after = sorted[i];
    const span = after.mediaTimeMs - before.mediaTimeMs;
    if (span > maxGapMs) {
      continue;
    }
    const fraction = span === 0 ? 0 : (s.mediaTimeMs - before.mediaTimeMs) / span;
    const referenceAt = before.presentedAtMs + fraction * (after.presentedAtMs - before.presentedAtMs);
    skews.push(s.presentedAtMs - referenceAt);
  }
  return skews;
}

// Lấy mẫu đều: giữ mẫu đầu tiên trong mỗi khoảng intervalMs theo thời điểm hiện frame.
export function sampleEvery(samples: readonly FrameSample[], intervalMs: number): FrameSample[] {
  const kept: FrameSample[] = [];
  let nextAt = -Infinity;
  for (const s of samples) {
    if (s.presentedAtMs >= nextAt) {
      kept.push(s);
      nextAt = s.presentedAtMs + intervalMs;
    }
  }
  return kept;
}

export function summarize(values: readonly number[]): SkewSummary {
  if (values.length === 0) {
    return { count: 0, mean: NaN, p50: NaN, p99: NaN, maxAbs: NaN };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.round((p / 100) * (sorted.length - 1)))];
  return {
    count: sorted.length,
    mean: sorted.reduce((sum, v) => sum + v, 0) / sorted.length,
    p50: at(50),
    p99: at(99),
    maxAbs: Math.max(Math.abs(sorted[0]), Math.abs(sorted[sorted.length - 1])),
  };
}

function upperBound(sorted: readonly FrameSample[], mediaTimeMs: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].mediaTimeMs <= mediaTimeMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}
