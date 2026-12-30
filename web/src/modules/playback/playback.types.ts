import type {
  Anchor,
  ClaimHostRequest,
  ClaimHostResponse,
  HostGrace,
  InviteChange,
  OpenPlaybackRequest,
  PlaybackCommandKind,
  PlaybackControl,
  PlaybackControlChange,
  PlaybackGrant,
  PlayoutPriority,
  PlayoutPriorityChange,
  QualityCeilingChange,
  ReturnFromBreakResult,
  RoomBreakState,
  RoomInfo,
  RoomLiveState,
  RoomQualityCeiling,
  RoomSnapshot,
  RoomSourceSpec,
  RoomViewer,
  RoomWait,
  ServerStreamAnswer,
  ServerStreamLayerRequest,
  ServerStreamOffer,
  SetQualityCeilingRequest,
  SetSourceRequest,
  SourceChange,
  SyncPolicy,
  SyncPolicyChange,
  VariantChangeReason,
  VariantOption,
  ViewerCapabilityReportRequest,
  ViewerCapabilitySnapshot,
  WaitTimeoutChange,
} from "~/lib/contracts";
import type { ExternalPlaybackFailure } from "~/lib/external/externalUrl";
import type { YouTubeDriftAction } from "~/lib/external/youtubePlayout";
import type { MediaPlayer, PlayerFailure, RoomTarget } from "~/lib/playback/mediaPlayer";
import type { VariantStep } from "~/lib/playback/degradeSteps";
import type { PlaybackChoice, PlaybackRequest } from "~/lib/playback/playbackRequest";
import type { PlayoutTarget } from "~/lib/sync/commands";
import type { LagCause } from "~/lib/sync/degradeController";
import type { FormattedRoomNotice } from "~/lib/roomNotices";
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
  | { kind: "kicked"; kickedBy: string }
  | { kind: "error"; message: string };

export type InviteLookupState =
  | { kind: "checking" }
  | { kind: "valid"; room: RoomInfo }
  | { kind: "expired" }
  | { kind: "notFound" }
  | { kind: "error"; message: string };

export type DeviceBaselineProbeState =
  { kind: "probing" } | { kind: "ready"; summary: string; displayHdr: boolean | null };

// hidden: video chưa được hiện (vào lần đầu); vào lại thì video vẫn hiện vì đang chạy theo mốc cũ trên máy.
export type JoiningStatus = { phase: JoinPhase; hidden: boolean };

// Thứ quyết định Viewer xin phát gì; null khi chưa đủ dữ kiện (chưa vào Room, đang dò khả năng phát).
export type MediaFileRequest = {
  room: RoomSnapshot;
  sourceSeq: number;
  playback: PlaybackRequest;
  ceilingKey: string;
  // Chiều cao của bản gốc: mức thấp hơn nó mới là "hạ".
  sourceHeight: number;
  // Track âm thanh Viewer chọn theo ngôn ngữ ưu tiên (#61/#67); mặc định 0.
  audioTrackIndex: number;
};

// Vòng sync ra lệnh cho phần phát của chính Viewer này (Degrade then Skip, #11). level 0 là mức Viewer chọn.
export type DegradeHandle = {
  level: number;
  levels: number;
  allowed: boolean;
  slow: boolean;
  // cause null: đang lên lại, giữ lý do của lần hạ.
  moveTo: (level: number, cause: LagCause | null) => void;
  // Policy không còn buộc hạ: về mức Viewer chọn.
  release: () => void;
  // Hết mức để hạ nên vừa nhảy tới vị trí Room.
  onSkipped: (cause: LagCause) => void;
};

// Hình đang bị tạm hạ. fromLabel null: hạ từ bản gốc.
export type LagDegrade = { label: string; fromLabel: string | null; step: VariantStep; detail: string };

export type MediaFilePlayback = {
  // null: chưa có trả lời cho Source hiện tại.
  grant: PlaybackGrant | null;
  // Đổi mỗi lần nạp lại hoặc đổi file, để dựng lại thẻ video; null khi chưa được cấp quyền phát.
  player: { key: string; media: MediaPlayer } | null;
  // Lý do server đưa ra khi không phát được; reason null là lỗi của chính thẻ video.
  failure: { reason: string | null } | null;
  onError: (failure: PlayerFailure) => void;
  retry: () => void;
  // Hỏi lại các mức còn chỗ, không nạp lại video.
  refresh: () => void;
  // Hết Encode Slot hoặc hết upload, chờ Viewer chọn hoặc chờ có chỗ. Hình đang hiện (nếu có) chỉ là xem tạm.
  overloaded: { reason: string; options: readonly VariantOption[] } | null;
  // Server mã hoá hình chậm hơn thời gian thực.
  slow: boolean;
  onSlow: (slow: boolean) => void;
  degraded: LagDegrade | null;
  // Khác null: vừa bị nhảy vì hết mức để hạ, và vì sao lag.
  skipped: LagCause | null;
  // Về lại mức đã chọn ngay, không đợi ổn định.
  restoreChosen: () => void;
  dismissSkipped: () => void;
  allowDegrade: boolean;
  setAllowDegrade: (allow: boolean) => void;
  // Khác null: không có mức nào để hạ, và vì sao.
  noLowerLevel: string | null;
  choice: PlaybackChoice;
  choose: (choice: PlaybackChoice) => void;
};

