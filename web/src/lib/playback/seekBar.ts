// Lựa chọn UX: sau khi thả thanh tua, giữ chỗ vừa chọn tới khi lệnh của Room chạy, để thanh không giật về chỗ cũ.
export const SEEK_HOLD_MS = 2_000;
export const SEEK_ARRIVED_MS = 1_500;

export type SeekHold = { positionMs: number; startedAtMs: number };

export function isSeekHeld(hold: SeekHold | null, roomPositionMs: number, nowMs: number): hold is SeekHold {
  return (
    hold !== null &&
    nowMs - hold.startedAtMs < SEEK_HOLD_MS &&
    Math.abs(roomPositionMs - hold.positionMs) > SEEK_ARRIVED_MS
  );
}

export function clampPosition(positionMs: number, durationMs: number): number {
  return Math.min(durationMs, Math.max(0, positionMs));
}
