import { describe, expect, it } from "vitest";

import type { WorstPairWindow } from "~/lib/skew/lab";
import { summarizeVariantImpact, type TimelineVariantChange } from "~/lib/skew/variantImpact";

const buildWindows = (startMs: number, valuesMs: number[]): WorstPairWindow[] =>
  valuesMs.map((meanMs, i) => ({ startMs: startMs + i * 500, meanMs }));

describe("summarizeVariantImpact", () => {
  it("reports no_degrade_events and compares Free policy when quality never downgraded", () => {
    const result = summarizeVariantImpact({
      windows: buildWindows(0, [20, 45, 310, 420, 510, 620]),
      windowMs: 500,
      variantChanges: [{ viewerId: "v0", atServerMs: 0, variantId: "1080p", reason: "auto" }],
      states: [
        { viewerId: "v4", atServerMs: 1_100, state: "lagging" },
        { viewerId: "v4", atServerMs: 2_100, state: "lagging" },
      ],
      syncPolicies: [{ atServerMs: 0, policy: "free" }],
      timelineEndMs: 3_000,
    });

    expect(result.verdict).toBe("no_degrade_events");
    expect(result.byReason).toEqual({ viewer: 0, auto: 1, degrade: 0, other: 0 });
    expect(result.bySyncPolicy.free.laggingEvents).toBe(2);
    expect(result.bySyncPolicy.free.overCeilingCount).toBe(4);
    expect(result.bySyncPolicy.free.skewAbsMs.p99).toBe(620);
  });

  it("answers 'helped' when Skew p99 and Lagging drop after quality downgrade", () => {
    const before = buildWindows(0, [40, 140, 190, 210, 220, 240]);
    const during = buildWindows(4_000, [32, 38, 41, 45, 35, 39]);
    const degrade: TimelineVariantChange = {
      viewerId: "v4",
      atServerMs: 3_500,
      variantId: "480p",
      reason: "degrade",
      degradedFrom: "1080p",
      detail: "lag_chronic",
    };

    const result = summarizeVariantImpact({
      windows: [...before, ...during],
      windowMs: 500,
      variantChanges: [degrade],
      states: [
        { viewerId: "v4", atServerMs: 1_000, state: "lagging" },
        { viewerId: "v4", atServerMs: 2_000, state: "lagging" },
        { viewerId: "v4", atServerMs: 3_000, state: "lagging" },
        { viewerId: "v4", atServerMs: 4_500, state: "inSync" },
      ],
      syncPolicies: [{ atServerMs: 0, policy: "degradeThenSkip" }],
      timelineEndMs: 7_000,
    });

    expect(result.verdict).toBe("helped");
    expect(result.degradeEpisodes).toEqual([
      {
        viewerId: "v4",
        atServerMs: 3_500,
        fromVariant: "1080p",
        toVariant: "480p",
        restoredAtMs: null,
        detail: "lag_chronic",
      },
    ]);
    expect(result.beforeDegrade?.skewAbsMs.p99).toBe(240);
    expect(result.whileDegraded?.skewAbsMs.p99).toBe(45);
    expect(result.deltaMs?.p99).toBe(45 - 240);
    expect(result.laggingPerMinuteDelta).toBeLessThan(0);
  });

  it("closes a degraded episode on non-degrade variant change and flags insufficient_data on short tails", () => {
    const result = summarizeVariantImpact({
      windows: buildWindows(0, [150, 180, 190, 200, 50, 45, 30, 35, 38, 42]),
      windowMs: 500,
      variantChanges: [
        { viewerId: "v4", atServerMs: 2_000, variantId: "360p", reason: "degrade", degradedFrom: "1080p" },
        { viewerId: "v4", atServerMs: 3_200, variantId: "1080p", reason: "auto" },
      ],
      states: [],
      syncPolicies: [{ atServerMs: 0, policy: "degradeThenSkip" }],
      timelineEndMs: 5_000,
    });

    expect(result.degradeEpisodes[0].restoredAtMs).toBe(3_200);
    expect(result.whileDegraded?.windowCount).toBe(2);
    expect(result.verdict).toBe("insufficient_data");
  });

  it("reports not_helped when Skew p99 and Lagging both worsen after downgrade", () => {
    const before = buildWindows(0, [80, 95, 110, 120, 130]);
    const during = buildWindows(3_000, [150, 175, 190, 210, 230]);
    const result = summarizeVariantImpact({
      windows: [...before, ...during],
      windowMs: 500,
      variantChanges: [
        { viewerId: "v4", atServerMs: 2_800, variantId: "360p", reason: "degrade", degradedFrom: "720p" },
      ],
      states: [
        { viewerId: "v4", atServerMs: 1_500, state: "lagging" },
        { viewerId: "v4", atServerMs: 3_500, state: "lagging" },
        { viewerId: "v4", atServerMs: 4_500, state: "lagging" },
      ],
      syncPolicies: [{ atServerMs: 0, policy: "degradeThenSkip" }],
      timelineEndMs: 6_000,
    });

    expect(result.verdict).toBe("not_helped");
    expect(result.deltaMs?.p99).toBe(100);
  });
});
