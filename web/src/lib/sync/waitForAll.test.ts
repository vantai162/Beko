import { describe, expect, it } from "vitest";

import {
  IDLE_LIVE_STATE,
  IDLE_WAIT,
  canControlPlayback,
  canForceRun,
  formatWaitSummary,
  isWaitingFor,
  liveDelayMsAt,
  liveDelaySeconds,
  waitSecondsLeft,
  waitedViewerReason,
} from "~/lib/sync/waitForAll";

const waiting = {
  ...IDLE_WAIT,
  active: true,
  deadlineAtServerMs: 20_000,
  waiting: [{ viewerId: "v-an", displayName: "An", online: true }],
};

describe("wait for all", () => {
  it("counts down in whole seconds rounded up and never below zero", () => {
    expect(waitSecondsLeft(waiting, 10_001)).toBe(10);
    expect(waitSecondsLeft(waiting, 19_999)).toBe(1);
    expect(waitSecondsLeft(waiting, 25_000)).toBe(0);
  });

  it("knows whether the room is waiting for a given viewer", () => {
    expect(isWaitingFor(waiting, "v-an")).toBe(true);
    expect(isWaitingFor(waiting, "v-binh")).toBe(false);
    expect(isWaitingFor({ ...waiting, active: false }, "v-an")).toBe(false);
  });

  it("lets anyone force the room on under Everyone but only the Host under Host Only", () => {
    expect(canForceRun("everyone", false)).toBe(true);
    expect(canForceRun("hostOnly", false)).toBe(false);
    expect(canForceRun("hostOnly", true)).toBe(true);
  });

  it("restricts Play, Pause and Seek to the Host under Host Only", () => {
    expect(canControlPlayback("everyone", false)).toBe(true);
    expect(canControlPlayback("hostOnly", false)).toBe(false);
    expect(canControlPlayback("hostOnly", true)).toBe(true);
  });

  it("formats who is waited on and why (lagging vs disconnected)", () => {
    expect(waitedViewerReason(true)).toContain("Lagging");
    expect(waitedViewerReason(false)).toContain("mất kết nối");

    const summary = formatWaitSummary(
      {
        ...waiting,
        waiting: [
          { viewerId: "v-an", displayName: "An", online: true },
          { viewerId: "v-binh", displayName: "Bình", online: false },
        ],
      },
      "v-other",
    );
    expect(summary.waitingNames).toBe("An, Bình");
    expect(summary.reasons).toContain("An: Lagging");
    expect(summary.reasons).toContain("Bình: mất kết nối");
  });

  it("computes live accumulated delay cleanly while playing and while paused for a wait", () => {
    expect(liveDelayMsAt(IDLE_LIVE_STATE, 10_000)).toBe(0);
    expect(liveDelaySeconds(IDLE_LIVE_STATE, 10_000)).toBe(0);

    expect(
      liveDelaySeconds({ isLive: true, accumulatedDelayMs: 4_000, paused: false, pausedAtServerMs: null }, 20_000),
    ).toBe(4);
    expect(
      liveDelaySeconds({ isLive: true, accumulatedDelayMs: 4_000, paused: true, pausedAtServerMs: 17_000 }, 20_200),
    ).toBe(7);
  });
});
