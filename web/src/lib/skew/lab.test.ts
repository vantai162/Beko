import { describe, expect, it } from "vitest";

import {
  compareLabResults,
  distribution,
  recoveryDistribution,
  skewRecoveryMs,
  steadyWindows,
  type LabResult,
  type WorstPairWindow,
} from "~/lib/skew/lab";

const windowsOf = (meansMs: number[], startMs = 0): WorstPairWindow[] =>
  meansMs.map((meanMs, i) => ({ startMs: startMs + i * 500, meanMs }));

describe("distribution", () => {
  it("takes nearest-rank percentiles", () => {
    const values = Array.from({ length: 101 }, (_, i) => i);

    expect(distribution(values)).toEqual({ count: 101, missing: 0, p50: 50, p95: 95, p99: 99, max: 100 });
  });

  it("ranks recoveries that never happened as slowest instead of dropping them", () => {
    expect(distribution([0, 0, null, null])).toEqual({
      count: 2,
      missing: 2,
      p50: null,
      p95: null,
      p99: null,
      max: null,
    });
    expect(distribution([100, 200, 300, null])).toMatchObject({ p50: 300, max: null });
  });

  it("has no percentiles when nothing was measured", () => {
    expect(distribution([null])).toMatchObject({ count: 0, missing: 1, p50: null, max: null });
  });
});

describe("recoveryDistribution", () => {
  it("counts a recovery that never happened as the whole gap between commands in the mean", () => {
    expect(recoveryDistribution([2_000, null])).toMatchObject({ missing: 1, max: null, meanMs: 5_000 });
  });
});

describe("steadyWindows", () => {
  it("keeps only windows that start at least 5 s after the latest disturbance and contain none", () => {
    const windows = windowsOf(Array.from({ length: 30 }, () => 10));

    const kept = steadyWindows(windows, [2_200], 500).map((w) => w.startMs);

    expect(kept).toContain(1_500);
    expect(kept).not.toContain(2_000);
    expect(kept).not.toContain(7_000);
    expect(kept[kept.indexOf(1_500) + 1]).toBe(7_500);
  });
});

describe("skewRecoveryMs", () => {
  it("returns the start of the first 2 s run under the spoil ceiling, measured from the command", () => {
    const windows = windowsOf([400, 250, 120, 40, 30, 20, 10, 10, 10], 10_000);

    expect(skewRecoveryMs(windows, 10_000, 20_000, 500)).toBe(1_500);
  });

  it("restarts the run when a window goes back over the ceiling or a window is missing", () => {
    const spiky = windowsOf([40, 40, 40, 300, 40, 40, 40, 40], 0);
    const gap = [...windowsOf([40, 40, 40], 0), ...windowsOf([40, 40, 40, 40], 2_000)];

    expect(skewRecoveryMs(spiky, 0, 10_000, 500)).toBe(2_000);
    expect(skewRecoveryMs(gap, 0, 10_000, 500)).toBe(2_000);
  });

  it("reports no recovery when the run is not complete before the next command", () => {
    expect(skewRecoveryMs(windowsOf([40, 40, 40], 0), 0, 1_500, 500)).toBeNull();
  });
});

describe("compareLabResults", () => {
  const result = (p99: number | null, seek: (number | null)[]): LabResult => ({
    deliveryMode: "clientPlayback",
    source: "mediaFile",
    syncPolicy: "waitForAll",
    scenario: "seek",
    steadyAbsSkewMs: { count: 1, missing: 0, p50: p99, p95: p99, p99, max: p99 },
    playingAbsSkewMs: { count: 1, missing: 0, p50: p99, p95: p99, p99, max: p99 },
    recoveryMs: seek.length ? { seek: recoveryDistribution(seek) } : {},
  });

  it("reports deltas per combination without judging when no limits are given", () => {
    const rows = compareLabResults([result(40, [1_700])], [result(55, [2_900])]);

    expect(rows).toEqual([
      expect.objectContaining({ metric: "steady p99", deltaMs: 15, regressed: false }),
      expect.objectContaining({ metric: "seek p95", deltaMs: 1_200, regressed: false }),
      expect.objectContaining({ metric: "seek trung bình", deltaMs: 1_200, regressed: false }),
    ]);
  });

  it("flags a mean recovery past its limit, recoveries that stop happening, and a measurement that disappeared", () => {
    const limits = { maxP99IncreaseMs: 10, recoveryIncreaseMs: { seek: 800 } };
    const regressed = (seek: (number | null)[]) =>
      compareLabResults([result(40, [2_000, 2_200])], [result(45, seek)], limits)
        .filter((r) => r.regressed)
        .map((r) => r.metric);

    expect(regressed([2_100, 2_900])).toEqual([]);
    expect(regressed([2_900, 3_100])).toEqual(["seek trung bình"]);
    expect(regressed([2_000, null])).toEqual(["seek trung bình"]);
    expect(regressed([])).toEqual(["seek trung bình"]);
  });

  it("does not judge the p95 alone, which jumps between runs of the same code", () => {
    const base = result(40, [...Array<number>(19).fill(2_000), 2_000]);
    const next = result(40, [...Array<number>(18).fill(2_000), 6_000, 6_000]);

    const rows = compareLabResults([base], [next], { recoveryIncreaseMs: { seek: 800 } });

    expect(rows.find((r) => r.metric === "seek p95")?.deltaMs).toBe(4_000);
    expect(rows.some((r) => r.regressed)).toBe(false);
  });
});
