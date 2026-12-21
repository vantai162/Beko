import type { PlaybackCommandKind, ViewerState } from "~/lib/contracts";

// Thời gian hồi phục (sync-policy.md mục 24): từ mốc của lệnh tới lúc mọi Viewer đang xem về In sync, đọc từ timeline
// Skew (#20). Sau seek, mỗi Viewer báo Correcting rồi In sync (startRecovery), nên mốc về In sync luôn có trong timeline.
// Số này gồm cả settleMs (1 s giữ lệch nhỏ trước khi báo In sync, sync-zones.md).

export type TimelineCommand = { atServerMs: number; kind: PlaybackCommandKind };
export type TimelineState = { viewerId: string; atServerMs: number; state: ViewerState };

// recoveredMs null: có Viewer chưa về In sync trước lệnh kế tiếp (hoặc trước khi timeline hết).
export type Recovery = {
  atServerMs: number;
  kind: PlaybackCommandKind;
  viewers: number;
  recoveredMs: number | null;
  slowestViewerId: string | null;
};

const notWatching = new Set<ViewerState>(["joining", "away"]);

export function recoveryAfterCommands(
  commands: readonly TimelineCommand[],
  states: readonly TimelineState[],
  kinds: readonly PlaybackCommandKind[] = ["seek"],
): Recovery[] {
  const sortedCommands = [...commands].sort((a, b) => a.atServerMs - b.atServerMs);
  const sortedStates = [...states].sort((a, b) => a.atServerMs - b.atServerMs);
  return sortedCommands.flatMap((command, i) => {
    if (!kinds.includes(command.kind)) {
      return [];
    }
    const until = sortedCommands[i + 1]?.atServerMs ?? Infinity;
    const lastBefore = new Map<string, ViewerState>();
    for (const s of sortedStates) {
      if (s.atServerMs <= command.atServerMs) {
        lastBefore.set(s.viewerId, s.state);
      }
    }
    const watching = [...lastBefore].filter(([, state]) => !notWatching.has(state)).map(([id]) => id);
    let recoveredMs: number | null = 0;
    let slowestViewerId: string | null = null;
    for (const viewerId of watching) {
      const back = sortedStates.find(
        (s) =>
          s.viewerId === viewerId && s.state === "inSync" && s.atServerMs > command.atServerMs && s.atServerMs < until,
      );
      if (!back) {
        recoveredMs = null;
        slowestViewerId = viewerId;
        break;
      }
      if (back.atServerMs - command.atServerMs >= (recoveredMs ?? 0)) {
        recoveredMs = back.atServerMs - command.atServerMs;
        slowestViewerId = viewerId;
      }
    }
    return [
      { atServerMs: command.atServerMs, kind: command.kind, viewers: watching.length, recoveredMs, slowestViewerId },
    ];
  });
}
