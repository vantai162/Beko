// Contract web ↔ coordinator (docs/research/service-boundary.md); đổi cùng server/Beko.Server/Contracts/.

export const api = {
  health: "/api/health",
  instance: "/api/instance",
  adminSession: "/api/admin/session",
  rooms: "/api/rooms",
} as const;

export const ADMIN_TOKEN_HEADER = "X-Beko-Admin-Token";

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

export type QualityCeilingSpec = {
  maxHeight: number;
  maxFps: number;
  maxConcurrentEncodeSlots: number;
  totalUploadMbps: number;
  allowPreEncode: boolean;
};

export type InstanceUsageSpec = {
  activeRoomCount: number;
  maxConcurrentRooms: number;
  usedUploadMbps: number;
  remainingUploadMbps: number;
  usedEncodeSlots: number;
  remainingEncodeSlots: number;
};

export type AdminAuthPolicySpec = {
  maxFailedAttempts: number;
  failureWindowMs: number;
  lockoutDurationMs: number;
};

export type RoomQualityCeiling = {
  maxHeight: number;
  maxFps: number;
  reservedUploadMbps: number;
};

export type ActiveRoomSummary = {
  roomId: string;
  name: string;
  hostDisplayName: string;
  ceiling: RoomQualityCeiling;
  usedUploadMbps: number;
  usedEncodeSlots: number;
  createdAtMs: number;
};

export type InstanceOverview = {
  adminPasswordConfigured: boolean;
  ceiling: QualityCeilingSpec;
  usage: InstanceUsageSpec;
  authPolicy: AdminAuthPolicySpec;
  rooms: ActiveRoomSummary[];
};

export type AdminSessionStatus = {
  valid: boolean;
  expiresAtMs: number | null;
  error: string | null;
};

export type CreateRoomRequest = {
  adminPassword: string | null;
  roomName: string | null;
  hostDisplayName: string | null;
  hostToken: string | null;
  rememberAdmin: boolean;
  maxHeight: number | null;
  maxFps: number | null;
  reservedUploadMbps: number | null;
};

export type RoomInfo = {
  roomId: string;
  inviteCode: string;
  name: string;
  hostViewerId: string;
  hostDisplayName: string;
  ceiling: RoomQualityCeiling;
  usedUploadMbps: number;
  usedEncodeSlots: number;
  createdAtMs: number;
};

export type AdminSessionTicket = {
  token: string;
  expiresAtMs: number;
};

export type CreateRoomResponse = {
  room: RoomInfo;
  hostToken: string;
  adminSession: AdminSessionTicket | null;
};

export type ApiErrorResponse = {
  code: string;
  message: string;
  remainingAttempts: number | null;
  lockedUntilMs: number | null;
  retryAfterMs: number | null;
};
