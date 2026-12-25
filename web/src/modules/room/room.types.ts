import type {
  AdminSessionTicket,
  ApiErrorResponse,
  CreateRoomResponse,
  DeliveryMode,
  InstanceOverview,
  PlaybackControl,
  PlayoutPriority,
  SourceKind,
  SyncPolicy,
} from "~/lib/contracts";
import type { MediaAnalysis } from "~/modules/library/library.types";

export type CreateRoomFormInput = {
  adminPassword: string;
  rememberAdmin: boolean;
  roomName: string;
  hostDisplayName: string;
  maxHeight: number;
  maxFps: number;
  reservedUploadMbps: number;
  waitTimeoutMs: number;
  playbackControl: PlaybackControl;
  syncPolicy: SyncPolicy;
  source: SourceKind;
  deliveryMode: DeliveryMode;
  playoutPriority: PlayoutPriority | null;
  sourceTarget: string;
};

export type RoomLobbyState = {
  overview: InstanceOverview | null;
  loadingOverview: boolean;
  overviewError: string | null;
  libraryFiles: readonly MediaAnalysis[];
  rememberedAdmin: AdminSessionTicket | null;
  initialHostDisplayName: string;
  creating: boolean;
  createError: ApiErrorResponse | null;
  lastCreatedRoom: CreateRoomResponse | null;
};
