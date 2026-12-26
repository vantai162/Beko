import type { SyncPolicy, VariantChangeReason, ViewerState } from "~/lib/contracts";

import { distribution, SKEW_RECOVERY_CEILING_MS, type Distribution, type WorstPairWindow } from "./lab.ts";
import type { TimelineState } from "./recovery.ts";

// Số cửa sổ tối thiểu (4 × 500 ms = 2 s, bằng SKEW_RECOVERY_HOLD_MS) ở cả hai phía trước/sau khi hạ chất lượng để so sánh.
export const MIN_WINDOWS_TO_COMPARE_DEGRADE = 4;

export type TimelineVariantChange = {
  viewerId: string;
  atServerMs: number;
  variantId: string;
  reason: VariantChangeReason | string;
  degradedFrom?: string | null;
  detail?: string | null;
};

export type TimelineSyncPolicyChange = {
  atServerMs: number;
  policy: SyncPolicy | string;
};

export type PeriodSkewMetrics = {
  windowCount: number;
  skewAbsMs: Distribution;
  overCeilingCount: number;
  overCeilingRatio: number | null;
  laggingEvents: number;
  durationMs: number;
  laggingPerMinute: number | null;
};

export type SyncPolicySkewSummary = PeriodSkewMetrics & {
  policy: string;
  degradeEvents: number;
};

export type DegradeEpisodeImpact = {
  viewerId: string;
  atServerMs: number;
  fromVariant: string | null;
  toVariant: string;
  restoredAtMs: number | null;
  detail: string | null;
};

export type QualityImpactVerdict = "helped" | "not_helped" | "insufficient_data" | "no_degrade_events";

export type VariantImpactSummary = {
  byReason: { viewer: number; auto: number; degrade: number; other: number };
  bySyncPolicy: Record<string, SyncPolicySkewSummary>;
  degradeEpisodes: DegradeEpisodeImpact[];
  beforeDegrade: PeriodSkewMetrics | null;
  whileDegraded: PeriodSkewMetrics | null;
  deltaMs: { p50: number | null; p95: number | null; p99: number | null; max: number | null } | null;
  laggingPerMinuteDelta: number | null;
  verdict: QualityImpactVerdict;
  verdictReason: string;
};

type Span = { startMs: number; endMs: number };

const isDegradeEvent = (ev: TimelineVariantChange): boolean =>
  ev.reason === "degrade" || (ev.degradedFrom != null && ev.degradedFrom !== "");

const isLaggingState = (s: { state: ViewerState | string }): boolean => s.state === "lagging";

function countReasons(events: readonly TimelineVariantChange[]): VariantImpactSummary["byReason"] {
  const counts = { viewer: 0, auto: 0, degrade: 0, other: 0 };
  for (const ev of events) {
    if (ev.reason === "viewer" || ev.reason === "auto" || ev.reason === "degrade") {
      counts[ev.reason] += 1;
    } else {
      counts.other += 1;
    }
  }
  return counts;
}

function summarizePeriod(
  windows: readonly WorstPairWindow[],
  laggingEvents: number,
  durationMs: number,
): PeriodSkewMetrics {
  const absValues = windows.map((w) => Math.abs(w.meanMs));
  const skewAbsMs = distribution(absValues);
  const overCeilingCount = absValues.filter((v) => v > SKEW_RECOVERY_CEILING_MS).length;
  return {
    windowCount: absValues.length,
    skewAbsMs,
    overCeilingCount,
    overCeilingRatio: absValues.length > 0 ? overCeilingCount / absValues.length : null,
    laggingEvents,
    durationMs,
    laggingPerMinute: durationMs > 0 ? (laggingEvents * 60_000) / durationMs : null,
  };
}

