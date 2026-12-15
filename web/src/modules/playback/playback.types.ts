import type { PlaybackCommandKind, RoomSnapshot } from "~/lib/contracts";
import type { JoinPhase } from "~/lib/sync/joining";

export type ClockStatus = { offsetMs: number; rttMs: number; errorBoundMs: number; sampleCount: number };

export type LastCommand = {
  kind: PlaybackCommandKind;
  issuedBy: string;
  leadMs: number;
  marginMs: number;
  lateMs: number;
};

export type PlaybackConnection =
  { kind: "connecting" } | { kind: "joined"; room: RoomSnapshot } | { kind: "error"; message: string };

// hidden: video chưa được hiện (vào lần đầu); vào lại thì video vẫn hiện vì đang chạy theo mốc cũ trên máy.
export type JoiningStatus = { phase: JoinPhase; hidden: boolean };

export type PlaybackSync = {
  connection: PlaybackConnection;
  joining: JoiningStatus | null;
  clock: ClockStatus | null;
  lastCommand: LastCommand | null;
  play: () => void;
  pause: () => void;
  seek: (positionMs: number) => void;
  onVideoLoaded: () => void;
};
