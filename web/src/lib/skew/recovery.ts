import type { PlaybackCommandKind, ViewerState } from "~/lib/contracts";

// Thời gian hồi phục (sync-policy.md mục 24): từ lúc lệnh phát ra tới lúc mọi Viewer đang xem về In sync, đọc từ timeline
// Skew (#20). Timeline ghi lệnh ở mốc có hiệu lực, tức lúc phát ra cộng leadMs, nên phải trừ lại leadMs. Sau seek, mỗi Viewer báo Correcting rồi In sync (startRecovery), nên mốc về In sync luôn có trong timeline.
// Sau resume thì không: Viewer đang In sync lúc có lệnh và không báo gì tới lệnh kế tiếp là chưa từng lệch, tính 0.
// Số này gồm cả settleMs (1 s giữ lệch nhỏ trước khi báo In sync, sync-zones.md).

export type TimelineCommand = { atServerMs: number; leadMs: number; kind: PlaybackCommandKind };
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
    const issuedAtMs = command.atServerMs - command.leadMs;
    const next = sortedCommands[i + 1];
    const until = next ? next.atServerMs - next.leadMs : Infinity;
    const lastBefore = new Map<string, ViewerState>();
    for (const s of sortedStates) {
      if (s.atServerMs <= issuedAtMs) {
        lastBefore.set(s.viewerId, s.state);
      }
    }
    const watching = [...lastBefore].filter(([, state]) => !notWatching.has(state)).map(([id]) => id);
    let recoveredMs: number | null = 0;
    let slowestViewerId: string | null = null;
    for (const viewerId of watching) {
      const stayed =
        lastBefore.get(viewerId) === "inSync" &&
        !sortedStates.some((s) => s.viewerId === viewerId && s.atServerMs > issuedAtMs && s.atServerMs < until);
      if (stayed) {
        continue;
      }
      const back = sortedStates.find(
        (s) => s.viewerId === viewerId && s.state === "inSync" && s.atServerMs > issuedAtMs && s.atServerMs < until,
      );
      if (!back) {
        recoveredMs = null;
        slowestViewerId = viewerId;
        break;
      }
      if (back.atServerMs - issuedAtMs >= (recoveredMs ?? 0)) {
        recoveredMs = back.atServerMs - issuedAtMs;
        slowestViewerId = viewerId;
      }
    }
    return [
      { atServerMs: command.atServerMs, kind: command.kind, viewers: watching.length, recoveredMs, slowestViewerId },
    ];
  });
}

export type TimelineJoin = { viewerId: string; atServerMs: number; rejoined: boolean };

export type JoinRecovery = {
  viewerId: string;
  atServerMs: number;
  rejoined: boolean;
  // null: chưa về In sync trước khi rời Room (hoặc trước khi timeline hết).
  recoveredMs: number | null;
};

// Late join và reconnect (sync-policy.md mục 24): chỉ tính riêng người vừa vào, từ lúc vào Room tới lần đầu họ báo In
// sync. Chỉ tính lần vào sau lệnh đầu tiên: trước đó Room chưa phát, chưa có gì để nhập vào.
export function recoveryAfterJoins(
  joins: readonly TimelineJoin[],
  states: readonly TimelineState[],
  leaves: readonly { viewerId: string; atServerMs: number }[],
  sinceMs: number,
): JoinRecovery[] {
  const sortedStates = [...states].sort((a, b) => a.atServerMs - b.atServerMs);
  return [...joins]
    .filter((join) => join.atServerMs > sinceMs)
    .sort((a, b) => a.atServerMs - b.atServerMs)
    .map((join) => {
      const until = Math.min(
        ...leaves
          .filter((l) => l.viewerId === join.viewerId && l.atServerMs > join.atServerMs)
          .map((l) => l.atServerMs),
      );
      const back = sortedStates.find(
        (s) =>
          s.viewerId === join.viewerId &&
          s.state === "inSync" &&
          s.atServerMs > join.atServerMs &&
          s.atServerMs < until,
      );
      return { ...join, recoveredMs: back ? back.atServerMs - join.atServerMs : null };
    });
}
