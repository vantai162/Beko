import { describe, expect, it } from "vitest";

import type { Anchor, PlaybackCommand } from "~/lib/contracts";
import { planCommand, runCommand, type CommandClock, type PlayoutTarget } from "~/lib/sync/commands";

const command = (kind: PlaybackCommand["kind"], anchor: Anchor): PlaybackCommand => ({
  kind,
  anchor,
  issuedBy: "v-1",
  seq: 1,
  leadMs: 500,
});

const paused: Anchor = { positionMs: 10_000, atServerMs: 0, playing: false };
const playing: Anchor = { positionMs: 10_000, atServerMs: 0, playing: true };

describe("planCommand", () => {
  it("prerolls past the start position before resuming", () => {
    const plan = planCommand(paused, command("play", { positionMs: 10_000, atServerMs: 5_000, playing: true }), 200);

    expect(plan).toEqual({ action: "play", atServerMs: 5_000, prerollToMs: 10_200 });
  });

  it("pauses then returns to the exact anchor position", () => {
    const plan = planCommand(playing, command("pause", { positionMs: 15_000, atServerMs: 5_000, playing: false }), 200);

    expect(plan).toEqual({ action: "pause", atServerMs: 5_000, seekToMs: 15_000 });
  });

  it("distinguishes seeking while playing from seeking while paused", () => {
    const whilePlaying = command("seek", { positionMs: 40_000, atServerMs: 5_000, playing: true });
    const whilePaused = command("seek", { positionMs: 40_000, atServerMs: 5_000, playing: false });

    expect(planCommand(playing, whilePlaying, 200).action).toBe("seekPlaying");
    expect(planCommand(paused, whilePaused, 200)).toEqual({
      action: "seekPaused",
      atServerMs: 5_000,
      seekToMs: 40_000,
    });
  });
});

// Đồng hồ giả: sleep đẩy giờ đi đúng chừng đó, mỗi lần đọc giờ trôi thêm 0,5 ms để vòng quay cuối kết thúc.
function fakeClock(startMs: number) {
  let nowMs = startMs;
  const clock: CommandClock = {
    serverNowMs: () => (nowMs += 0.5),
    sleep: async (ms) => {
      nowMs += ms;
    },
  };
  return clock;
}

function recordingTarget(clock: CommandClock) {
  const calls: { call: string; atMs: number; positionMs?: number }[] = [];
  const target: PlayoutTarget = {
    play: async () => {
      calls.push({ call: "play", atMs: clock.serverNowMs() });
    },
    pause: () => calls.push({ call: "pause", atMs: clock.serverNowMs() }),
    seekTo: async (positionMs) => {
      calls.push({ call: "seek", atMs: clock.serverNowMs(), positionMs });
    },
  };
  return { calls, target };
}

describe("runCommand", () => {
  it("prerolls immediately and starts playback no earlier than the anchor", async () => {
    const clock = fakeClock(1_000);
    const { calls, target } = recordingTarget(clock);

    const outcome = await runCommand(
      { action: "play", atServerMs: 1_500, prerollToMs: 10_200 },
      target,
      clock,
      200,
      () => true,
    );

    expect(calls.map((c) => c.call)).toEqual(["seek", "play"]);
    expect(calls[0].atMs).toBeLessThan(1_010);
    expect(calls[1].atMs).toBeGreaterThanOrEqual(1_500);
    if ("superseded" in outcome) {
      throw new Error("không bị thay");
    }
    expect(outcome.marginMs).toBeGreaterThan(495);
    expect(outcome.lateMs).toBeGreaterThanOrEqual(0);
    expect(outcome.lateMs).toBeLessThan(5);
  });

  it("seeks while playing to where the Room will be once the seek settles", async () => {
    const clock = fakeClock(1_000);
    const { calls, target } = recordingTarget(clock);
    const anchor = { positionMs: 40_000, atServerMs: 1_500, playing: true };

    await runCommand({ action: "seekPlaying", atServerMs: 1_500, anchor }, target, clock, 200, () => true);

    expect(calls[0].positionMs).toBeGreaterThanOrEqual(40_200);
    expect(calls[0].positionMs).toBeLessThan(40_210);
  });

  it("drops a command superseded while waiting for its moment", async () => {
    const clock = fakeClock(1_000);
    const { calls, target } = recordingTarget(clock);

    const outcome = await runCommand(
      { action: "pause", atServerMs: 1_500, seekToMs: 15_000 },
      target,
      clock,
      200,
      () => false,
    );

    expect(outcome).toEqual({ superseded: true });
    expect(calls).toEqual([]);
  });
});
