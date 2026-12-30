// Contract web ↔ coordinator (docs/research/service-boundary.md); đổi cùng server/Beko.Server/Contracts/.

export const api = {
  health: "/api/health",
  instance: "/api/instance",
  adminSession: "/api/admin/session",
  rooms: "/api/rooms",
  roomByInvite: (inviteCode: string) => `/api/rooms/${encodeURIComponent(inviteCode)}`,
  roomSkew: (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}/skew`,
  roomTelemetry: (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}/telemetry`,
  instanceUpload: "/api/instance/upload",
  instanceUploadMeasure: "/api/instance/upload/measure",
  libraryAnalysis: "/api/library/analysis",
  libraryAnalysisOf: (path: string) => `/api/library/analysis?path=${encodeURIComponent(path)}`,
  libraryFiles: "/api/library/files",
  libraryMediaFiles: "/api/library/media-files",
  libraryMediaFile: (name: string) => `/api/library/media-files/${encodeURIComponent(name)}`,
  libraryPreEncode: "/api/library/pre-encode",
} as const;

export const ADMIN_TOKEN_HEADER = "X-Beko-Admin-Token";

export const roomHub = {
  path: "/hubs/room",
  clockPing: "ClockPing",
  joinRoom: "JoinRoom",
  reportClock: "ReportClock",
  play: "Play",
  pause: "Pause",
  seek: "Seek",
  reportFrameTimings: "ReportFrameTimings",
  reportViewerEvent: "ReportViewerEvent",
  playbackCommand: "PlaybackCommand",
  roomViewers: "RoomViewers",
  setSyncPolicy: "SetSyncPolicy",
  syncPolicyChanged: "SyncPolicyChanged",
  forceRun: "ForceRun",
  withdrawFromWait: "WithdrawFromWait",
  setWaitTimeout: "SetWaitTimeout",
  roomWaitChanged: "RoomWaitChanged",
  waitTimeoutChanged: "WaitTimeoutChanged",
  rotateInvite: "RotateInvite",
  inviteChanged: "InviteChanged",
  setSource: "SetSource",
  sourceChanged: "SourceChanged",
  openPlayback: "OpenPlayback",
  reportViewerCapabilities: "ReportViewerCapabilities",
  roomCapabilitiesChanged: "RoomCapabilitiesChanged",
  setPlaybackControl: "SetPlaybackControl",
  playbackControlChanged: "PlaybackControlChanged",
  setPlayoutPriority: "SetPlayoutPriority",
  playoutPriorityChanged: "PlayoutPriorityChanged",
  setQualityCeiling: "SetQualityCeiling",
  qualityCeilingChanged: "QualityCeilingChanged",
  transferHost: "TransferHost",
  hostChanged: "HostChanged",
  hostGraceChanged: "HostGraceChanged",
  claimHost: "ClaimHost",
  kickViewer: "KickViewer",
  kicked: "Kicked",
  requestBreak: "RequestBreak",
  acknowledgeBreak: "AcknowledgeBreak",
  stepAwayFromBreak: "StepAwayFromBreak",
  returnFromBreak: "ReturnFromBreak",
  cancelBreak: "CancelBreak",
  breakStateChanged: "BreakStateChanged",
  reportSkip: "ReportSkip",
  reportServerDegrade: "ReportServerDegrade",
  roomNotice: "RoomNotice",
  jumpToLive: "JumpToLive",
  liveStateChanged: "LiveStateChanged",
  reportMediaEnded: "ReportMediaEnded",
  mediaEndedChanged: "MediaEndedChanged",
  startServerStream: "StartServerStream",
  sendSdpAnswer: "SendSdpAnswer",
  setServerStreamLayer: "SetServerStreamLayer",
  stopServerStream: "StopServerStream",
  getServerStreamTarget: "GetServerStreamTarget",
  reportServerStreamFloor: "ReportServerStreamFloor",
  serverStreamTargetChanged: "ServerStreamTargetChanged",
} as const;

export type MediaHealth = { bootId: string; version: string };

export type CoordinatorHealth = {
  media: MediaHealth | null;
  mediaRttMs: number | null;
  mediaError: string | null;
};

