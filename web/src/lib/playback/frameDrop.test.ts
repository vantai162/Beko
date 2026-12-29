import { describe, expect, it } from "vitest";

import {
  FRAME_DROP_THRESHOLDS,
  FRAME_DROP_WINDOWS_MS,
  evaluateFrameDrop,
  formatFrameDropReason,
  initialFrameDropTracker,
  notePlaybackSwitch,
  type FrameDropTrackerState,
} from "~/lib/playback/frameDrop";

// Mô phỏng getVideoPlaybackQuality() đọc mỗi 500 ms: 30 fps → 15 frame / mẫu.
function feed(
  state: FrameDropTrackerState,
  startMs: number,
  samples: readonly { droppedPerSample: number; allowAutoDegrade?: boolean }[],
) {
  let current = state;
  let total = 0;
  let dropped = 0;
  for (let i = 0; i < samples.length; i++) {
    total += 15;
    dropped += samples[i].droppedPerSample;
    const result = evaluateFrameDrop(
      current,
      { atMs: startMs + i * 500, totalVideoFrames: total, droppedVideoFrames: dropped },
      samples[i].allowAutoDegrade ?? true,
    );
    current = result.state;
    if (result.decision !== "none") {
      return { state: current, decision: result.decision, ratio: result.ratio, atMs: startMs + i * 500 };
    }
  }
  return { state: current, decision: "none" as const, ratio: null, atMs: startMs + samples.length * 500 };
}

const steady = (count: number, droppedPerSample = 0) =>
  Array.from({ length: count }, () => ({ droppedPerSample }));

describe("frame drop threshold (#68)", () => {
  it("auto-degrades at >= 5% dropped frames over the 5 s window", () => {
    const result = feed(initialFrameDropTracker(0), 2_000, [
      ...steady(11, 0), // 1 s warmup + 5 s sạch để lấp đủ cửa sổ
      ...steady(12, 2), // 2/15 ≈ 13% rớt
    ]);
    expect(result.decision).toBe("autoDegrade");
    expect(result.ratio).toBeGreaterThanOrEqual(FRAME_DROP_THRESHOLDS.autoDegradeRatio);
  });

  it("only suggests (never forces) when viewer turned auto-degrade off", () => {
    const result = feed(initialFrameDropTracker(0), 2_000, [
      ...steady(11, 0),
      ...steady(12, 2).map((s) => ({ ...s, allowAutoDegrade: false })),
    ]);
    expect(result.decision).toBe("suggestDegrade");
  });

  it("does not degrade for occasional single-frame drops or sparse samples", () => {
    const sparse = feed(initialFrameDropTracker(0), 2_000, [
      { droppedPerSample: 0 },
      { droppedPerSample: 0 },
      { droppedPerSample: 1 },
      { droppedPerSample: 0 },
    ]);
    expect(sparse.decision).toBe("none");

    const occasional = feed(initialFrameDropTracker(0), 2_000, [...steady(20, 0), { droppedPerSample: 1 }]);
    expect(occasional.decision).toBe("none");
  });

  it("ignores the warmup window right after a variant switch or seek", () => {
    let state = feed(initialFrameDropTracker(0), 2_000, steady(12, 0)).state;
    state = notePlaybackSwitch(state, 10_000);
    // Trong 1 s đầu sau đổi mức: rớt 100% cũng không được hạ.
    const result = feed(state, 10_000, steady(3, 15));
    expect(result.decision).toBe("none");
  });

  it("respects cooldown after an action and requires 30 s of clean frames before upgrade", () => {
    let state = initialFrameDropTracker(0);
    const first = feed(state, 2_000, [...steady(11, 0), ...steady(12, 2)]);
    expect(first.decision).toBe("autoDegrade");
    state = notePlaybackSwitch(first.state, first.atMs);
    // 5 s tiếp theo vẫn rớt nhưng đang cooldown 10 s: không hạ dây chuyền.
    const duringCooldown = feed(state, first.atMs + 1_000, steady(10, 2));
    expect(duringCooldown.decision).toBe("none");

    // Sau cooldown, 40 s sạch (10 s chờ + 30 s hysteresis) → lên lại một mức.
    const upgrade = feed(duringCooldown.state, duringCooldown.atMs + 500, steady(85, 0));
    expect(upgrade.decision).toBe("safeToUpgrade");
  });

  it("names the measured drop rate and both levels in the suggestion", () => {
    expect(formatFrameDropReason(0.13, "2160p", "1080p")).toContain("13%");
    expect(formatFrameDropReason(0.13, "2160p", "1080p")).toContain("2160p");
    expect(formatFrameDropReason(0.13, "2160p", "1080p")).toContain("1080p");
    expect(FRAME_DROP_WINDOWS_MS.minFramesInWindow).toBe(60);
  });
});
