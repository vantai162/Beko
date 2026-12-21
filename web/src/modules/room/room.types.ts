import type { AdminSessionTicket, ApiErrorResponse, CreateRoomResponse, InstanceOverview } from "~/lib/contracts";

export type CreateRoomFormInput = {
  adminPassword: string;
  rememberAdmin: boolean;
  roomName: string;
  hostDisplayName: string;
  maxHeight: number;
  maxFps: number;
  reservedUploadMbps: number;
  waitTimeoutMs: number;
};

export type RoomLobbyState = {
  overview: InstanceOverview | null;
  loadingOverview: boolean;
  overviewError: string | null;
  rememberedAdmin: AdminSessionTicket | null;
  initialHostDisplayName: string;
  creating: boolean;
  createError: ApiErrorResponse | null;
  lastCreatedRoom: CreateRoomResponse | null;
};
