import { describe, expect, it } from "vitest";

import { CLIENT_PLAYBACK_DEGRADE as t } from "~/lib/sync/degrade";
import { createDegradeController, followsDegradeThenSkip, type DegradeTick } from "~/lib/sync/degradeController";

const TICK_MS = 100;

// Máy giả: server cấp đúng mức được xin ngay ở nhịp sau.
function viewer(levels: number) {
  const controller = createDegradeController(t);
  let atMs = 0;
  let level = 0;
  return {
    level: () => level,
    jumpClock: (ms: number) => (atMs += ms),
    run(durationMs: number, input: Partial<DegradeTick>) {
      const actions: string[] = [];
      for (const endMs = atMs + durationMs; atMs < endMs;) {
        atMs += TICK_MS;
        const step = controller.tick({
          atMs,
          watching: true,
          joining: false,
          zone: "inSync",
          starved: false,
          level,
          levels,
          ...input,
        });
        level = step.level;
        if (step.action !== "none") {
          actions.push(`${step.action}:${step.level}${step.starved ? ":starved" : ""}`);
        }
      }
      return actions;
    },
  };
}

const LAGGING = { zone: "lagging", starved: true } as const;
const STEP_DOWN_MS = t.laggingMs + 1_000;

describe("degradeController", () => {
  it("hạ từng mức, hết mức thì nhảy, hết lag thì lên đúng về mức đã chọn", () => {
    const v = viewer(3);

    expect(v.run(3 * STEP_DOWN_MS, LAGGING)).toEqual(["degrade:1:starved", "degrade:2:starved", "skip:2:starved"]);
    expect(v.run(2 * (t.upgradeStableMs + STEP_DOWN_MS), {})).toEqual(["upgrade:1", "upgrade:0"]);
    expect(v.level()).toBe(0);
  });

  it("chỉ có một mức (tắt tạm hạ, link ngoài) thì chỉ nhảy", () => {
    expect(viewer(1).run(STEP_DOWN_MS, LAGGING)).toEqual(["skip:0:starved"]);
  });

  it("lag khi máy vẫn đủ dữ liệu không tính là do mạng", () => {
    expect(viewer(2).run(STEP_DOWN_MS, { zone: "lagging" })).toEqual(["degrade:1"]);
  });

  it("không tính thời gian không xem, không tính Joining thường, không tính lúc máy ngủ", () => {
    const v = viewer(2);

    expect(v.run(60_000, { ...LAGGING, watching: false })).toEqual([]);
    expect(v.run(60_000, { ...LAGGING, joining: true })).toEqual([]);
    v.run(STEP_DOWN_MS, LAGGING);
    v.jumpClock(10 * t.upgradeStableMs);
    expect(v.run(10_000, {})).toEqual([]);
  });

  it("mức vừa đổi mà mãi không nạp nổi thì hạ tiếp, ở mức cuối thì để Joining tự nhập vào", () => {
    const v = viewer(3);
    v.run(STEP_DOWN_MS - 500, LAGGING);
    expect(v.level()).toBe(1);

    expect(v.run(4 * STEP_DOWN_MS, { joining: true, starved: true })).toEqual(["degrade:2:starved"]);
  });

  it("thời gian nạp mức mới không tính là mức đó lag", () => {
    const v = viewer(3);
    v.run(STEP_DOWN_MS - 500, LAGGING);
    v.run(t.settleAfterSwitchMs + t.laggingMs - 1_000, { joining: true, starved: true });

    expect(v.run(t.laggingMs - 500, LAGGING)).toEqual([]);
  });

  it("Wait for All chỉ theo Degrade then Skip với người đã thôi được chờ", () => {
    expect(followsDegradeThenSkip("degradeThenSkip", false)).toBe(true);
    expect(followsDegradeThenSkip("waitForAll", false)).toBe(false);
    expect(followsDegradeThenSkip("waitForAll", true)).toBe(true);
    expect(followsDegradeThenSkip("free", true)).toBe(false);
  });
});
