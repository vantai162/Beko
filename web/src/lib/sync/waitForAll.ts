import type { PlaybackControl, RoomWait } from "~/lib/contracts";

// Cùng giá trị với WaitForAllRules của coordinator (server/Beko.Server/Domain/WaitForAll.cs); đều là lựa chọn UX.
export const DEFAULT_WAIT_TIMEOUT_MS = 15_000;
export const MIN_WAIT_TIMEOUT_MS = 5_000;
export const MAX_WAIT_TIMEOUT_MS = 120_000;

// CONTEXT.md — Playback Control: Host Only chỉ cho Host điều khiển Play/Pause/Seek và bỏ chờ cho cả phòng
// (sync-policy.md mục 8); tự rút khỏi đợt chờ cho chính mình thì ai cũng được.
export const canControlPlayback = (playbackControl: PlaybackControl, isHost: boolean) =>
  playbackControl === "everyone" || isHost;

export const canForceRun = (playbackControl: PlaybackControl, isHost: boolean) =>
  canControlPlayback(playbackControl, isHost);

// Số giây còn lại hiện trên màn chờ, làm tròn lên để không hiện "còn 0 s" khi chưa hết.
export function waitSecondsLeft(wait: RoomWait, serverNowMs: number): number {
  return wait.deadlineAtServerMs === null ? 0 : Math.max(0, Math.ceil((wait.deadlineAtServerMs - serverNowMs) / 1000));
}

export const isWaitingFor = (wait: RoomWait, viewerId: string | null) =>
  wait.active && wait.waiting.some((viewer) => viewer.viewerId === viewerId);

export const IDLE_WAIT: RoomWait = {
  active: false,
  deadlineAtServerMs: null,
  waiting: [],
  endReason: null,
  endedBy: null,
  fallenBack: [],
};
