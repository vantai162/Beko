import type { Anchor, SyncPolicy } from "~/lib/contracts";
import { playheadErrorMs, positionAtMs } from "~/lib/sync/anchor";
import type { PlayoutTarget } from "~/lib/sync/commands";
import { median } from "~/lib/sync/driftCorrection";
import {
  DEFAULT_YOUTUBE_SYNC_CONFIG,
  YOUTUBE_AUTOPLAY_CHECK_MS,
  YOUTUBE_COARSE_RATE_DELTA,
  YOUTUBE_DEFAULT_RATE_DELTA,
  YOUTUBE_ERROR_WINDOW_MS,
  YOUTUBE_INITIAL_SEEK_LEAD_MS,
  YOUTUBE_POST_SEEK_SETTLE_MS,
  YOUTUBE_SEEK_COOLDOWN_MS,
  YOUTUBE_SEEK_RESOLVE_TIMEOUT_MS,
  decideYouTubeCorrection,
  nextYouTubeSeekLeadMs,
  snapYouTubeRate,
} from "~/lib/sync/youtubeSync";

// Trạng thái của YouTube IFrame Player API (https://developers.google.com/youtube/iframe_api_reference#Events).
export const YOUTUBE_PLAYER_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

export type YouTubePlayerApi = {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getPlaybackRate: () => number;
  setPlaybackRate: (suggestedRate: number) => void;
  getAvailablePlaybackRates: () => number[];
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  setVolume?: (volume: number) => void;
};

// Ngưỡng tối thiểu số mẫu trong cửa sổ trượt 500 ms ở nhịp 10 Hz trước khi quyết định Drift Correction (#81).
const MIN_ERROR_WINDOW_SAMPLES = 3;
// Khoảng trễ sau setPlaybackRate(1.05/0.95) trước khi fallback sang bước thô nếu embed không nhận bước 0.05 (#81).
const FINE_RATE_VERIFY_MS = 450;

export type YouTubeTargetCallbacks = {
  onSoundBlocked: (blocked: boolean) => void;
  schedule: (fn: () => void, delayMs: number) => () => void;
};

export type YouTubeTargetHandle = {
  target: PlayoutTarget;
  notifyStateChange: (state: number) => void;
  enableSound: () => boolean;
  setVolume: (volume: number) => void;
  resetRate: () => void;
  dispose: () => void;
};

