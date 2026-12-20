import { describe, expect, it } from "vitest";

import type { Anchor } from "~/lib/contracts";
import type { CommandClock, PlayoutTarget } from "~/lib/sync/commands";
import { JOIN_PREPARE_MS, planMerge, runJoin } from "~/lib/sync/joining";

const playing: Anchor = { positionMs: 60_000, atServerMs: 10_000, playing: true };

// Đồng hồ giả như commands.test.ts; seek tốn seekCostMs[i] ms giờ server cho lần seek thứ i.
function fakeRoom(startMs: number, seekCostMs: number[]) {
  let nowMs = startMs;
  let playingNow = false;
  const calls: { call: string; atMs: number; positionMs?: number }[] = [];
  const clock: CommandClock = {
    serverNowMs: () => (nowMs += 0.5),
    sleep: async (ms) => {
      nowMs += ms;
    },
  };
  const target: PlayoutTarget = {
    play: async () => {
      playingNow = true;
      calls.push({ call: "play", atMs: nowMs });
    },
    pause: () => {
      playingNow = false;
      calls.push({ call: "pause", atMs: nowMs });
    },
    seekTo: async (positionMs) => {
      nowMs += seekCostMs.shift() ?? 50;
      calls.push({ call: "seek", atMs: nowMs, positionMs });
    },
    positionMs: () => 0,
    advancing: () => playingNow,
  };
  return { clock, target, calls, videoPlaying: () => playingNow };
}

describe("planMerge", () => {
  it("returns to the paused position no matter how long ago the Room paused", () => {
    const paused: Anchor = { positionMs: 42_000, atServerMs: 10_000, playing: false };

    expect(planMerge(paused, 10_000 + 3_600_000, false, 1_000, 200)).toEqual({
      action: "pause",
      atServerMs: 3_610_000,
      seekToMs: 42_000,
    });
  });

  it("prerolls to where the Room will be at the merge moment", () => {
    expect(planMerge(playing, 20_000, false, 1_000, 200)).toEqual({
      action: "play",
      atServerMs: 21_000,
      prerollToMs: 60_000 + 11_000 + 200,
    });
  });

  it("waits for a resume that is still scheduled in the future", () => {
    const resume: Anchor = { positionMs: 5_000, atServerMs: 30_000, playing: true };

    expect(planMerge(resume, 28_000, false, 1_000, 200)).toEqual({
      action: "play",
      atServerMs: 30_000,
      prerollToMs: 5_200,
    });
  });

  it("only seeks when the video is already playing after a reconnect", () => {
    expect(planMerge(playing, 20_000, true, 1_000, 200).action).toBe("seekPlaying");
  });
});

describe("runJoin", () => {
  it("merges on time without touching anything but this Viewer", async () => {
    const room = fakeRoom(20_000, [80]);
    const phases: string[] = [];

    const outcome = await runJoin(room.target, room.clock, {
      room: () => ({ anchor: playing, seq: 3 }),
      videoPlaying: room.videoPlaying,
      seekLeadMs: 200,
      onPhase: (phase) => phases.push(phase),
    });

    expect(outcome.attempts).toBe(1);
    expect(outcome.lateMs).toBeLessThan(5);
    expect(room.calls.map((c) => c.call)).toEqual(["seek", "play"]);
    expect(room.calls[1].atMs).toBeGreaterThanOrEqual(20_000 + JOIN_PREPARE_MS);
    expect(phases).toEqual(["loading", "merging"]);
  });

  it("retries with a longer preparation when the seek misses the merge moment", async () => {
    const room = fakeRoom(20_000, [1_500, 100]);

    const outcome = await runJoin(room.target, room.clock, {
      room: () => ({ anchor: playing, seq: 3 }),
      videoPlaying: room.videoPlaying,
      seekLeadMs: 200,
      onPhase: () => undefined,
    });

    expect(outcome.attempts).toBe(2);
    expect(outcome.prepareMs).toBe(2 * JOIN_PREPARE_MS);
    expect(outcome.lateMs).toBeLessThan(5);
    expect(room.calls.map((c) => c.call)).toEqual(["seek", "play", "pause", "seek", "play"]);
  });

  it("follows a command that arrives while joining", async () => {
    const room = fakeRoom(20_000, [50]);
    const paused: Anchor = { positionMs: 90_000, atServerMs: 20_500, playing: false };

    // Lệnh pause tới khi Viewer đã seek xong và đang chờ mốc nhập vào.
    const outcome = await runJoin(room.target, room.clock, {
      room: () => (room.calls.length === 0 ? { anchor: playing, seq: 3 } : { anchor: paused, seq: 4 }),
      videoPlaying: room.videoPlaying,
      seekLeadMs: 200,
      onPhase: () => undefined,
    });

    expect(outcome.plan).toEqual({ action: "pause", atServerMs: expect.any(Number), seekToMs: 90_000 });
    expect(room.calls.some((c) => c.call === "play")).toBe(false);
  });
});
