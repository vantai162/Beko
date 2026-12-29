import { describe, expect, it } from "vitest";

import {
  YOUTUBE_PLAYER_STATE,
  createYouTubeDriftLoop,
  createYouTubePlayoutTarget,
  type YouTubePlayerApi,
} from "~/lib/external/youtubePlayout";
import type { Anchor } from "~/lib/contracts";
import { YOUTUBE_INITIAL_SEEK_LEAD_MS, YOUTUBE_POST_SEEK_SETTLE_MS } from "~/lib/sync/youtubeSync";

function createFakeYouTubePlayer(initial?: { state?: number; positionSec?: number; muted?: boolean }) {
  let state = initial?.state ?? YOUTUBE_PLAYER_STATE.CUED;
  let positionSec = initial?.positionSec ?? 0;
  let rate = 1;
  let muted = initial?.muted ?? false;
  const calls: string[] = [];
  let onStateChange: ((st: number) => void) | null = null;

  const player: YouTubePlayerApi = {
    playVideo: () => {
      calls.push("playVideo");
    },
    pauseVideo: () => {
      calls.push("pauseVideo");
      state = YOUTUBE_PLAYER_STATE.PAUSED;
    },
    seekTo: (sec, allow) => {
      calls.push(`seekTo(${sec.toFixed(2)},${allow})`);
      positionSec = sec;
    },
    getCurrentTime: () => positionSec,
    getDuration: () => 120,
    getPlayerState: () => state,
    getPlaybackRate: () => rate,
    setPlaybackRate: (next) => {
      calls.push(`setPlaybackRate(${next})`);
      rate = next;
    },
    getAvailablePlaybackRates: () => [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
    mute: () => {
      calls.push("mute");
      muted = true;
    },
    unMute: () => {
      calls.push("unMute");
      muted = false;
    },
    isMuted: () => muted,
    setVolume: (v) => {
      calls.push(`setVolume(${v})`);
    },
  };

  return {
    player,
    calls,
    setState: (next: number) => {
      state = next;
      onStateChange?.(next);
    },
    bindNotify: (cb: (st: number) => void) => {
      onStateChange = cb;
    },
    setPositionSec: (s: number) => {
      positionSec = s;
    },
  };
}

describe("youtubePlayout", () => {
  it("falls back to mute when browser blocks unmuted playVideo and restores sound explicitly", async () => {
    const timers: Array<{ fn: () => void; cancelled: boolean }> = [];
    const soundStates: boolean[] = [];
    const fake = createFakeYouTubePlayer({ state: YOUTUBE_PLAYER_STATE.PAUSED, muted: false });
    const handle = createYouTubePlayoutTarget(fake.player, {
      onSoundBlocked: (blocked) => soundStates.push(blocked),
      schedule: (fn) => {
        const entry = { fn, cancelled: false };
        timers.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    });
    fake.bindNotify(handle.notifyStateChange);

    // play() resolves immediately without stalling timed command execution.
    await handle.target.play();
    expect(fake.calls).toEqual(["unMute", "playVideo"]);
    expect(timers).toHaveLength(1);

    // Autoplay check triggers while player stays paused -> falls back to mute() and signals SoundBlocked.
    timers[0].fn();
    expect(fake.calls).toEqual(["unMute", "playVideo", "mute", "playVideo"]);
    expect(soundStates).toEqual([true]);

    // Explicit enableSound unmutes and clears notice.
    expect(handle.enableSound()).toBe(false);
    expect(soundStates).toEqual([true, false]);
    expect(fake.calls.slice(-2)).toEqual(["unMute", "setVolume(100)"]);
  });

  it("không tự phát khi seek lúc video mới nạp, và không dừng video đang phát", () => {
    const seekFrom = (state: number) => {
      const fake = createFakeYouTubePlayer({ state });
      const handle = createYouTubePlayoutTarget(fake.player, {
        onSoundBlocked: () => undefined,
        schedule: () => () => undefined,
      });
      void handle.target.seekTo(0);
      return fake.calls;
    };

    expect(seekFrom(YOUTUBE_PLAYER_STATE.CUED)).toEqual(["seekTo(0.00,true)", "pauseVideo"]);
    expect(seekFrom(YOUTUBE_PLAYER_STATE.UNSTARTED)).toEqual(["seekTo(0.00,true)", "pauseVideo"]);
    expect(seekFrom(YOUTUBE_PLAYER_STATE.PLAYING)).toEqual(["seekTo(0.00,true)"]);
  });

  it("bật tiếng lại theo âm lượng đã chọn", () => {
    const fake = createFakeYouTubePlayer({ state: YOUTUBE_PLAYER_STATE.PLAYING });
    const handle = createYouTubePlayoutTarget(fake.player, {
      onSoundBlocked: () => undefined,
      schedule: () => () => undefined,
    });

    handle.setVolume(0.3);
    handle.enableSound();
    expect(fake.calls).toEqual(["setVolume(30)", "unMute", "setVolume(30)"]);
  });

  it("resets non-1 playback rate on pause and resolves seekTo promptly upon state transition", async () => {
    const timers: Array<{ fn: () => void }> = [];
    const fake = createFakeYouTubePlayer({ state: YOUTUBE_PLAYER_STATE.PLAYING });
    fake.player.setPlaybackRate(1.05);
    const handle = createYouTubePlayoutTarget(fake.player, {
      onSoundBlocked: () => undefined,
      schedule: (fn) => {
        timers.push({ fn });
        return () => undefined;
      },
    });

    handle.target.pause();
    expect(fake.player.getPlaybackRate()).toBe(1);

    let resolved = false;
    const seekPromise = handle.target.seekTo(12_500).then(() => {
      resolved = true;
    });
    expect(resolved).toBe(false);
    handle.notifyStateChange(YOUTUBE_PLAYER_STATE.PLAYING);
    await seekPromise;
    expect(resolved).toBe(true);
    expect(fake.player.getCurrentTime()).toBe(12.5);
  });

  it("applies 0.05 rate drift correction, seek cooldown, free policy reset, and skips learning on cold CUED start", () => {
    const loop = createYouTubeDriftLoop();
    const anchor: Anchor = { positionMs: 10_000, atServerMs: 1_000, playing: true };

    loop.markAfterSeek(1_000, true);
    // Warm up past settle window (1400 ms) with +60 ms ahead drift -> slows to 0.95 without updating lead from cold CUED.
    const t0 = 1_000 + YOUTUBE_POST_SEEK_SETTLE_MS + 100;
    for (let i = 0; i < 3; i++) {
      const t = t0 + i * 100;
      const expectedPos = anchor.positionMs + (t - anchor.atServerMs);
      const act = loop.sample({
        atServerMs: t,
        positionMs: expectedPos + 60,
        playing: true,
        anchor,
        policy: "waitForAll",
        measuring: true,
        playerRate: 1,
      });
      if (i < 2) {
        expect(act).toEqual({ kind: "none" });
      } else {
        expect(act).toEqual({ kind: "rate", rate: 0.95 });
      }
    }
    expect(loop.seekLeadMs()).toBe(YOUTUBE_INITIAL_SEEK_LEAD_MS);

    // Persistent +400 ms drift across sliding window triggers seek, and cooldown suppresses immediate re-seek.
    let seekAct = loop.sample({
      atServerMs: t0 + 300,
      positionMs: anchor.positionMs + (t0 + 300 - anchor.atServerMs) + 400,
      playing: true,
      anchor,
      policy: "degradeThenSkip",
      measuring: true,
      playerRate: 0.95,
    });
    expect(seekAct.kind).toBe("none"); // median still +60 (1-sample outlier suppressed)

    for (const dt of [400, 500, 600]) {
      const t = t0 + dt;
      seekAct = loop.sample({
        atServerMs: t,
        positionMs: anchor.positionMs + (t - anchor.atServerMs) + 400,
        playing: true,
        anchor,
        policy: "degradeThenSkip",
        measuring: true,
        playerRate: 0.95,
      });
    }
    expect(seekAct.kind).toBe("seek");

    const freeReset = loop.sample({
      atServerMs: t0 + 700,
      positionMs: 1000,
      playing: true,
      anchor,
      policy: "free",
      measuring: true,
      playerRate: 0.95,
    });
    expect(freeReset).toEqual({ kind: "rate", rate: 1 });
  });
});