// Đưa YouTube IFrame Player vào giao diện PlayoutTarget chung với Media File (commands.ts, joining.ts).
// Không gọi player.mute() mặc định vì Chromium tự pause video YouTube đang mute khi tab bị ẩn (#81).
export function createYouTubePlayoutTarget(
  player: YouTubePlayerApi,
  callbacks: YouTubeTargetCallbacks,
): YouTubeTargetHandle {
  let disposed = false;
  let volumePercent = 100;
  let cancelAutoplayCheck: (() => void) | null = null;
  let seekWaiters: Array<() => void> = [];

  const clearAutoplayCheck = () => {
    cancelAutoplayCheck?.();
    cancelAutoplayCheck = null;
  };

  const resolveSeekWaiters = () => {
    if (seekWaiters.length === 0) {
      return;
    }
    const pending = seekWaiters;
    seekWaiters = [];
    for (const done of pending) {
      done();
    }
  };

  const resetRate = () => {
    if (player.getPlaybackRate() !== 1) {
      player.setPlaybackRate(1);
    }
  };

  const target: PlayoutTarget = {
    play: async () => {
      if (disposed) {
        return;
      }
      clearAutoplayCheck();
      player.unMute();
      player.playVideo();
      // Kiểm tra bất đồng bộ để target.play() kết thúc ngay đúng mốc lệnh, không đội lateMs của runCommand/runJoin.
      cancelAutoplayCheck = callbacks.schedule(() => {
        if (disposed) {
          return;
        }
        const st = player.getPlayerState();
        if (
          (st === YOUTUBE_PLAYER_STATE.PAUSED ||
            st === YOUTUBE_PLAYER_STATE.CUED ||
            st === YOUTUBE_PLAYER_STATE.UNSTARTED) &&
          !player.isMuted()
        ) {
          player.mute();
          player.playVideo();
          callbacks.onSoundBlocked(true);
        } else {
          callbacks.onSoundBlocked(player.isMuted());
        }
      }, YOUTUBE_AUTOPLAY_CHECK_MS);
    },
    pause: () => {
      clearAutoplayCheck();
      resetRate();
      player.pauseVideo();
    },
    seekTo: (positionMs: number) =>
      new Promise<void>((resolve) => {
        if (disposed) {
          resolve();
          return;
        }
        let settled = false;
        let cancelTimeout: (() => void) | null = null;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          cancelTimeout?.();
          resolve();
        };
        seekWaiters.push(finish);
        cancelTimeout = callbacks.schedule(finish, YOUTUBE_SEEK_RESOLVE_TIMEOUT_MS);
        const state = player.getPlayerState();
        const neverPlayed = state === YOUTUBE_PLAYER_STATE.CUED || state === YOUTUBE_PLAYER_STATE.UNSTARTED;
        player.seekTo(Math.max(0, positionMs / 1000), true);
        // seekTo trên video chưa phát lần nào làm YouTube tự phát (iframe_api_reference#seekTo), kể cả khi Room đang dừng.
        if (neverPlayed) {
          player.pauseVideo();
        }
      }),
    positionMs: () => Math.max(0, player.getCurrentTime() * 1000),
    advancing: () => {
      const st = player.getPlayerState();
      return st === YOUTUBE_PLAYER_STATE.PLAYING || st === YOUTUBE_PLAYER_STATE.BUFFERING;
    },
  };

  return {
    target,
    notifyStateChange: (state) => {
      if (
        state === YOUTUBE_PLAYER_STATE.PLAYING ||
        state === YOUTUBE_PLAYER_STATE.PAUSED ||
        state === YOUTUBE_PLAYER_STATE.CUED ||
        state === YOUTUBE_PLAYER_STATE.ENDED
      ) {
        resolveSeekWaiters();
      }
      if (state === YOUTUBE_PLAYER_STATE.PLAYING) {
        clearAutoplayCheck();
        callbacks.onSoundBlocked(player.isMuted());
      }
    },
    enableSound: () => {
      if (disposed) {
        return false;
      }
      player.unMute();
      player.setVolume?.(volumePercent);
      const st = player.getPlayerState();
      const stillMuted = player.isMuted();
      if (stillMuted && (st === YOUTUBE_PLAYER_STATE.PLAYING || st === YOUTUBE_PLAYER_STATE.BUFFERING)) {
        return true;
      }
      callbacks.onSoundBlocked(false);
      return false;
    },
    setVolume: (volume) => {
      volumePercent = Math.round(volume * 100);
      player.setVolume?.(volumePercent);
    },
    resetRate,
    dispose: () => {
      disposed = true;
      clearAutoplayCheck();
      resolveSeekWaiters();
    },
  };
}

export type YouTubeDriftAction =
  { kind: "none" } | { kind: "rate"; rate: number } | { kind: "seek"; targetMs: number; errorMs: number };

export type YouTubeDriftLoop = {
  sample: (input: {
    atServerMs: number;
    positionMs: number;
    playing: boolean;
    anchor: Anchor;
    policy: SyncPolicy;
    measuring: boolean;
    playerRate: number;
    availableRates?: readonly number[];
  }) => YouTubeDriftAction;
  markAfterSeek: (nowServerMs: number, wasColdCued: boolean) => void;
  resetWindow: () => void;
  seekLeadMs: () => number;
};

