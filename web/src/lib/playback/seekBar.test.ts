import { expect, it } from "vitest";

import { clampPosition, isSeekHeld, SEEK_HOLD_MS } from "~/lib/playback/seekBar";

it("giữ chỗ vừa tua tới khi Room tới nơi hoặc hết hạn", () => {
  const hold = { positionMs: 60_000, startedAtMs: 1_000 };

  expect(isSeekHeld(null, 5_000, 1_000)).toBe(false);
  expect(isSeekHeld(hold, 5_000, 1_100)).toBe(true);
  expect(isSeekHeld(hold, 59_800, 1_100)).toBe(false);
  expect(isSeekHeld(hold, 5_000, 1_000 + SEEK_HOLD_MS)).toBe(false);
});

it("không hiện vị trí ngoài phim", () => {
  expect(clampPosition(-200, 10_000)).toBe(0);
  expect(clampPosition(12_000, 10_000)).toBe(10_000);
});