// Số thực ms (giữ phần lẻ ms của server).
export type ClockPong = { clientSendMs: number; serverReceiveMs: number; serverSendMs: number };

// Mốc playhead (ADR 0001): vị trí lúc t = positionMs + (t − atServerMs) khi playing.
export type Anchor = { positionMs: number; atServerMs: number; playing: boolean };

export type PlaybackCommandKind = "play" | "pause" | "seek";

// issuedBy của lệnh coordinator tự phát khi dừng/chạy vì đợt chờ của Wait for All (#10).
export const WAIT_FOR_ALL_ISSUER = "waitForAll";

export type MediaEndedState = {
  ended: boolean;
  positionMs: number;
  anchor: Anchor;
  seq: number;
};

// seq tăng dần trong một Room: bỏ lệnh cũ tới sau lệnh mới. issuedBy: ViewerId người bấm, hoặc WAIT_FOR_ALL_ISSUER.
export type PlaybackCommand = {
  kind: PlaybackCommandKind;
  anchor: Anchor;
  issuedBy: string;
  seq: number;
  leadMs: number;
};

export type SourceKind = "mediaFile" | "externalUrl" | "virtualBrowser" | "hostScreen";

export type DeliveryMode = "clientPlayback" | "serverStream";

export type ServerStreamOffer = { sdp: string };
export type ServerStreamAnswer = { sdp: string };
export type ServerStreamLayerRequest = { height?: number; maxFps?: number; opusBitrateKbps?: number };
export type ServerStreamLayerResponse = { layerId: string };

export type PlayoutPriority = "synchronized" | "interactive";

export type SourceMediaFps = {
  trueFps: number;
  claimedFps: number;
  kind: string;
  tier: string;
  fieldOrder: string;
  framesAnalyzed: number;
  telecineFrames: number;
};

export type SourceMediaVideo = {
  codec: string;
  width: number;
  height: number;
  pixFmt: string;
  hdr: string;
  interlaced: boolean;
  bitrateBps: number;
  // Như ffprobe trả; thiếu ở kết quả Media Analysis lưu từ trước #47.
  profile?: string | null;
  level?: number;
};

export type SourceMediaAudio = {
  codec: string;
  channels: number;
  language: string;
};

export type SourceMediaSubtitle = {
  codec: string;
  language: string;
};

export type SourceMediaWarning = {
  kind: string;
  detail: string;
};

export type SourceMediaSummary = {
  path: string;
  formatName: string;
  durationMs: number;
  fps: SourceMediaFps;
  video: SourceMediaVideo | null;
  audio: SourceMediaAudio[];
  subtitles?: SourceMediaSubtitle[];
  warnings: SourceMediaWarning[];
  startTimeMs?: number | null;
};

export type RoomSourceSpec = {
  source: SourceKind;
  deliveryMode: DeliveryMode;
  playoutPriority: PlayoutPriority | null;
  target: string | null;
  media: SourceMediaSummary | null;
};

export type SetSourceRequest = {
  source: SourceKind;
  deliveryMode: DeliveryMode | null;
  playoutPriority: PlayoutPriority | null;
  target: string | null;
};

export type SourceChange = {
  source: RoomSourceSpec;
  changedBy: string;
  seq: number;
  anchor: Anchor;
  sourceSeq: number;
};

// Phát Media File từ server (#47): server/Beko.Server/Contracts/PlaybackContracts.cs.
export type PlaybackMethodKind = "directPlay" | "remux" | "transcodeAudio" | "transcodeVideo" | "audioOnly";

export type PlaybackAudioCodec = "copy" | "flac" | "aac";

export type OpenPlaybackRequest = {
  sourceSeq: number;
  method: PlaybackMethodKind;
  audioTrackIndex: number;
  audioCodec: PlaybackAudioCodec;
  // Mức Transcode hình Viewer chọn; null: mức cao nhất server cho phép.
  videoHeight: number | null;
  // maxFps của mức đó; null: fps cao nhất ở chiều cao ấy.
  videoMaxFps: number | null;
  // Degrade then Skip tự xin: hết chỗ thì nhận mức thấp hơn hoặc giữ thứ đang phát, không bị lấy mất hình.
  automatic: boolean;
};