function mergeSpans(spans: readonly Span[]): Span[] {
  if (spans.length === 0) {
    return [];
  }
  const sorted = [...spans].sort((a, b) => a.startMs - b.startMs);
  const merged: Span[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const next = sorted[i];
    if (next.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, next.endMs);
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

function policyAt(sortedPolicies: readonly TimelineSyncPolicyChange[], atMs: number, windowMs: number): string {
  // Dùng mép cuối cửa sổ khi kiểm tra mốc syncPolicy đầu tiên để tránh floor cửa sổ lệch vài trăm ms lúc tạo Room.
  let active = "unknown";
  for (const p of sortedPolicies) {
    if (p.atServerMs <= atMs) {
      active = p.policy;
    } else if (active === "unknown" && windowMs > 0 && p.atServerMs < atMs + windowMs) {
      active = p.policy;
    } else {
      break;
    }
  }
  return active;
}

function subtractNullable(next: number | null, prev: number | null): number | null {
  return next !== null && prev !== null ? next - prev : null;
}

function judgeDegradeImpact(
  episodes: readonly DegradeEpisodeImpact[],
  beforeDegrade: PeriodSkewMetrics | null,
  whileDegraded: PeriodSkewMetrics | null,
  laggingPerMinuteDelta: number | null,
): { verdict: QualityImpactVerdict; verdictReason: string } {
  if (episodes.length === 0) {
    return {
      verdict: "no_degrade_events",
      verdictReason: "Timeline không có sự kiện tạm hạ chất lượng (reason='degrade').",
    };
  }
  if (
    !beforeDegrade ||
    !whileDegraded ||
    beforeDegrade.windowCount < MIN_WINDOWS_TO_COMPARE_DEGRADE ||
    whileDegraded.windowCount < MIN_WINDOWS_TO_COMPARE_DEGRADE
  ) {
    return {
      verdict: "insufficient_data",
      verdictReason: `Số cửa sổ Skew trước (${beforeDegrade?.windowCount ?? 0}) hoặc trong khi hạ (${whileDegraded?.windowCount ?? 0}) chưa đủ tối thiểu ${MIN_WINDOWS_TO_COMPARE_DEGRADE} cửa sổ.`,
    };
  }
  const beforeP99 = beforeDegrade.skewAbsMs.p99;
  const whileP99 = whileDegraded.skewAbsMs.p99;
  const p99Delta = subtractNullable(whileP99, beforeP99);
  const ratioDelta = subtractNullable(whileDegraded.overCeilingRatio, beforeDegrade.overCeilingRatio);
  const bothUnderCeiling =
    beforeP99 !== null &&
    whileP99 !== null &&
    beforeP99 <= SKEW_RECOVERY_CEILING_MS &&
    whileP99 <= SKEW_RECOVERY_CEILING_MS;

  if (p99Delta !== null && p99Delta < 0 && (laggingPerMinuteDelta === null || laggingPerMinuteDelta <= 0)) {
    return {
      verdict: "helped",
      verdictReason: `Sau khi hạ chất lượng, p99 Skew giảm ${Math.abs(p99Delta).toFixed(1)} ms và tỉ lệ Lagging không tăng.`,
    };
  }
  if (laggingPerMinuteDelta !== null && laggingPerMinuteDelta < 0 && (bothUnderCeiling || (p99Delta ?? 0) <= 0)) {
    return {
      verdict: "helped",
      verdictReason: `Sau khi hạ chất lượng, Lagging giảm ${Math.abs(laggingPerMinuteDelta).toFixed(1)} lần/phút trong khi Skew giữ dưới trần ${SKEW_RECOVERY_CEILING_MS} ms.`,
    };
  }
  if (ratioDelta !== null && ratioDelta < 0 && (laggingPerMinuteDelta ?? 0) <= 0) {
    return {
      verdict: "helped",
      verdictReason: "Tỉ lệ cửa sổ vượt trần 100 ms giảm sau khi hạ chất lượng.",
    };
  }
  return {
    verdict: "not_helped",
    verdictReason: "Skew p99 và tần suất Lagging không đồng thời cải thiện sau khi hạ chất lượng.",
  };
}

// Trả lời câu hỏi ở quality.md mục 32 ("hạ chất lượng có giúp Skew không" so với đối chứng Free) từ timeline.
export function summarizeVariantImpact(params: {
  windows: readonly WorstPairWindow[];
  windowMs: number;
  variantChanges: readonly TimelineVariantChange[];
  states: readonly Pick<TimelineState, "viewerId" | "atServerMs" | "state">[];
  syncPolicies: readonly TimelineSyncPolicyChange[];
  timelineEndMs?: number;
}): VariantImpactSummary {
  const { windows, windowMs, variantChanges, states, syncPolicies } = params;
  const sortedVariants = [...variantChanges].sort((a, b) => a.atServerMs - b.atServerMs);
  const sortedPolicies = [...syncPolicies].sort((a, b) => a.atServerMs - b.atServerMs);
  const laggingStates = states.filter(isLaggingState);

  const allTimestamps = [
    ...windows.map((w) => w.startMs + windowMs),
    ...sortedVariants.map((e) => e.atServerMs),
    ...states.map((s) => s.atServerMs),
    ...sortedPolicies.map((p) => p.atServerMs),
  ];
  const minTs = allTimestamps.length > 0 ? Math.min(...allTimestamps, ...windows.map((w) => w.startMs)) : 0;
  const maxTs = Math.max(params.timelineEndMs ?? -Infinity, allTimestamps.length > 0 ? Math.max(...allTimestamps) : 0);

  // Gom episode và span hạ chất lượng theo từng Viewer rồi gộp ở mức Room.
  const episodes: DegradeEpisodeImpact[] = [];
  const rawViewerSpans: Span[] = [];
  const openEpisodeByViewer = new Map<string, number>();

  for (const ev of sortedVariants) {
    if (isDegradeEvent(ev)) {
      const idx =
        episodes.push({
          viewerId: ev.viewerId,
          atServerMs: ev.atServerMs,
          fromVariant: ev.degradedFrom ?? null,
          toVariant: ev.variantId,
          restoredAtMs: null,
          detail: ev.detail ?? null,
        }) - 1;
      if (!openEpisodeByViewer.has(ev.viewerId)) {
        openEpisodeByViewer.set(ev.viewerId, idx);
      }
    } else {
      const openIdx = openEpisodeByViewer.get(ev.viewerId);
      if (openIdx !== undefined) {
        for (let i = openIdx; i < episodes.length; i++) {
          if (episodes[i].viewerId === ev.viewerId && episodes[i].restoredAtMs === null) {
            episodes[i].restoredAtMs = ev.atServerMs;
          }
        }
        rawViewerSpans.push({ startMs: episodes[openIdx].atServerMs, endMs: ev.atServerMs });
        openEpisodeByViewer.delete(ev.viewerId);
      }
    }
  }
  for (const openIdx of openEpisodeByViewer.values()) {
    rawViewerSpans.push({
      startMs: episodes[openIdx].atServerMs,
      endMs: Math.max(maxTs, episodes[openIdx].atServerMs),
    });
  }
  const degradedSpans = mergeSpans(rawViewerSpans);

  let beforeDegrade: PeriodSkewMetrics | null = null;
  let whileDegraded: PeriodSkewMetrics | null = null;
  let deltaMs: VariantImpactSummary["deltaMs"] = null;
  let laggingPerMinuteDelta: number | null = null;

  if (episodes.length > 0) {
    const firstDegradeAtMs = episodes[0].atServerMs;
    const beforeStartMs = windows.length > 0 ? Math.min(minTs, windows[0].startMs) : minTs;
    const beforeWindows = windows.filter((w) => w.startMs + windowMs <= firstDegradeAtMs);
    const beforeLagging = laggingStates.filter((s) => s.atServerMs < firstDegradeAtMs).length;
    beforeDegrade = summarizePeriod(beforeWindows, beforeLagging, Math.max(0, firstDegradeAtMs - beforeStartMs));

    const duringWindows = windows.filter((w) =>
      degradedSpans.some((span) => w.startMs >= span.startMs && w.startMs + windowMs <= span.endMs),
    );
    const duringLagging = laggingStates.filter((s) =>
      degradedSpans.some((span) => s.atServerMs >= span.startMs && s.atServerMs < span.endMs),
    ).length;
    const duringDuration = degradedSpans.reduce((sum, span) => sum + Math.max(0, span.endMs - span.startMs), 0);
    whileDegraded = summarizePeriod(duringWindows, duringLagging, duringDuration);

    deltaMs = {
      p50: subtractNullable(whileDegraded.skewAbsMs.p50, beforeDegrade.skewAbsMs.p50),
      p95: subtractNullable(whileDegraded.skewAbsMs.p95, beforeDegrade.skewAbsMs.p95),
      p99: subtractNullable(whileDegraded.skewAbsMs.p99, beforeDegrade.skewAbsMs.p99),
      max: subtractNullable(whileDegraded.skewAbsMs.max, beforeDegrade.skewAbsMs.max),
    };
    laggingPerMinuteDelta = subtractNullable(whileDegraded.laggingPerMinute, beforeDegrade.laggingPerMinute);
  }

  // Thống kê theo Sync Policy (đặc biệt tách nhóm đối chứng Free).
  const policyBuckets = new Map<
    string,
    { windows: WorstPairWindow[]; lagging: number; degrade: number; durationMs: number }
  >();
  const ensureBucket = (policy: string) => {
    let bucket = policyBuckets.get(policy);
    if (!bucket) {
      bucket = { windows: [], lagging: 0, degrade: 0, durationMs: 0 };
      policyBuckets.set(policy, bucket);
    }
    return bucket;
  };
  for (const w of windows) {
    ensureBucket(policyAt(sortedPolicies, w.startMs, windowMs)).windows.push(w);
  }
  for (const s of laggingStates) {
    ensureBucket(policyAt(sortedPolicies, s.atServerMs, 0)).lagging += 1;
  }
  for (const ev of sortedVariants.filter(isDegradeEvent)) {
    ensureBucket(policyAt(sortedPolicies, ev.atServerMs, 0)).degrade += 1;
  }
  if (sortedPolicies.length === 0) {
    if (policyBuckets.has("unknown")) {
      ensureBucket("unknown").durationMs = Math.max(0, maxTs - minTs);
    }
  } else {
    const start0 = windows.length > 0 ? Math.min(minTs, windows[0].startMs) : minTs;
    const preDuration = Math.max(0, sortedPolicies[0].atServerMs - start0);
    if (policyBuckets.has("unknown")) {
      ensureBucket("unknown").durationMs += preDuration;
    } else if (preDuration > 0 && sortedPolicies[0]) {
      // Cửa sổ trước timestamp syncPolicy đầu tiên đã được gộp nhờ floor ở trên.
      ensureBucket(sortedPolicies[0].policy).durationMs += preDuration;
    }
    for (let i = 0; i < sortedPolicies.length; i++) {
      const segStart = sortedPolicies[i].atServerMs;
      const segEnd = i + 1 < sortedPolicies.length ? sortedPolicies[i + 1].atServerMs : Math.max(maxTs, segStart);
      ensureBucket(sortedPolicies[i].policy).durationMs += Math.max(0, segEnd - segStart);
    }
  }

  const bySyncPolicy: Record<string, SyncPolicySkewSummary> = {};
  for (const [policy, bucket] of policyBuckets) {
    bySyncPolicy[policy] = {
      policy,
      ...summarizePeriod(bucket.windows, bucket.lagging, bucket.durationMs),
      degradeEvents: bucket.degrade,
    };
  }

  const { verdict, verdictReason } = judgeDegradeImpact(episodes, beforeDegrade, whileDegraded, laggingPerMinuteDelta);

  return {
    byReason: countReasons(sortedVariants),
    bySyncPolicy,
    degradeEpisodes: episodes,
    beforeDegrade,
    whileDegraded,
    deltaMs,
    laggingPerMinuteDelta,
    verdict,
    verdictReason,
  };
}
