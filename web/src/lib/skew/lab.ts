// Thống kê của lab nhiều Viewer (#21, scripts/lab.sh): Skew lúc phát ổn định và thời gian hồi phục đọc từ timeline
// (#20). Hàm thuần để unit test; lab và báo cáo dùng chung.

// "Ổn định": cửa sổ nằm trọn sau lệnh, vào/rời Room hay stall gần nhất ≥ 5 s (docs/research/skew-measurement.md, mục
// "Độ dài cửa sổ").
export const STEADY_AFTER_DISTURBANCE_MS = 5_000;
// Hồi phục theo Skew: cặp xấu nhất về dưới trần spoil chung ~100 ms (docs/product/skew-targets.md) và giữ liên tục 2 s,
// cùng cách đo với docs/research/client-playback-sync.md mục 3.
export const SKEW_RECOVERY_CEILING_MS = 100;
export const SKEW_RECOVERY_HOLD_MS = 2_000;

export type WorstPairWindow = { startMs: number; meanMs: number };

export type Distribution = {
  count: number;
  // Lần không hồi phục trước lệnh kế tiếp (null): xếp như lâu vô hạn, nên percentile rơi vào chúng là null ("lâu hơn
  // khoảng đo được"), không bị bỏ đi làm phân phối đẹp hơn thật.
  missing: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
};

export function distribution(values: readonly (number | null)[]): Distribution {
  const ranked = values
    .filter((v) => v === null || Number.isFinite(v))
    .map((v) => v ?? Infinity)
    .sort((a, b) => a - b);
  const finite = (v: number | undefined) => (v === undefined || v === Infinity ? null : v);
  const at = (p: number) => finite(ranked[Math.min(ranked.length - 1, Math.round((p / 100) * (ranked.length - 1)))]);
  const missing = ranked.filter((v) => v === Infinity).length;
  return {
    count: ranked.length - missing,
    missing,
    p50: at(50),
    p95: at(95),
    p99: at(99),
    max: finite(ranked.at(-1)),
  };
}

export function steadyWindows(
  windows: readonly WorstPairWindow[],
  disturbancesMs: readonly number[],
  windowMs: number,
): WorstPairWindow[] {
  return windows.filter(
    (w) => !disturbancesMs.some((d) => d < w.startMs + windowMs && d > w.startMs - STEADY_AFTER_DISTURBANCE_MS),
  );
}

// Từ atMs tới đầu chuỗi cửa sổ liền nhau đầu tiên mà cặp xấu nhất dưới trần suốt SKEW_RECOVERY_HOLD_MS. Thiếu cửa sổ
// (chưa ai có frame, đang dừng) làm đứt chuỗi. null: không về trước untilMs.
export function skewRecoveryMs(
  windows: readonly WorstPairWindow[],
  atMs: number,
  untilMs: number,
  windowMs: number,
): number | null {
  const after = windows.filter((w) => w.startMs >= atMs && w.startMs + windowMs <= untilMs);
  let runStart: number | null = null;
  let previous: number | null = null;
  for (const w of after) {
    const contiguous = previous !== null && w.startMs === previous + windowMs;
    if (Math.abs(w.meanMs) >= SKEW_RECOVERY_CEILING_MS) {
      runStart = null;
    } else if (runStart === null || !contiguous) {
      runStart = w.startMs;
    }
    previous = w.startMs;
    if (runStart !== null && w.startMs + windowMs - runStart >= SKEW_RECOVERY_HOLD_MS) {
      return runStart - atMs;
    }
  }
  return null;
}

// Một dòng của summary.json: một tổ hợp (Delivery Mode, Source, Sync Policy) chạy một kịch bản, gộp mọi lượt lặp.
export type LabResult = {
  deliveryMode: string;
  source: string;
  syncPolicy: string;
  scenario: string;
  steadyAbsSkewMs: Distribution;
  playingAbsSkewMs: Distribution;
  recoveryMs: Record<string, Distribution>;
};

export type LabComparison = {
  key: string;
  metric: string;
  baseMs: number | null;
  nextMs: number | null;
  deltaMs: number | null;
  regressed: boolean;
};

export type RegressionLimits = { maxP99IncreaseMs?: number; maxRecoveryIncreaseMs?: number };

export const labResultKey = (r: LabResult) => `${r.deliveryMode}/${r.source}/${r.syncPolicy}/${r.scenario}`;

// So hai lần chạy theo từng tổ hợp: p99 Skew lúc ổn định và p95 từng loại hồi phục. Chỉ đánh dấu tệ đi khi được truyền
// giới hạn; mất hẳn một số đo (có ở lần trước, lần này null) luôn là tệ đi khi có giới hạn tương ứng.
export function compareLabResults(
  base: readonly LabResult[],
  next: readonly LabResult[],
  limits: RegressionLimits = {},
): LabComparison[] {
  const byKey = new Map(base.map((r) => [labResultKey(r), r]));
  const row = (key: string, metric: string, b: number | null, n: number | null, limit: number | undefined) => {
    const deltaMs = b !== null && n !== null ? n - b : null;
    const regressed = limit !== undefined && ((b !== null && n === null) || (deltaMs !== null && deltaMs > limit));
    return { key, metric, baseMs: b, nextMs: n, deltaMs, regressed };
  };
  return next.flatMap((n) => {
    const key = labResultKey(n);
    const b = byKey.get(key);
    if (!b) {
      return [];
    }
    const recoveryKinds = [...new Set([...Object.keys(b.recoveryMs), ...Object.keys(n.recoveryMs)])].sort();
    return [
      row(key, "steady p99", b.steadyAbsSkewMs.p99, n.steadyAbsSkewMs.p99, limits.maxP99IncreaseMs),
      ...recoveryKinds.map((kind) =>
        row(
          key,
          `${kind} p95`,
          b.recoveryMs[kind]?.p95 ?? null,
          n.recoveryMs[kind]?.p95 ?? null,
          limits.maxRecoveryIncreaseMs,
        ),
      ),
    ];
  });
}
