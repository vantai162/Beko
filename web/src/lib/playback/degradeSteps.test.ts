import { describe, expect, it } from "vitest";

import type { VariantOption } from "~/lib/contracts";
import { degradeSteps, stepKey, type VariantStep } from "~/lib/playback/degradeSteps";

const option = (height: number, maxFps = 0, available = true): VariantOption => ({
  height,
  maxFps,
  label: `${height}p`,
  available,
  running: false,
  lockedReason: available ? null : "hết chỗ",
});

const LADDER = [option(1080), option(720), option(480), option(360), option(360, 30)];
const keys = (steps: VariantStep[]) => steps.map(stepKey);

describe("degradeSteps", () => {
  it("hạ hết bậc độ phân giải rồi mới hạ fps, bắt đầu ngay dưới mức Viewer chọn", () => {
    expect(keys(degradeSteps(null, null, 1080, LADDER))).toEqual(["720", "480", "360", "360-30"]);
    expect(keys(degradeSteps({ height: 480, maxFps: 0 }, { height: 480, maxFps: 0 }, 1080, LADDER))).toEqual([
      "360",
      "360-30",
    ]);
  });

  it("file nhỏ bằng mức thấp nhất vẫn còn bậc fps", () => {
    expect(keys(degradeSteps(null, null, 360, [option(360), option(360, 30)]))).toEqual(["360-30"]);
  });

  it("bỏ qua mức server không còn chỗ, trừ mức đang phát", () => {
    const full = LADDER.map((o) => ({ ...o, available: false }));
    expect(keys(degradeSteps(null, { height: 480, maxFps: 0 }, 1080, full))).toEqual(["480"]);
    expect(degradeSteps(null, null, 1080, full)).toEqual([]);
  });

  it("ở mức cuối, hoặc file không Transcode hình được, thì không còn gì để hạ", () => {
    const last = { height: 360, maxFps: 30 };
    expect(degradeSteps(last, last, 1080, LADDER)).toEqual([]);
    expect(degradeSteps(null, null, 2160, [])).toEqual([]);
  });
});