// Phát bằng MSE (Remux, Transcode; docs/adr/0003). timestampOffsetMs đưa PTS của file về thời gian media. audioCodec là
// cách coordinator thật sự cấp, có thể khác yêu cầu; null: không có tiếng.
export type PlaybackSegments = {
  durationMs: number;
  timestampOffsetMs: number;
  hasVideo: boolean;
  audioCodec: PlaybackAudioCodec | null;
};

// Một mức Transcode hình để chọn, xếp từ cao xuống thấp. running: có người trong Room đang xem. maxFps 0: giữ mọi frame.
export type VariantOption = {
  height: number;
  maxFps: number;
  label: string;
  available: boolean;
  running: boolean;
  lockedReason: string | null;
};

// url là đường dẫn file khi segments null, là gốc của các đoạn khi có segments. videoHeight khác null: hình được mã hoá lại.
// Hết Encode Slot hoặc hết upload: url là bản đang chạy để xem tạm, null là không có bản nào.
export type PlaybackGrant =
  | {
      status: "ready" | "slot_exhausted" | "upload_exhausted";
      sourceSeq: number;
      url: string | null;
      method: PlaybackMethodKind;
      segments: PlaybackSegments | null;
      videoHeight: number | null;
      videoMaxFps: number | null;
      // Khác null: yêu cầu automatic không được đúng mức vì server hết chỗ.
      code: string | null;
      reason: string | null;
      options: VariantOption[];
    }
  | { status: "unavailable"; sourceSeq: number; code: string; reason: string };

export type SegmentTrack = "video" | "audio";

// Đường dẫn đoạn dưới PlaybackGrant.url và header kèm mỗi đoạn; đổi cùng server/Beko.Server/Controllers/PlaybackController.cs
// và media/internal/api/playback_contract.go.
export const segmentApi = {
  at: (root: string, track: SegmentTrack, atMs: number, seq: number) =>
    `${root}/${track}/segment?atMs=${atMs}&seq=${seq}`,
  init: (root: string, track: SegmentTrack, runId: string) => `${root}/${track}/${runId}/init`,
  next: (root: string, track: SegmentTrack, runId: string, index: number) => `${root}/${track}/${runId}/${index}`,
  headers: {
    runId: "Beko-Run-Id",
    index: "Beko-Segment",
    startMs: "Beko-Start-Ms",
    endMs: "Beko-End-Ms",
    keyframe: "Beko-Keyframe",
    // Có khi Transcode hình chạy chậm hơn thời gian thực.
    slow: "Beko-Encode-Slow",
  },
} as const;

export type ViewerCapabilityReportRequest = {
  sourceSeq: number;
  originalSupported: boolean;
  methodKind: string;
  methodLabel: string;
  reason: string;
  displayHdr: boolean | null;
};

export type ViewerCapabilitySnapshot = {
  viewerId: string;
  displayName: string;
  isHost: boolean;
  sourceSeq: number;
  originalSupported: boolean;
  methodKind: string;
  methodLabel: string;
  reason: string;
  displayHdr: boolean | null;
};

export type SetQualityCeilingRequest = {
  maxHeight: number | null;
  maxFps: number | null;
  reservedUploadMbps: number | null;
};

export type PlaybackControlChange = {
  playbackControl: PlaybackControl;
  changedBy: string;
};

export type PlayoutPriorityChange = {
  playoutPriority: PlayoutPriority;
  changedBy: string;
};

export type QualityCeilingChange = {
  ceiling: RoomQualityCeiling;
  changedBy: string;
};

export type RoomLiveState = {
  isLive: boolean;
  accumulatedDelayMs: number;
  paused: boolean;
  pausedAtServerMs: number | null;
};

// JoinRoom(inviteCode, displayName, viewerToken). viewerToken: danh tính của trình duyệt, gửi lại khi vào lại để giữ tên và
// vai trò (sync-policy.md mục 16); rejoined: Viewer này đã ở trong Room trước đó, không phải người mới.
export type RoomSnapshot = {
  roomId: string;
  name: string;
  anchor: Anchor;
  seq: number;
  viewerId: string;
  displayName: string;
  isHost: boolean;
  rejoined: boolean;
  viewerToken: string;
  syncPolicy: SyncPolicy;
  waitTimeoutMs: number;
  playbackControl: PlaybackControl;
  wait: RoomWait;
  sourceSpec: RoomSourceSpec;
  sourceSeq: number;
  viewerCapabilities: ViewerCapabilitySnapshot[];
  ceiling: RoomQualityCeiling;
  hostGrace?: HostGrace | null;
  breakState?: RoomBreakState | null;
  mediaEnded?: boolean;
  liveState?: RoomLiveState | null;
};

