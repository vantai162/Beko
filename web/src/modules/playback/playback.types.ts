import type {
  InviteChange,
  PlaybackCommandKind,
  PlaybackControl,
  RoomInfo,
  RoomSnapshot,
  RoomSourceSpec,
  RoomViewer,
  RoomWait,
  SetSourceRequest,
  SourceChange,
  SyncPolicy,
  SyncPolicyChange,
  ViewerCapabilityReportRequest,
  ViewerCapabilitySnapshot,
  WaitTimeoutChange,
} from "~/lib/contracts";
import type { JoinPhase } from "~/lib/sync/joining";
import type { SyncZone } from "~/lib/sync/zones";

export type ClockStatus = { offsetMs: number; rttMs: number; errorBoundMs: number; sampleCount: number };

export type LastCommand = {
  kind: PlaybackCommandKind;
  issuedBy: string;
  leadMs: number;
  marginMs: number;
  lateMs: number;
};

export type PlaybackConnection =
  | { kind: "idle" }
  | { kind: "connecting" }
  | { kind: "joined"; room: RoomSnapshot }
  | { kind: "error"; message: string };

export type InviteLookupState =
  { kind: "checking" } | { kind: "valid"; room: RoomInfo } | { kind: "notFound" } | { kind: "error"; message: string };

export type DeviceBaselineProbeState =
  { kind: "probing" } | { kind: "ready"; summary: string; displayHdr: boolean | null };

// hidden: video chưa được hiện (vào lần đầu); vào lại thì video vẫn hiện vì đang chạy theo mốc cũ trên máy.
export type JoiningStatus = { phase: JoinPhase; hidden: boolean };

export type PlaybackSync = {
  connection: PlaybackConnection;
  joining: JoiningStatus | null;
  clock: ClockStatus | null;
  lastCommand: LastCommand | null;
  // Vùng của chính Viewer này (Drift Correction, #9) và trạng thái của mọi người trong Room.
  zone: SyncZone;
  viewers: RoomViewer[];
  syncPolicy: SyncPolicy;
  // Lần Host đổi Sync Policy gần nhất (để báo cả phòng); null khi chưa ai đổi từ lúc vào.
  syncPolicyChange: SyncPolicyChange | null;
  // Lần Host đổi link mời gần nhất (để báo cả phòng); null khi chưa đổi.
  inviteChange: InviteChange | null;
  sourceSpec: RoomSourceSpec;
  sourceSeq: number;
  sourceChange: SourceChange | null;
  viewerCapabilities: ViewerCapabilitySnapshot[];
  // Đợt chờ của Wait for All (#10) và thời gian chờ tối đa Host đặt.
  wait: RoomWait;
  waitTimeoutMs: number;
  waitTimeoutChange: WaitTimeoutChange | null;
  playbackControl: PlaybackControl;
  play: () => void;
  pause: () => void;
  seek: (positionMs: number) => void;
  changeSyncPolicy: (policy: SyncPolicy) => Promise<void>;
  changeSource: (request: SetSourceRequest) => Promise<void>;
  reportViewerCapabilities: (report: ViewerCapabilityReportRequest) => Promise<void>;
  forceRun: () => Promise<void>;
  withdrawFromWait: () => Promise<void>;
  changeWaitTimeout: (timeoutMs: number) => Promise<void>;
  rotateInviteLink: () => Promise<string>;
  serverNowMs: () => number;
  onVideoLoaded: () => void;
};
