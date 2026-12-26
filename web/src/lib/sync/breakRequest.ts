import type { PlaybackControl, RoomBreakState } from "~/lib/contracts";
import { formatMediaPosition } from "~/lib/roomNotices";
import { canControlPlayback } from "~/lib/sync/waitForAll";

// Lựa chọn UX (sync-policy.md mục 22, Gợi ý cho team): "Tôi quay lại rồi" chạy lại sau đếm ngược 3-2-1 (3 s).
export const BREAK_RESUME_COUNTDOWN_MS = 3_000;

export const IDLE_BREAK_STATE: RoomBreakState = {
  active: false,
  phase: "none",
  requesterViewerId: null,
  requesterDisplayName: null,
  note: null,
  willingViewers: [],
  requestedAtServerMs: null,
  pausedAtServerMs: null,
  resumeAtServerMs: null,
  endReason: null,
  endedBy: null,
};

export function breakCountdownSecondsLeft(state: RoomBreakState, nowMs: number): number {
  if (!state.active || state.phase !== "resuming" || state.resumeAtServerMs === null) {
    return 0;
  }

  return Math.max(0, Math.ceil((state.resumeAtServerMs - nowMs) / 1000));
}

export function formatMissedBreakDuration(missedMs: number): string {
  return formatMediaPosition(missedMs);
}

export function buildBreakReturnBannerText(missedMs: number): string {
  return `Bạn đã lỡ ${formatMissedBreakDuration(missedMs)} · Đang nhập vào vị trí hiện tại của phòng (không có xem lại riêng).`;
}

export function getBreakOverrideAccess(
  playbackControl: PlaybackControl,
  isHost: boolean,
  isRequester: boolean,
  allowRequester: boolean,
): { allowed: boolean; lockedReason: string | null } {
  if ((allowRequester && isRequester) || canControlPlayback(playbackControl, isHost)) {
    return { allowed: true, lockedReason: null };
  }

  return {
    allowed: false,
    lockedReason: "Bị khoá: Playback Control là Host Only — chỉ Host thao tác được.",
  };
}
