import { describe, expect, it } from "vitest";

import type { Anchor, PlaybackCommand } from "~/lib/contracts";
import {
  PAUSE_CATCH_UP_MIN_MS,
  PAUSE_CATCH_UP_POLL_MS,
  planCommand,
  runCommand,
  type CommandClock,
  type PlayoutTarget,
} from "~/lib/sync/commands";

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
    const plan = planCommand(
      paused,
      command("play", { positionMs: 10_000, atServerMs: 5_000, playing: true }),
      200,
      false,
    );

    expect(plan).toEqual({ action: "play", atServerMs: 5_000, prerollToMs: 10_200 });
  });

  it("pauses then returns to the exact anchor position", () => {
    const plan = planCommand(
      playing,
      command("pause", { positionMs: 15_000, atServerMs: 5_000, playing: false }),
      200,
      true,
    );

    expect(plan).toEqual({ action: "pause", atServerMs: 5_000, seekToMs: 15_000 });
  });

  it("distinguishes seeking while playing from seeking while paused", () => {
    const whilePlaying = command("seek", { positionMs: 40_000, atServerMs: 5_000, playing: true });
    const whilePaused = command("seek", { positionMs: 40_000, atServerMs: 5_000, playing: false });

    expect(planCommand(playing, whilePlaying, 200, true).action).toBe("seekPlaying");
    expect(planCommand(paused, whilePaused, 200, false)).toEqual({
      action: "seekPaused",
      atServerMs: 5_000,
      seekToMs: 40_000,
    });
  });

  it("starts a video whose play was superseded by a seek before its scheduled time", () => {
    const seek = command("seek", { positionMs: 40_000, atServerMs: 5_000, playing: true });

    expect(planCommand(playing, seek, 200, false)).toEqual({ action: "play", atServerMs: 5_000, prerollToMs: 40_200 });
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
    positionMs: () => 15_000,
    advancing: () => true,
  };
  return { calls, target };
}

// Viewer đi sau Room: video tiến theo đồng hồ giả từ fromMs; đứng hình thì không tiến.
function laggingTarget(clock: CommandClock, fromMs: number, stalled = false) {
  const { calls, target } = recordingTarget(clock);
  const startedAtMs = clock.serverNowMs();
  let paused = false;
  let pausedAtMs = 0;
  const position = () => (stalled ? fromMs : fromMs + clock.serverNowMs() - startedAtMs);
  return {
    calls,
    target: {
      ...target,
      pause: () => {
        pausedAtMs = position();
        paused = true;
        target.pause();
      },
      positionMs: () => (paused ? pausedAtMs : position()),
      advancing: () => !paused,
    },
  };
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

  it("lets a viewer behind the Room play on up to the pause position instead of jumping", async () => {
    const clock = fakeClock(1_000);
    const { calls, target } = laggingTarget(clock, 12_000);

    await runCommand({ action: "pause", atServerMs: 1_500, seekToMs: 15_000 }, target, clock, 200, () => true);

    const pause = calls.find((c) => c.call === "pause")!;
    // Tới mốc thì còn đi sau 2,5 s: phát tiếp 2,5 s (đi đúng từng ms của đồng hồ) rồi mới dừng.
    expect(pause.atMs).toBeGreaterThanOrEqual(4_000);
    expect(pause.atMs).toBeLessThan(4_000 + 2 * PAUSE_CATCH_UP_POLL_MS);
    expect(calls.at(-1)).toMatchObject({ call: "seek", positionMs: 15_000 });
  });

  it("stays put on a stalled catch-up until a newer command replaces the pause", async () => {
    const clock = fakeClock(1_000);
    const { calls, target } = laggingTarget(clock, 12_000, true);
    let current = true;
    const isCurrent = () => {
      if (clock.serverNowMs() > 9_000) {
        current = false;
      }
      return current;
    };

    const outcome = await runCommand(
      { action: "pause", atServerMs: 1_500, seekToMs: 15_000 },
      target,
      clock,
      200,
      isCurrent,
    );

    expect(outcome).toEqual({ superseded: true });
    expect(calls).toEqual([]);
  });

  it("pauses and snaps back when only a dead zone behind", async () => {
    const clock = fakeClock(1_000);
    const { calls, target } = laggingTarget(clock, 15_000 - PAUSE_CATCH_UP_MIN_MS / 2 - 500);

    await runCommand({ action: "pause", atServerMs: 1_500, seekToMs: 15_000 }, target, clock, 200, () => true);

    expect(calls.map((c) => c.call)).toEqual(["pause", "seek"]);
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

  it("starts a video that stopped between planning a seek and running it", async () => {
    const clock = fakeClock(1_000);
    const { calls, target } = recordingTarget(clock);
    const stoppedTarget: PlayoutTarget = { ...target, advancing: () => false };

    await runCommand(
      planCommand(playing, command("seek", { positionMs: 50_000, atServerMs: 1_500, playing: true }), 100, true),
      stoppedTarget,
      clock,
      100,
      () => true,
    );

    expect(calls.map((c) => c.call)).toEqual(["seek", "play"]);
  });

  it("leaves the video paused when the Room pauses while an earlier seek is still loading", async () => {
    const clock = fakeClock(1_000);
    const { calls, target } = recordingTarget(clock);
    let current = true;
    const slowTarget: PlayoutTarget = {
      ...target,
      advancing: () => false,
      seekTo: async (positionMs) => {
        await target.seekTo(positionMs);
        current = false;
      },
    };

    const outcome = await runCommand(
      planCommand(playing, command("seek", { positionMs: 50_000, atServerMs: 1_500, playing: true }), 100, true),
      slowTarget,
      clock,
      100,
      () => current,
    );

    expect(outcome).toEqual({ superseded: true });
    expect(calls.map((c) => c.call)).toEqual(["seek"]);
  });
});
