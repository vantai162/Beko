import { describe, expect, it } from "vitest";

import {
  interpolatedSkewMs,
  matchedFrameSkewMs,
  sampleEvery,
  summarize,
  windowReference,
  type FrameSample,
} from "~/lib/skew/skew";

// 24 fps hiện trên màn 60 Hz: frame k có PTS k·1000/24 ms, hiện ở vsync đầu tiên không sớm hơn PTS.
const vsyncMs = 1000 / 60;
const floatSlackMs = 1e-6;
const play = (frames: number, delayMs: number): FrameSample[] =>
  Array.from({ length: frames }, (_, k) => {
    const pts = (k * 1000) / 24;
    return { mediaTimeMs: pts, presentedAtMs: Math.ceil((pts + delayMs) / vsyncMs) * vsyncMs };
  });

describe("matchedFrameSkewMs", () => {
  it("pairs frames by PTS and skips frames the other Viewer never showed", () => {
    const reference = play(48, 0);
    const other = play(48, 50).filter((_, k) => k % 5 !== 0);

    const skews = matchedFrameSkewMs(reference, other);

    expect(skews).toHaveLength(38);
    expect(Math.abs(summarize(skews).mean - 50)).toBeLessThan(vsyncMs);
    expect(summarize(skews).maxAbs).toBeLessThanOrEqual(50 + vsyncMs);
  });
});

describe("interpolatedSkewMs", () => {
  it("measures a sparse 10 Hz Viewer against a full-rate reference within one vsync", () => {
    const reference = play(240, 0);
    const other = sampleEvery(play(240, 100), 100);

    const skews = interpolatedSkewMs(reference, other);

    expect(skews.length).toBeGreaterThan(80);
    for (const skew of skews) {
      expect(Math.abs(skew - 100)).toBeLessThanOrEqual(vsyncMs + floatSlackMs);
    }
  });

  it("does not interpolate across a gap wider than the limit", () => {
    const reference = play(48, 0).filter((s) => s.mediaTimeMs < 500 || s.mediaTimeMs > 1000);

    expect(interpolatedSkewMs(reference, [{ mediaTimeMs: 750, presentedAtMs: 750 }])).toEqual([]);
  });
});

describe("windowReference", () => {
  it("ignores an earlier showing of the same frames after a seek back", () => {
    // Mẫu thưa 10 Hz như app gửi. Seek lùi về 0 lúc ~20 s: cả hai Viewer chiếu lại các frame đó, Viewer kia chậm 30 ms.
    const reference = [...sampleEvery(play(240, 0), 100), ...sampleEvery(play(240, 20_007), 100)];
    const other = sampleEvery(play(240, 20_037).slice(1), 100);
    const startMs = 22_000;
    const inWindow = other.filter((s) => s.presentedAtMs >= startMs && s.presentedAtMs < startMs + 500);

    const skews = interpolatedSkewMs(windowReference(reference, startMs, 500), inWindow);

    expect(skews.length).toBeGreaterThan(0);
    expect(Math.abs(summarize(skews).mean - 30)).toBeLessThan(vsyncMs);
  });
});
