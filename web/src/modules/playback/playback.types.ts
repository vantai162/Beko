import type { PlaybackCommandKind, RoomSnapshot } from "~/lib/contracts";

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

export type PlaybackSync = {
  connection: PlaybackConnection;
  clock: ClockStatus | null;
  lastCommand: LastCommand | null;
  play: () => void;
  pause: () => void;
  seek: (positionMs: number) => void;
  alignToRoom: () => void;
};
