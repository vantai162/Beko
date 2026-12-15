import { describe, expect, it } from "vitest";

import { anchorAt, playheadErrorMs, positionAtMs, type Anchor } from "~/lib/sync/anchor";

const timeline: Anchor[] = [
  { positionMs: 2_000, atServerMs: 10_000, playing: true },
  { positionMs: 30_000, atServerMs: 20_000, playing: true },
  { positionMs: 34_000, atServerMs: 24_000, playing: false },
];

describe("anchorAt", () => {
  it("keeps the previous anchor until a scheduled command comes due", () => {
    expect(anchorAt(timeline, 9_999)).toBeUndefined();
    expect(anchorAt(timeline, 19_999)).toBe(timeline[0]);
    expect(anchorAt(timeline, 20_000)).toBe(timeline[1]);
  });
});

describe("positionAtMs", () => {
  it("advances while playing and holds while paused", () => {
    expect(positionAtMs(timeline[0], 15_000)).toBe(7_000);
    expect(positionAtMs(timeline[2], 99_000)).toBe(34_000);
  });
});

describe("playheadErrorMs", () => {
  it("is positive when the Viewer shows a later frame than the Room position", () => {
    expect(playheadErrorMs(7_040, 15_000, timeline[0])).toBe(40);
  });
});