// Playback Control (CONTEXT.md); chọn được ở #37, tới lúc đó luôn everyone.
export type PlaybackControl = "everyone" | "hostOnly";

export type WaitedViewer = { viewerId: string; displayName: string; online: boolean };

export type WaitEndReason = "ready" | "timeout" | "forced" | "withdrawn" | "cancelled";

// RoomWaitChanged: đợt chờ của Wait for All (#10, sync-policy.md mục 19). Hết đợt thì active = false kèm endReason;
// fallenBack: Viewer vừa rơi về Degrade then Skip, phòng thôi chờ họ.
export type RoomWait = {
  active: boolean;
  deadlineAtServerMs: number | null;
  waiting: WaitedViewer[];
  endReason: WaitEndReason | null;
  endedBy: string | null;
  fallenBack: string[];
};

export type WaitTimeoutChange = { timeoutMs: number; changedBy: string };

export type HostChange = {
  newHostViewerId: string;
  newHostDisplayName: string;
  changedBy: string;
  reason: string;
};

export type HostGraceEndReason = "returned" | "expired" | "transferred" | "claimed";

export type HostGrace = {
  active: boolean;
  deadlineAtServerMs: number | null;
  hostViewerId: string | null;
  hostDisplayName: string | null;
  endReason?: HostGraceEndReason | null;
};

export type KickNotice = {
  roomId: string;
  kickedByDisplayName: string;
};

export type ClaimHostRequest = {
  adminPassword: string | null;
  adminToken?: string | null;
  rememberAdmin?: boolean;
};

export type ClaimHostResponse = {
  succeeded: boolean;
  code: string;
  message: string;
  remainingAttempts?: number | null;
  lockedUntilMs?: number | null;
  retryAfterMs?: number | null;
  adminSession?: AdminSessionTicket | null;
  hostChange?: HostChange | null;
};

export type BreakPhase = "none" | "requested" | "pausedWaiting" | "resuming";

export type BreakEndReason = "returned" | "resumed" | "resumedEarly" | "cancelled" | "steppedAway";

export type BreakAcknowledgeViewer = {
  viewerId: string;
  displayName: string;
};

export type RoomBreakState = {
  active: boolean;
  phase: BreakPhase;
  requesterViewerId: string | null;
  requesterDisplayName: string | null;
  note: string | null;
  willingViewers: BreakAcknowledgeViewer[];
  requestedAtServerMs: number | null;
  pausedAtServerMs: number | null;
  resumeAtServerMs: number | null;
  endReason?: BreakEndReason | null;
  endedBy?: string | null;
};

export type ReturnFromBreakResult = {
  succeeded: boolean;
  mode: "countdown" | "awayReturn" | "endedEarly" | "none";
  resumeAtServerMs?: number | null;
  missedMs?: number | null;
  message?: string | null;
};

export type RoomNoticeKind =
  | "viewerJoined"
  | "viewerLeft"
  | "viewerKicked"
  | "viewerSkipped"
  | "serverDegraded"
  | "breakRequested"
  | "breakCancelled"
  | "breakResumedEarly"
  | "breakSteppedAway"
  | "breakReturned"
  | "returnedToLive"
  | "mediaEnded";

export type RoomNotice = {
  kind: RoomNoticeKind;
  actorName: string;
  targetName: string | null;
  detail: string | null;
  atServerMs: number;
  isMajor: boolean;
};

// Sync Policy của Room (CONTEXT.md). Free không chống spoil: chỉ để đo đối chứng (sync-policy.md mục 3).
export type SyncPolicy = "waitForAll" | "degradeThenSkip" | "free";

// SyncPolicyChanged: gửi cho cả Room khi Host đổi Sync Policy; changedBy là tên hiển thị.
export type SyncPolicyChange = { policy: SyncPolicy; changedBy: string };

