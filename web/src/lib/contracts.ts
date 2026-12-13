// Contract web ↔ coordinator (docs/research/service-boundary.md); đổi cùng server/Beko.Server/Contracts/.

export const api = {
  health: "/api/health",
} as const;

export const roomHub = {
  path: "/hubs/room",
  clockPing: "ClockPing",
} as const;

export type MediaHealth = { bootId: string; version: string };

export type CoordinatorHealth = {
  media: MediaHealth | null;
  mediaRttMs: number | null;
  mediaError: string | null;
};

export type ClockPong = { clientSendMs: number; serverReceiveMs: number; serverSendMs: number };