// Vòng Drift Correction riêng cho YouTube IFrame API (cùng tham số thực nghiệm #81: bước tốc độ 0.05, ngưỡng seek
// 250 ms, cooldown 3.5 s, và không học lead từ lần khởi động nguội CUED).
export function createYouTubeDriftLoop(): YouTubeDriftLoop {
  let errors: { atMs: number; errorMs: number }[] = [];
  let seekLeadMs = YOUTUBE_INITIAL_SEEK_LEAD_MS;
  let settlingUntilMs = 0;
  let learnLeadPending = false;
  let fromColdCued = false;
  let lastSeekAtMs = -Infinity;
  let activeRate = 1;
  let fineRateRequestedAtMs: number | null = null;
  let fineRateRequestedValue = 1;
  let fineRateSupported = true;

  return {
    sample({ atServerMs, positionMs, playing, anchor, policy, measuring, playerRate, availableRates }) {
      if (policy === "free") {
        errors = [];
        activeRate = 1;
        fineRateRequestedAtMs = null;
        return playerRate !== 1 ? { kind: "rate", rate: 1 } : { kind: "none" };
      }
      if (!measuring || !anchor.playing || !playing || atServerMs < settlingUntilMs) {
        return { kind: "none" };
      }

      if (
        fineRateSupported &&
        fineRateRequestedAtMs !== null &&
        Math.abs(fineRateRequestedValue - 1) > 0 &&
        Math.abs(fineRateRequestedValue - 1) < 0.25 &&
        atServerMs - fineRateRequestedAtMs >= FINE_RATE_VERIFY_MS
      ) {
        if (Math.abs(playerRate - 1) < 0.01) {
          fineRateSupported = false;
        }
        fineRateRequestedAtMs = null;
      }

      const errMs = playheadErrorMs(positionMs, atServerMs, anchor);
      errors.push({ atMs: atServerMs, errorMs: errMs });
      errors = errors.filter((e) => e.atMs >= atServerMs - YOUTUBE_ERROR_WINDOW_MS);
      if (errors.length < MIN_ERROR_WINDOW_SAMPLES) {
        return { kind: "none" };
      }

      const medErr = median(errors.map((e) => e.errorMs));
      if (learnLeadPending) {
        learnLeadPending = false;
        seekLeadMs = nextYouTubeSeekLeadMs(seekLeadMs, medErr, fromColdCued);
        fromColdCued = false;
      }

      const decision = decideYouTubeCorrection(medErr, {
        ...DEFAULT_YOUTUBE_SYNC_CONFIG,
        mode: fineRateSupported ? "rateSeek" : "coarseRateSeek",
        rateDelta: fineRateSupported ? YOUTUBE_DEFAULT_RATE_DELTA : YOUTUBE_COARSE_RATE_DELTA,
        activeRate,
      });

      if (decision.kind === "seek") {
        if (atServerMs - lastSeekAtMs < YOUTUBE_SEEK_COOLDOWN_MS) {
          return { kind: "none" };
        }
        lastSeekAtMs = atServerMs;
        settlingUntilMs = atServerMs + YOUTUBE_POST_SEEK_SETTLE_MS;
        learnLeadPending = true;
        fromColdCued = false;
        errors = [];
        activeRate = 1;
        fineRateRequestedAtMs = null;
        return {
          kind: "seek",
          targetMs: positionAtMs(anchor, atServerMs + seekLeadMs),
          errorMs: medErr,
        };
      }

      const snappedRate = snapYouTubeRate(decision.rate, fineRateSupported, availableRates);
      if (snappedRate !== activeRate || snappedRate !== playerRate) {
        activeRate = snappedRate;
        if (Math.abs(snappedRate - 1) > 0 && Math.abs(snappedRate - 1) < 0.25) {
          fineRateRequestedAtMs = atServerMs;
          fineRateRequestedValue = snappedRate;
        } else {
          fineRateRequestedAtMs = null;
        }
        return { kind: "rate", rate: snappedRate };
      }
      return { kind: "none" };
    },

    markAfterSeek(nowServerMs, coldCued) {
      errors = [];
      activeRate = 1;
      fineRateRequestedAtMs = null;
      settlingUntilMs = nowServerMs + YOUTUBE_POST_SEEK_SETTLE_MS;
      learnLeadPending = true;
      fromColdCued = coldCued;
    },

    resetWindow() {
      errors = [];
      activeRate = 1;
      fineRateRequestedAtMs = null;
    },

    seekLeadMs: () => seekLeadMs,
  };
}