// InviteChanged: gửi cho cả Room khi Host đổi link mời (link cũ hết hiệu lực, người đang ở trong không bị đá).
export type InviteChange = { changedBy: string };

// Một mẫu thời điểm frame lên màn hình (rVFC), giờ server; gửi theo lô (docs/research/skew-measurement.md, phương án B).
export type FrameTiming = { mediaTimeMs: number; presentedAtMs: number };

export type ViewerState = "inSync" | "correcting" | "lagging" | "joining" | "away";

export type ViewerQuality = {
  label: string;
  reason: VariantChangeReason | null;
  degraded: boolean;
  degradedFrom: string | null;
  detail: string | null;
};

// RoomViewers: danh sách Viewer cho cả phòng thấy (sync-policy.md mục 18); online = false khi mất kết nối.
export type RoomViewer = {
  viewerId: string;
  displayName: string;
  isHost: boolean;
  state: ViewerState;
  online: boolean;
  quality?: ViewerQuality | null;
  // Room là Wait for All nhưng thôi chờ người này: họ theo Degrade then Skip (sync-policy.md mục 7).
  fallenBack?: boolean;
};
export type VariantChangeReason = "viewer" | "auto" | "degrade";

export type ViewerEventReport =
  | { kind: "stateChanged"; atServerMs: number; state: ViewerState; variantId: null; reason: null }
  | {
      kind: "variantChanged";
      atServerMs: number;
      state: null;
      variantId: string;
      reason: VariantChangeReason;
      degradedFrom?: string | null;
      detail?: string | null;
    };

// Phân bố |trung bình cửa sổ| của cặp Viewer xấu nhất.
export type RoomSkewSummary = {
  roomId: string;
  windowMs: number;
  windows: number;
  worstPairP50Ms: number | null;
  worstPairP99Ms: number | null;
  worstPairMaxMs: number | null;
  lastWorstPair: string | null;
  lastWorstPairMs: number | null;
};

export type ClockReport = { offsetMs: number; rttMs: number; maxRttMs: number; sampleCount: number };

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

export type UploadBudgetSpec = {
  effectiveMbps: number;
  source: "declared" | "measured";
  declaredMbps: number;
  measuredMbps: number | null;
  measuredAtMs: number | null;
  overrideMbps: number | null;
};

export type SetUploadOverrideRequest = { mbps: number | null };
export type RecordUploadMeasurementRequest = { mbps: number; measuredAtMs: number | null };

// Viewer xin một luồng mã hoá nhưng server đã hết slot (#56): không chờ, dùng chung Variant đang chạy hoặc
// Degrade then Skip, luôn kèm lý do.
export type EncodeSharingSpec = {
  action: "none" | "shareRunningVariant" | "degradeThenSkip" | "skip";
  reason: "serverLoad" | "";
  message: string;
};

export type BudgetDegradeSpec = {
  degrade: boolean;
  action: "degradeThenSkip" | "useLighterVariant" | "none";
  reason: "serverLoad" | "";
  message: string;
};

export type InstanceOverview = {
  adminPasswordConfigured: boolean;
  ceiling: QualityCeilingSpec;
  usage: InstanceUsageSpec;
  uploadBudget: UploadBudgetSpec;
  budgetDegrade: BudgetDegradeSpec;
  authPolicy: AdminAuthPolicySpec;
  rooms: ActiveRoomSummary[];
  encodeBackend: string;
  hasGpu: boolean;
  roomExpiryMs?: number;
  // BEKO_PUBLIC_URL của instance; null hoặc thiếu thì link mời dùng địa chỉ đang mở.
  publicUrl?: string | null;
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
  waitTimeoutMs: number | null;
  playbackControl?: PlaybackControl | null;
  source?: SourceKind | null;
  deliveryMode?: DeliveryMode | null;
  playoutPriority?: PlayoutPriority | null;
  sourceTarget?: string | null;
  syncPolicy?: SyncPolicy | null;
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
  waitTimeoutMs: number;
  playbackControl?: PlaybackControl;
  sourceSpec?: RoomSourceSpec | null;
  syncPolicy?: SyncPolicy;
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