export type PlaybackSync = {
  connection: PlaybackConnection;
  joining: JoiningStatus | null;
  clock: ClockStatus | null;
  lastCommand: LastCommand | null;
  // Vùng của chính Viewer này (Drift Correction, #9) và trạng thái của mọi người trong Room.
  zone: SyncZone;
  isAway: boolean;
  roomPlaying: boolean;
  mediaEnded: boolean;
  breakSteppedAway: boolean;
  missedBreakBannerMs: number | null;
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
  hostGrace: HostGrace;
  breakState: RoomBreakState;
  liveState: RoomLiveState;
  playbackControl: PlaybackControl;
  playbackControlChange: PlaybackControlChange | null;
  playoutPriorityChange: PlayoutPriorityChange | null;
  qualityCeiling: RoomQualityCeiling;
  qualityCeilingChange: QualityCeilingChange | null;
  latestNotice: FormattedRoomNotice | null;
  notices: readonly FormattedRoomNotice[];
  play: () => void;
  pause: () => void;
  seek: (positionMs: number) => void;
  jumpToLive: () => Promise<void>;
  reportMediaEnded: () => void;
  changeSyncPolicy: (policy: SyncPolicy) => Promise<void>;
  changePlaybackControl: (control: PlaybackControl) => Promise<void>;
  changePlayoutPriority: (priority: PlayoutPriority) => Promise<void>;
  changeQualityCeiling: (request: SetQualityCeilingRequest) => Promise<void>;
  changeSource: (request: SetSourceRequest) => Promise<void>;
  transferHost: (targetViewerId: string) => Promise<void>;
  claimHost: (request: ClaimHostRequest) => Promise<ClaimHostResponse>;
  kickViewer: (targetViewerId: string) => Promise<void>;
  requestBreak: (note?: string) => Promise<void>;
  acknowledgeBreak: () => Promise<void>;
  stepAwayFromBreak: () => Promise<void>;
  returnFromBreak: () => Promise<ReturnFromBreakResult>;
  cancelBreak: () => Promise<void>;
  dismissMissedBreak: () => void;
  rejoinRoom: () => void;
  reportServerDegrade: (detail?: string) => Promise<void>;
  reportViewerCapabilities: (report: ViewerCapabilityReportRequest) => Promise<void>;
  openPlayback: (request: OpenPlaybackRequest) => Promise<PlaybackGrant>;
  startServerStream: (request?: ServerStreamLayerRequest) => Promise<ServerStreamOffer>;
  sendSdpAnswer: (answer: ServerStreamAnswer) => Promise<void>;
  setServerStreamLayer: (request: ServerStreamLayerRequest) => Promise<string>;
  stopServerStream: () => Promise<void>;
  reportServerStreamFloor: (floorMs: number) => Promise<void>;
  getServerStreamTarget: () => Promise<number>;
  onServerStreamTarget: (listener: (targetMs: number) => void) => () => void;
  reportVariant: (
    variantId: string,
    reason: VariantChangeReason,
    degradedFrom?: string | null,
    detail?: string | null,
  ) => void;
  forceRun: () => Promise<void>;
  withdrawFromWait: () => Promise<void>;
  changeWaitTimeout: (timeoutMs: number) => Promise<void>;
  rotateInviteLink: () => Promise<string>;
  serverNowMs: () => number;
  // Trình duyệt chặn tự phát có tiếng: video đang chạy không tiếng tới khi người xem bấm vào trang.
  soundBlocked: boolean;
  enableSound: () => void;
  reportSoundBlocked: (blocked: boolean) => void;
  onVideoLoaded: () => void;
  // External URL (YouTube) sẵn sàng hoặc đổi trạng thái lỗi: đánh thức Joining nếu đang chờ.
  onExternalReady: () => void;
  setExternalFailed: (failed: boolean) => void;
  // Vị trí Room lúc này và lệnh mới nhất, cho player nạp trước.
  roomTarget: () => RoomTarget;
  // Viewer tụt quá xa nên không còn đoạn để tải: nhảy tới vị trí Room.
  skipToRoom: () => void;
};

// Giao diện giữa trình phát YouTube IFrame API và vòng sync trong usePlaybackSync.
export type ExternalPlayoutHandle = {
  ready: () => boolean;
  hasActiveMedia: () => boolean;
  target: PlayoutTarget;
  positionMs: () => number;
  isPaused: () => boolean;
  isEnded: () => boolean;
  isBuffering: () => boolean;
  isColdCued: () => boolean;
  rate: () => number;
  setRate: (rate: number) => void;
  availableRates: () => number[];
  enableSound: () => boolean;
  markSeekSettling: (atServerMs: number, wasColdCued: boolean) => void;
  sampleDrift: (input: {
    atServerMs: number;
    anchor: Anchor;
    policy: SyncPolicy;
    measuring: boolean;
  }) => YouTubeDriftAction;
  resetDriftWindow: () => void;
  seekLeadMs: () => number;
};

export type ExternalUrlPlayback = {
  failure: ExternalPlaybackFailure | null;
  setFailure: (failure: ExternalPlaybackFailure | null) => void;
  retryAttempt: number;
  retry: () => void;
  skipped: LagCause | null;
  dismissSkipped: () => void;
};

// durationMs null: luồng không có điểm cuối hoặc trình duyệt chưa biết.
export type VideoMetadata = { width: number; height: number; durationMs: number | null };
