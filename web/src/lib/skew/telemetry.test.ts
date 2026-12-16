import { describe, expect, it } from "vitest";

import { createFrameTimingBatcher, SKEW_SAMPLE_INTERVAL_MS, viewerStateEvent } from "~/lib/skew/telemetry";
import { sampleEvery } from "~/lib/skew/skew";

const frames = (count: number, fps: number, fromMs = 0) =>
  Array.from({ length: count }, (_, i) => ({
    mediaTimeMs: (i * 1000) / fps,
    presentedAtMs: fromMs + (i * 1000) / fps,
  }));

describe("createFrameTimingBatcher", () => {
  it("keeps the same samples as sampleEvery and hands them over once", () => {
    const batcher = createFrameTimingBatcher();
    const all = frames(48, 24);
    all.forEach((f) => batcher.offer(f));

    expect(batcher.take()).toEqual(sampleEvery(all, SKEW_SAMPLE_INTERVAL_MS));
    expect(batcher.take()).toEqual([]);
  });

  it("restarts the cadence when presentation time jumps backwards", () => {
    const batcher = createFrameTimingBatcher();
    batcher.offer({ mediaTimeMs: 0, presentedAtMs: 10_000 });
    batcher.offer({ mediaTimeMs: 40, presentedAtMs: 9_000 });

    expect(batcher.take()).toHaveLength(2);
  });
});

describe("viewerStateEvent", () => {
  it("sends whole milliseconds, which the coordinator reads as a long", () => {
    expect(viewerStateEvent(1_797_000_000_123.6, "lagging")).toEqual({
      kind: "stateChanged",
      atServerMs: 1_797_000_000_124,
      state: "lagging",
      variantId: null,
      reason: null,
    });
  });
});
