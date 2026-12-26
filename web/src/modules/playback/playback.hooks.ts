import { HubConnectionBuilder, type HubConnection } from "@microsoft/signalr";
import { App } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import {
  ADMIN_TOKEN_HEADER,
  api,
  roomHub,
  type Anchor,
  type ClaimHostRequest,
  type ClaimHostResponse,
  type ClockPong,
  type HostChange,
  type HostGrace,
  type InstanceOverview,
  type InviteChange,
  type KickNotice,
  type OpenPlaybackRequest,
  type PlaybackCommand,
  type PlaybackControl,
  type PlaybackControlChange,
  type PlaybackGrant,
  type PlayoutPriority,
  type PlayoutPriorityChange,
  type QualityCeilingChange,
  type ReturnFromBreakResult,
  type RoomBreakState,
  type RoomInfo,
  type RoomLiveState,
  type RoomNotice,
  type RoomQualityCeiling,
  type RoomSkewSummary,
  type RoomSnapshot,
  type RoomSourceSpec,
  type RoomViewer,
  type RoomWait,
  type SetQualityCeilingRequest,
  type SetSourceRequest,
  type SourceChange,
  type SyncPolicy,
  type SyncPolicyChange,
  type VariantChangeReason,
  type ViewerCapabilityReportRequest,
  type ViewerCapabilitySnapshot,
  type ViewerState,
  type WaitTimeoutChange,
  WAIT_FOR_ALL_ISSUER,
} from "~/lib/contracts";
import {
  IDLE_HOST_GRACE,
  MAX_ROOM_NOTICE_HISTORY,
  formatHostChangeNotice,
  formatInviteChangeNotice,
  formatPlaybackCommandNotice,
  formatPlaybackControlNotice,
  formatPlayoutPriorityNotice,
  formatQualityCeilingNotice,
  formatRoomNoticeEvent,
  formatSourceChangeNotice,
  formatSyncPolicyNotice,
  formatWaitEndedByActorNotice,
  formatWaitFallbackNotice,
  formatWaitTimeoutNotice,
  hostGraceSecondsLeft,
  type FormattedRoomNotice,
} from "~/lib/roomNotices";
import {
  loadRememberedAdminSession,
  loadSavedViewerIdentity,
  saveRememberedAdminSession,
  saveViewerIdentity,
} from "~/lib/adminAuth";
import { playOrMute, restoreSound } from "~/lib/playback/autoplay";
import { trackProbe, type TrackProbe } from "~/lib/playback/capability";
import { createDirectPlayer, type MediaPlayer, type RoomTarget } from "~/lib/playback/mediaPlayer";
import { createMsePlayer } from "~/lib/playback/msePlayer";
import { browserCapabilitySource, detectDisplayHdr, probeTrack, trackMime } from "~/lib/playback/probe";
import { performanceToEpochMs, startFrameSampler, type RawFrame } from "~/lib/skew/frameSampler";
import {
  createFrameTimingBatcher,
  FRAME_TIMING_BATCH_MS,
  viewerStateEvent,
  viewerVariantEvent,
} from "~/lib/skew/telemetry";
import { positionAtMs } from "~/lib/sync/anchor";
import { planCommand, runCommand, type CommandClock, type PlayoutTarget } from "~/lib/sync/commands";
import { createDriftController, driftCorrectionFor, isViewerAway } from "~/lib/sync/driftController";
import { startDriftTicker } from "~/lib/away/driftTicker";
import { clockReport, clockSample, nextPingDelayMs, type ClockSample } from "~/lib/clock";
import {
  DELIVERY_MODE_LABELS,
  PLAYOUT_PRIORITY_LABELS,
  SOURCE_JOIN_LOAD_STEP_MS,
  SOURCE_JOIN_MERGE_STEP_MS,
  SOURCE_LABELS,
  isLiveSourceKind,
} from "~/lib/source/sourceRules";
import { PLAYBACK_CONTROL_LABELS, formatQualityCeilingSummary } from "~/lib/roomSettings";
import type { MediaAnalysis } from "~/modules/library/library.types";
import type { Correction } from "~/lib/sync/driftCorrection";
import { isClockReadyToJoin, JOIN_SEEK_LEAD_MS, runJoin, type JoinPhase } from "~/lib/sync/joining";
import { nextReconnectDelayMs } from "~/lib/sync/reconnect";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  IDLE_LIVE_STATE,
  IDLE_WAIT,
  liveDelaySeconds,
  waitSecondsLeft,
} from "~/lib/sync/waitForAll";
import { IDLE_BREAK_STATE, breakCountdownSecondsLeft } from "~/lib/sync/breakRequest";
import { CLIENT_PLAYBACK_ZONES, ZONE_TICK_MS, type SyncZone } from "~/lib/sync/zones";
import type {
  ClockStatus,
  InviteLookupState,
  JoiningStatus,
  LastCommand,
  MediaFilePlayback,
  MediaFileRequest,
  PlaybackConnection,
  PlaybackSync,
  DeviceBaselineProbeState,
} from "~/modules/playback/playback.types";

// Đơn điệu, không nhảy khi hệ điều hành chỉnh giờ (W3C High Resolution Time).
const localNowMs = () => performance.timeOrigin + performance.now();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function videoTarget(video: HTMLVideoElement, onSoundBlocked: (blocked: boolean) => void): PlayoutTarget {
  return {
    play: async () => onSoundBlocked((await playOrMute(video)) || video.muted),
    pause: () => video.pause(),
    seekTo: (positionMs) =>
      new Promise<void>((resolve) => {
        video.addEventListener("seeked", () => resolve(), { once: true });
        // Source bị gỡ giữa cú seek thì "seeked" không bao giờ tới.
        video.addEventListener("emptied", () => resolve(), { once: true });
        video.currentTime = positionMs / 1000;
      }),
    positionMs: () => video.currentTime * 1000,
    advancing: () => !video.paused,
  };
}

const isAway = () => isViewerAway(document.visibilityState, document.pictureInPictureElement !== null);
const VIDEO_HAS_FRAME = 2; // HTMLMediaElement.HAVE_CURRENT_DATA
const VIDEO_HAS_FUTURE_DATA = 3; // HTMLMediaElement.HAVE_FUTURE_DATA
const JOIN_POLL_MS = 50;
// Tới khi vào Room và biết policy thật: mặc định của Media File (sync-policy.md mục 5).
const DEFAULT_SYNC_POLICY: SyncPolicy = "waitForAll";
const DEFAULT_SOURCE_SPEC: RoomSourceSpec = {
  source: "mediaFile",
  deliveryMode: "clientPlayback",
  playoutPriority: null,
  target: null,
  media: null,
};
const DEFAULT_ROOM_CEILING: RoomQualityCeiling = {
  maxHeight: 1080,
  maxFps: 60,
  reservedUploadMbps: 0,
};

export function useRoomInviteLookup(inviteCode: string): InviteLookupState {
  const [lookup, setLookup] = useState<InviteLookupState>({ kind: "checking" });

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!inviteCode.trim()) {
        if (!cancelled) {
          setLookup({ kind: "notFound" });
        }
        return;
      }
      try {
        const res = await fetch(api.roomByInvite(inviteCode));
        if (res.status === 404) {
          if (!cancelled) {
            setLookup({ kind: "notFound" });
          }
          return;
        }
        if (!res.ok) {
          throw new Error(`Coordinator trả HTTP ${res.status}`);
        }
        const room = (await res.json()) as RoomInfo;
        if (!cancelled) {
          setLookup({ kind: "valid", room });
        }
      } catch (error) {
        if (!cancelled) {
          setLookup({ kind: "error", message: error instanceof Error ? error.message : String(error) });
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [inviteCode]);

  return lookup;
}

const H264_BASELINE_PROBE = trackProbe({ kind: "video", codec: "avc1.640028", container: "mp4" });

const BASELINE_PROBES: ReadonlyArray<{ label: string; probe: TrackProbe }> = [
  { label: "H.264", probe: H264_BASELINE_PROBE },
  {
    label: "HEVC HDR",
    probe: trackProbe({ kind: "video", codec: "hvc1.2.4.L150.B0", container: "mp4", hdr: "hdr10" }),
  },
  { label: "AV1", probe: trackProbe({ kind: "video", codec: "av01.0.08M.08", container: "mp4" }) },
  { label: "AAC 5.1", probe: trackProbe({ kind: "audio", codec: "mp4a.40.2", container: "mp4", channels: 6 }) },
  { label: "FLAC 7.1", probe: trackProbe({ kind: "audio", codec: "flac", container: "mp4", channels: 8 }) },
  { label: "AC-3", probe: trackProbe({ kind: "audio", codec: "ac-3", container: "mp4", channels: 6 }) },
];

async function probeDeviceBaseline(): Promise<{ summary: string; displayHdr: boolean | null }> {
  const source = browserCapabilitySource();
  const results = await Promise.all(
    BASELINE_PROBES.map(async ({ label, probe }) => ({
      label,
      result: await probeTrack(probe, source, { decodingType: "media-source" }),
    })),
  );
  const supported = results.filter(({ result }) => result.verdict.kind === "supported").map(({ label }) => label);
  const mseSupported = source.isTypeSupported ? source.isTypeSupported(trackMime(H264_BASELINE_PROBE)) : null;
  const displayHdr = detectDisplayHdr(source);
  const mseLabel = mseSupported === true ? "có" : mseSupported === false ? "không" : "không rõ";
  const hdrLabel = displayHdr === true ? "HDR" : displayHdr === false ? "SDR" : "không rõ";
  const codecsLabel = supported.length > 0 ? supported.join(", ") : "chưa xác nhận codec (fallback cơ bản)";
  return {
    summary: `Giải mã MSE: ${codecsLabel} · MSE: ${mseLabel} · Màn hình: ${hdrLabel}`,
    displayHdr,
  };
}

// Dò khả năng phát cơ bản của thiết bị Viewer trước khi phát (#61, user-journey.md mục 10).
export function useDeviceBaselineProbe(): DeviceBaselineProbeState {
  const [baseline, setBaseline] = useState<DeviceBaselineProbeState>({ kind: "probing" });

  useEffect(() => {
    let cancelled = false;
    void probeDeviceBaseline().then(({ summary, displayHdr }) => {
      if (!cancelled) {
        setBaseline({ kind: "ready", summary, displayHdr });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return baseline;
}

// Xin phát Media File của Source hiện tại (#47). Vào lại Room hay đổi Quality Ceiling thì xin lại; coordinator trả cùng
// URL cho cùng file nên video đang chạy không phải nạp lại.
export function useMediaFilePlayback(
  openPlayback: PlaybackSync["openPlayback"],
  request: MediaFileRequest | null,
): MediaFilePlayback {
  const [grant, setGrant] = useState<PlaybackGrant | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{ key: string; reason: string | null } | null>(null);
  const room = request?.room ?? null;
  const sourceSeq = request?.sourceSeq ?? null;
  const method = request?.playback.method ?? null;
  const audioCodec = request?.playback.audioCodec ?? "copy";
  const videoMime = request?.playback.videoMime ?? "";
  const audioMime = request?.playback.audioMime ?? "";
  const ceilingKey = request?.ceilingKey ?? null;

  useEffect(() => {
    if (room === null || sourceSeq === null || method === null || ceilingKey === null) {
      return undefined;
    }
    let cancelled = false;
    openPlayback({ sourceSeq, method, audioTrackIndex: 0, audioCodec })
      .catch((error: unknown): PlaybackGrant => ({
        status: "unavailable",
        sourceSeq,
        code: "open_failed",
        reason: error instanceof Error ? error.message : String(error),
      }))
      .then((next) => {
        if (!cancelled) {
          setGrant(next);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, audioCodec, ceilingKey, method, openPlayback, room, sourceSeq]);

  // Trả lời cho Source cũ không được dùng cho Source mới.
  const current = grant?.sourceSeq === sourceSeq ? grant : null;
  const ready = current?.status === "ready" ? current : null;
  const playKey = ready ? `${ready.url}#${attempt}` : null;
  const url = ready?.url ?? null;
  // Tách thành giá trị: grant cấp lại cho cùng file là object mới, nhưng không được dựng lại player đang chạy.
  const { durationMs = 0, timestampOffsetMs = 0, hasAudio = false } = ready?.segments ?? {};
  const segmented = ready?.segments != null;
  const player = useMemo(() => {
    if (url === null || playKey === null) {
      return null;
    }
    const media = segmented
      ? createMsePlayer({ root: url, segments: { durationMs, timestampOffsetMs, hasAudio }, videoMime, audioMime })
      : createDirectPlayer(url);
    return { key: playKey, media };
  }, [audioMime, durationMs, hasAudio, playKey, segmented, timestampOffsetMs, url, videoMime]);
  const onError = useCallback(
    (reason: string | null) => {
      if (playKey !== null) {
        setFailure({ key: playKey, reason });
      }
    },
    [playKey],
  );
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { grant: current, player, failure: failure?.key === playKey ? failure : null, onError, retry };
}

// Lệnh play/pause/seek hẹn giờ theo đồng hồ server (#8), Skew telemetry (#20), Joining (#13) và Drift Correction với ba
// vùng In sync / Correcting / Lagging (#9): mỗi frame đo lệch so với Room rồi nhích rate hoặc seek; vùng tính trên ticker
// của Worker (tab ẩn vẫn chạy), báo lên coordinator khi đổi, cả phòng thấy qua RoomViewers.
export function usePlaybackSync(
  inviteCode: string,
  displayName: string | null,
  enabled: boolean,
  videoRef: RefObject<HTMLVideoElement | null>,
  playerRef: RefObject<MediaPlayer | null>,
): PlaybackSync {
  const [connection, setConnection] = useState<PlaybackConnection>({ kind: "connecting" });
  const [joining, setJoining] = useState<JoiningStatus | null>({ phase: "connecting", hidden: true });
  const [clock, setClock] = useState<ClockStatus | null>(null);
  const [lastCommand, setLastCommand] = useState<LastCommand | null>(null);
  const [zone, setZone] = useState<SyncZone>("inSync");
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [awayState, setAwayState] = useState<boolean>(() => (typeof document !== "undefined" ? isAway() : false));
  const [roomPlaying, setRoomPlaying] = useState(false);
  const [breakSteppedAway, setBreakSteppedAway] = useState(false);
  const [missedBreakBannerMs, setMissedBreakBannerMs] = useState<number | null>(null);
  const [viewers, setViewers] = useState<RoomViewer[]>([]);
  const [syncPolicy, setSyncPolicy] = useState<SyncPolicy>(DEFAULT_SYNC_POLICY);
  const [syncPolicyChange, setSyncPolicyChange] = useState<SyncPolicyChange | null>(null);
  const [inviteChange, setInviteChange] = useState<InviteChange | null>(null);
  const [sourceSpec, setSourceSpec] = useState<RoomSourceSpec>(DEFAULT_SOURCE_SPEC);
  const [sourceSeq, setSourceSeq] = useState(1);
  const [sourceChange, setSourceChange] = useState<SourceChange | null>(null);
  const [viewerCapabilities, setViewerCapabilities] = useState<ViewerCapabilitySnapshot[]>([]);
  const [wait, setWait] = useState<RoomWait>(IDLE_WAIT);
  const [waitTimeoutMs, setWaitTimeoutMs] = useState(DEFAULT_WAIT_TIMEOUT_MS);
  const [waitTimeoutChange, setWaitTimeoutChange] = useState<WaitTimeoutChange | null>(null);
  const [hostGrace, setHostGrace] = useState<HostGrace>(IDLE_HOST_GRACE);
  const [breakState, setBreakState] = useState<RoomBreakState>(IDLE_BREAK_STATE);
  const [liveState, setLiveState] = useState<RoomLiveState>(IDLE_LIVE_STATE);
  const [playbackControl, setPlaybackControl] = useState<PlaybackControl>("everyone");
  const [playbackControlChange, setPlaybackControlChange] = useState<PlaybackControlChange | null>(null);
  const [playoutPriorityChange, setPlayoutPriorityChange] = useState<PlayoutPriorityChange | null>(null);
  const [qualityCeiling, setQualityCeiling] = useState<RoomQualityCeiling>(DEFAULT_ROOM_CEILING);
  const [qualityCeilingChange, setQualityCeilingChange] = useState<QualityCeilingChange | null>(null);
  const [latestNotice, setLatestNotice] = useState<FormattedRoomNotice | null>(null);
  const [notices, setNotices] = useState<FormattedRoomNotice[]>([]);
  const [rejoinSeq, setRejoinSeq] = useState(0);
  const hubRef = useRef<HubConnection | null>(null);
  const breakSteppedAwayRef = useRef(false);
  const offsetRef = useRef(0);
  const anchorRef = useRef<Anchor | null>(null);
  const seqRef = useRef(0);
  const sourceSpecRef = useRef<RoomSourceSpec>(DEFAULT_SOURCE_SPEC);
  const syncPolicyRef = useRef<SyncPolicy>(DEFAULT_SYNC_POLICY);
  const viewersRef = useRef<RoomViewer[]>([]);
  const lastVariantKeyRef = useRef<string | null>(null);
  const batcherRef = useRef(createFrameTimingBatcher());
  const stopSamplerRef = useRef<(() => void) | null>(null);
  const requestMergeRef = useRef<((hidden: boolean) => void) | null>(null);
  const mergingRef = useRef(false);
  const onFrameRef = useRef<((frame: RawFrame) => void) | null>(null);
  const onVisibilityChangeRef = useRef<(() => void) | null>(null);
  const skipToRoomRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled || !displayName) {
      return undefined;
    }

    let stopped = false;
    let kickedByHost = false;
    const hub = new HubConnectionBuilder()
      .withUrl(roomHub.path)
      .withAutomaticReconnect({
        nextRetryDelayInMilliseconds: ({ previousRetryCount }) => nextReconnectDelayMs(previousRetryCount),
      })
      .build();
    hubRef.current = hub;
    const samples: ClockSample[] = [];
    const commandClock: CommandClock = { serverNowMs: () => localNowMs() + offsetRef.current, sleep };
    let viewerToken = loadSavedViewerIdentity().viewerToken;
    let joined = false;
    const drift = createDriftController(
      driftCorrectionFor(DEFAULT_SYNC_POLICY),
      CLIENT_PLAYBACK_ZONES,
      commandClock.serverNowMs(),
    );
    // Đang seek hay chạy lệnh: frame không phản ánh vị trí Viewer giữ, không đo.
    let busy = false;
    let currentZone: SyncZone = "inSync";
    let reportedState: ViewerState | null = null;
    let wasAway = isAway();
    const settledState = (): ViewerState => (isAway() || breakSteppedAwayRef.current ? "away" : currentZone);

    const pushNotice = (notice: FormattedRoomNotice) => {
      if (!stopped) {
        setLatestNotice(notice);
        setNotices((prev) => [notice, ...prev].slice(0, MAX_ROOM_NOTICE_HISTORY));
      }
    };

    const resolveViewerName = (viewerId: string) =>
      viewersRef.current.find((v) => v.viewerId === viewerId)?.displayName ?? "Ai đó";

    const showPhase = (phase: JoinPhase | null, hidden: boolean) => {
      if (!stopped) {
        setJoining(phase ? { phase, hidden } : null);
      }
    };
    const reportState = (state: ViewerState) => {
      if (joined && state !== reportedState) {
        reportedState = state;
        hub
          .invoke(roomHub.reportViewerEvent, viewerStateEvent(commandClock.serverNowMs(), state))
          .catch(() => undefined);
      }
    };
    const waitFor = async (ready: () => boolean) => {
      while (!stopped && !ready()) {
        await sleep(JOIN_POLL_MS);
      }
    };

    const ping = async () => {
      const sentMs = localNowMs();
      const pong = await hub.invoke<ClockPong>(roomHub.clockPing, sentMs);
      samples.push(clockSample({ ...pong, clientSendMs: sentMs }, localNowMs()));
      const report = clockReport(samples)!;
      offsetRef.current = report.offsetMs;
      setClock({
        offsetMs: report.offsetMs,
        rttMs: report.rttMs,
        errorBoundMs: report.rttMs / 2,
        sampleCount: samples.length,
      });
      await hub.invoke(roomHub.reportClock, report);
    };

    const pingLoop = async () => {
      while (!stopped) {
        try {
          await ping();
        } catch {
          // Mất kết nối: withAutomaticReconnect lo kết nối lại, vòng ping thử lại ở nhịp sau.
        }
        await sleep(nextPingDelayMs(samples.length));
      }
    };

    // Joining: chờ clock đủ mẫu và video có frame (với Media File), rồi nhập vào. seqBefore: vào lại mà Room không
    // có lệnh mới thì video trên máy vẫn đang theo đúng mốc, không cần seek (tránh một cú nhảy hình).
    const merge = async (hidden: boolean, seqBefore: number | null) => {
      reportState("joining");
      showPhase("clock", hidden);
      await waitFor(() => isClockReadyToJoin(samples.length));
      if (sourceSpecRef.current.source !== "mediaFile") {
        showPhase("loading", false);
        await sleep(SOURCE_JOIN_LOAD_STEP_MS);
        showPhase("merging", false);
        await sleep(SOURCE_JOIN_MERGE_STEP_MS);
        drift.restart(true);
        showPhase(null, false);
        reportState(settledState());
        return;
      }
      showPhase("waitingForFile", hidden);
      await waitFor(() => (videoRef.current?.readyState ?? 0) >= VIDEO_HAS_FRAME);
      const video = videoRef.current;
      if (stopped || !video) {
        return;
      }
      if (seqBefore !== seqRef.current) {
        await runJoin(videoTarget(video, setSoundBlocked), commandClock, {
          room: () => ({ anchor: anchorRef.current!, seq: seqRef.current }),
          videoPlaying: () => !video.paused,
          seekLeadMs: JOIN_SEEK_LEAD_MS,
          onPhase: (phase) => showPhase(phase, hidden),
        }).catch(() => undefined);
      }
      drift.restart(true);
      showPhase(null, false);
      reportState(settledState());
    };

    // Một lượt Joining mỗi lúc; yêu cầu tới giữa chừng (đổi file, vào lại) chạy thêm một lượt sau lượt đang chạy.
    let mergeAgain: { hidden: boolean } | null = null;
    const requestMerge = async (hidden: boolean, seqBefore: number | null = null) => {
      if (mergingRef.current) {
        mergeAgain = { hidden };
        return;
      }
      mergingRef.current = true;
      await merge(hidden, seqBefore);
      while (mergeAgain && !stopped) {
        const next: { hidden: boolean } = mergeAgain;
        mergeAgain = null;
        await merge(next.hidden, null);
      }
      mergingRef.current = false;
    };
    requestMergeRef.current = (hidden) => void requestMerge(hidden);

    // Lệnh tới lúc đang Joining chỉ cập nhật mốc; runJoin tự lên kế hoạch lại theo mốc mới.
    const onCommand = async (command: PlaybackCommand) => {
      const previous = anchorRef.current;
      if (command.seq <= seqRef.current || !previous) {
        return;
      }
      seqRef.current = command.seq;
      anchorRef.current = command.anchor;
      if (!stopped) {
        setRoomPlaying(command.anchor.playing);
      }
      if (
        command.issuedBy !== WAIT_FOR_ALL_ISSUER &&
        !(command.kind === "seek" && isLiveSourceKind(sourceSpecRef.current.source))
      ) {
        pushNotice(
          formatPlaybackCommandNotice({
            kind: command.kind,
            positionMs: command.anchor.positionMs,
            actorName: resolveViewerName(command.issuedBy),
            seq: command.seq,
            atServerMs: command.anchor.atServerMs,
          }),
        );
      }
      playerRef.current?.prepare({ positionMs: command.anchor.positionMs, seq: command.seq });
      const video = videoRef.current;
      if (mergingRef.current || !video?.currentSrc) {
        return;
      }
      // Lead của preroll học từ các lần seek trước (client-playback-sync.md câu hỏi mở 7).
      const leadMs = drift.seekLeadMs();
      const plan = planCommand(previous, command, leadMs);
      if (command.kind === "seek") {
        drift.recoverFromSeek(command.anchor.atServerMs);
      }
      busy = true;
      video.playbackRate = 1;
      const outcome = await runCommand(
        plan,
        videoTarget(video, setSoundBlocked),
        commandClock,
        leadMs,
        () => seqRef.current === command.seq,
      )
        .catch(() => null)
        .finally(() => {
          busy = false;
        });
      drift.restart(command.anchor.playing);
      // null: play() bị ngắt giữa chừng (lệnh mới, Source bị gỡ).
      if (outcome && !("superseded" in outcome)) {
        setLastCommand({
          kind: command.kind,
          issuedBy: command.issuedBy === WAIT_FOR_ALL_ISSUER ? "Wait for All (tự động)" : command.issuedBy,
          leadMs: command.leadMs,
          ...outcome,
        });
      }
    };

    // Token trình duyệt giữ tên và vai trò khi vào lại (sync-policy.md mục 16).
    const join = async () => {
      const room = await hub.invoke<RoomSnapshot>(roomHub.joinRoom, inviteCode, displayName, viewerToken);
      if (room.viewerToken !== viewerToken || !viewerToken) {
        viewerToken = room.viewerToken;
        saveViewerIdentity(room.viewerToken, displayName);
      }
      anchorRef.current = room.anchor;
      seqRef.current = room.seq;
      playerRef.current?.prepare({
        positionMs: positionAtMs(room.anchor, commandClock.serverNowMs()),
        seq: room.seq,
      });
      sourceSpecRef.current = room.sourceSpec;
      syncPolicyRef.current = room.syncPolicy;
      drift.setConfig(driftCorrectionFor(room.syncPolicy));
      joined = true;
      if (!stopped) {
        setConnection({ kind: "joined", room });
        setRoomPlaying(room.anchor.playing);
        setSyncPolicy(room.syncPolicy);
        setWait(room.wait);
        setWaitTimeoutMs(room.waitTimeoutMs);
        setHostGrace(room.hostGrace ?? IDLE_HOST_GRACE);
        setBreakState(room.breakState ?? IDLE_BREAK_STATE);
        setLiveState(room.liveState ?? IDLE_LIVE_STATE);
        setPlaybackControl(room.playbackControl);
        setSourceSpec(room.sourceSpec);
        setSourceSeq(room.sourceSeq);
        setViewerCapabilities(room.viewerCapabilities);
        setQualityCeiling(room.ceiling);
      }
    };

    const reportVisibility = () => {
      const away = isAway();
      if (away !== wasAway) {
        wasAway = away;
        // Xoá cửa sổ mẫu cũ để không trộn timestamp rVFC (tab hiện / PiP) với currentTime nền (Away).
        drift.restart(false);
        if (!stopped) {
          setAwayState(away);
        }
      }
      if (!mergingRef.current) {
        reportState(settledState());
      }
    };
    onVisibilityChangeRef.current = reportVisibility;

    // Sửa lệch lớn: seek tới vị trí Room tại lúc seek dự kiến xong (lead học dần, client-playback-sync.md).
    const correctionSeek = async (video: HTMLVideoElement) => {
      busy = true;
      video.playbackRate = 1;
      const anchor = anchorRef.current!;
      await videoTarget(video, setSoundBlocked)
        .seekTo(positionAtMs(anchor, commandClock.serverNowMs() + drift.seekLeadMs()))
        .finally(() => {
          busy = false;
        });
      drift.restart(true);
      if (joined && syncPolicyRef.current === "degradeThenSkip") {
        void hub.invoke(roomHub.reportSkip, "nhảy tới vị trí chung").catch(() => undefined);
      }
    };
    skipToRoomRef.current = () => {
      const video = videoRef.current;
      if (!video || !anchorRef.current) {
        return;
      }
      if (busy || mergingRef.current) {
        // Đang chờ "seeked" của chỗ mà server không còn đoạn: dời đích để cú seek đó kết thúc được.
        video.currentTime = positionAtMs(anchorRef.current, commandClock.serverNowMs() + drift.seekLeadMs()) / 1000;
      } else {
        void correctionSeek(video);
      }
    };
    const applyCorrection = (video: HTMLVideoElement, correction: Correction | null) => {
      if (correction?.kind === "seek") {
        void correctionSeek(video);
      } else if (correction && video.playbackRate !== correction.rate) {
        video.playbackRate = correction.rate;
      }
    };
    onFrameRef.current = (frame) => {
      const video = videoRef.current;
      const anchor = anchorRef.current;
      if (!video || !anchor || busy) {
        return;
      }
      const correction = drift.frame({
        mediaTimeMs: frame.mediaTimeMs,
        shownAtMs: frame.presentedAtMs,
        anchor,
        measuring: joined && !mergingRef.current && !isAway() && !breakSteppedAwayRef.current,
      });
      applyCorrection(video, correction);
    };
    const ticker = startDriftTicker(
      () => {
        const video = videoRef.current;
        const anchor = anchorRef.current;
        if (!video || !anchor || stopped) {
          return;
        }
        const away = isAway();
        const effectiveAway = away || breakSteppedAwayRef.current;
        if (away !== wasAway) {
          wasAway = away;
          drift.restart(false);
          if (!stopped) {
            setAwayState(away);
          }
        }
        const nowMs = commandClock.serverNowMs();
        const activePlayback = joined && !mergingRef.current && !busy && Boolean(video.currentSrc);
        if (
          effectiveAway &&
          activePlayback &&
          anchor.playing &&
          !video.paused &&
          video.readyState >= VIDEO_HAS_FUTURE_DATA
        ) {
          // Tab ẩn hoặc Đi luôn: Worker giữ Drift Correction theo currentTime (sync-policy.md mục 14, 23).
          applyCorrection(
            video,
            drift.audioSample({
              positionMs: video.currentTime * 1000,
              atMs: nowMs,
              anchor,
              measuring: true,
            }),
          );
        }
        currentZone = drift.tick({
          atMs: nowMs,
          anchor,
          measuring: activePlayback && !effectiveAway,
          videoStopped: video.paused || video.readyState < VIDEO_HAS_FUTURE_DATA,
          positionMs: video.currentTime * 1000,
          buffered: video.readyState >= VIDEO_HAS_FUTURE_DATA && !video.seeking,
        });
        setZone(currentZone);
        // Video bị dừng từ ngoài (trình duyệt, extension, phím media) trong khi Room đang phát: seek không làm nó chạy lại,
        // nên nhập vào lại như lúc Joining.
        if (
          currentZone === "lagging" &&
          syncPolicyRef.current !== "free" &&
          activePlayback &&
          !effectiveAway &&
          anchor.playing &&
          video.paused &&
          !video.ended
        ) {
          void requestMerge(false);
          return;
        }
        if (!mergingRef.current) {
          reportState(settledState());
        }
      },
      { intervalMs: ZONE_TICK_MS },
    );

    // Mẫu chỉ có nghĩa khi đã vào Room; mất kết nối thì bỏ lô đó (Skew cửa sổ đó thiếu một Viewer).
    const flushFrameTimings = () => {
      const batch = batcherRef.current.take();
      if (joined && batch.length > 0) {
        hub.invoke(roomHub.reportFrameTimings, batch).catch(() => undefined);
      }
    };
    const flushTimer = setInterval(flushFrameTimings, FRAME_TIMING_BATCH_MS);
    document.addEventListener("visibilitychange", reportVisibility);

    hub.on(roomHub.playbackCommand, (command: PlaybackCommand) => void onCommand(command));
    // Đổi giữa chừng áp dụng ngay và cả phòng được báo (sync-policy.md mục 5). Free: Drift Correction tắt, Skew vẫn đo.
    hub.on(roomHub.syncPolicyChanged, (change: SyncPolicyChange) => {
      syncPolicyRef.current = change.policy;
      const nextConfig = driftCorrectionFor(change.policy);
      drift.setConfig(nextConfig);
      if (nextConfig.method === "off" && videoRef.current && videoRef.current.playbackRate !== 1) {
        videoRef.current.playbackRate = 1;
      }
      currentZone = drift.currentZone();
      if (!stopped) {
        setSyncPolicy(change.policy);
        setSyncPolicyChange(change);
        setZone(currentZone);
      }
      if (!mergingRef.current) {
        reportState(settledState());
      }
      pushNotice(formatSyncPolicyNotice(change, syncPolicyNames, commandClock.serverNowMs()));
    });
    hub.on(roomHub.liveStateChanged, (nextLive: RoomLiveState) => {
      if (!stopped) {
        setLiveState(nextLive);
      }
    });
    hub.on(roomHub.roomWaitChanged, (next: RoomWait) => {
      if (!stopped) {
        setWait(next);
      }
      if (next.fallenBack.length > 0) {
        const fallenNames = next.fallenBack.map((id) => resolveViewerName(id));
        pushNotice(formatWaitFallbackNotice(fallenNames, commandClock.serverNowMs()));
      } else if (next.endReason === "forced" || next.endReason === "withdrawn") {
        pushNotice(formatWaitEndedByActorNotice(next.endReason, next.endedBy ?? "Ai đó", commandClock.serverNowMs()));
      }
    });
    hub.on(roomHub.waitTimeoutChanged, (change: WaitTimeoutChange) => {
      setWaitTimeoutMs(change.timeoutMs);
      setWaitTimeoutChange(change);
      pushNotice(formatWaitTimeoutNotice(change, commandClock.serverNowMs()));
    });
    hub.on(roomHub.roomViewers, (list: RoomViewer[]) => {
      viewersRef.current = list;
      if (!stopped) {
        setViewers(list);
      }
    });
    hub.on(roomHub.inviteChanged, (change: InviteChange) => {
      setInviteChange(change);
      pushNotice(formatInviteChangeNotice(change, commandClock.serverNowMs()));
    });
    hub.on(roomHub.sourceChanged, (change: SourceChange) => {
      anchorRef.current = change.anchor;
      seqRef.current = change.seq;
      sourceSpecRef.current = change.source;
      lastVariantKeyRef.current = null;
      if (!stopped) {
        setRoomPlaying(change.anchor.playing);
        setSourceSpec(change.source);
        setSourceSeq(change.sourceSeq);
        setSourceChange(change);
        setViewerCapabilities([]);
        drift.restart(false);
        void requestMerge(change.source.source === "mediaFile");
      }
      pushNotice(formatSourceChangeNotice(change, SOURCE_LABELS, DELIVERY_MODE_LABELS, commandClock.serverNowMs()));
    });
    hub.on(roomHub.roomCapabilitiesChanged, (list: ViewerCapabilitySnapshot[]) => {
      if (!stopped) {
        setViewerCapabilities(list);
      }
    });
    hub.on(roomHub.playbackControlChanged, (change: PlaybackControlChange) => {
      if (!stopped) {
        setPlaybackControl(change.playbackControl);
        setPlaybackControlChange(change);
      }
      pushNotice(formatPlaybackControlNotice(change, PLAYBACK_CONTROL_LABELS, commandClock.serverNowMs()));
    });
    hub.on(roomHub.playoutPriorityChanged, (change: PlayoutPriorityChange) => {
      sourceSpecRef.current = { ...sourceSpecRef.current, playoutPriority: change.playoutPriority };
      if (!stopped) {
        setSourceSpec((prev) => ({ ...prev, playoutPriority: change.playoutPriority }));
        setPlayoutPriorityChange(change);
      }
      pushNotice(formatPlayoutPriorityNotice(change, PLAYOUT_PRIORITY_LABELS, commandClock.serverNowMs()));
    });
    hub.on(roomHub.qualityCeilingChanged, (change: QualityCeilingChange) => {
      if (!stopped) {
        setQualityCeiling(change.ceiling);
        setQualityCeilingChange(change);
      }
      pushNotice(
        formatQualityCeilingNotice(change, formatQualityCeilingSummary(change.ceiling), commandClock.serverNowMs()),
      );
    });
    hub.on(roomHub.hostChanged, (change: HostChange) => {
      if (!stopped) {
        setConnection((prev) =>
          prev.kind === "joined"
            ? { ...prev, room: { ...prev.room, isHost: prev.room.viewerId === change.newHostViewerId } }
            : prev,
        );
      }
      pushNotice(formatHostChangeNotice(change, commandClock.serverNowMs()));
    });
    hub.on(roomHub.hostGraceChanged, (nextGrace: HostGrace) => {
      if (!stopped) {
        setHostGrace(nextGrace);
      }
    });
    hub.on(roomHub.breakStateChanged, (nextBreak: RoomBreakState) => {
      if (!stopped) {
        setBreakState(nextBreak);
      }
    });
    hub.on(roomHub.kicked, (notice: KickNotice) => {
      kickedByHost = true;
      joined = false;
      reportedState = null;
      breakSteppedAwayRef.current = false;
      if (!stopped) {
        setJoining(null);
        setHostGrace(IDLE_HOST_GRACE);
        setBreakState(IDLE_BREAK_STATE);
        setLiveState(IDLE_LIVE_STATE);
        setBreakSteppedAway(false);
        setConnection({ kind: "kicked", kickedBy: notice.kickedByDisplayName });
      }
      void hub.stop();
    });
    hub.on(roomHub.roomNotice, (notice: RoomNotice) => {
      pushNotice(formatRoomNoticeEvent(notice));
    });
    // Mất mạng: video trên máy vẫn chạy theo mốc cũ nên không che; vào lại đi qua Joining.
    hub.onreconnecting(() => {
      joined = false;
      reportedState = null;
      showPhase("reconnecting", false);
    });
    hub.onreconnected(async () => {
      const seqBefore = seqRef.current;
      try {
        await join();
        await requestMerge(false, seqBefore);
      } catch (error) {
        if (!stopped) {
          setJoining(null);
          setConnection({ kind: "error", message: error instanceof Error ? error.message : String(error) });
        }
      }
    });
    hub.onclose((error) => {
      joined = false;
      reportedState = null;
      if (!stopped && !kickedByHost) {
        setJoining(null);
        setConnection({
          kind: "error",
          message: error
            ? `Mất kết nối tới Room (${error.message}). Hãy tải lại trang để vào lại.`
            : "Kết nối tới Room đã đóng. Hãy tải lại trang để vào lại.",
        });
      }
    });
    void (async () => {
      try {
        await hub.start();
        await join();
        void requestMerge(true);
        await pingLoop();
      } catch (error) {
        if (!stopped && !kickedByHost) {
          setJoining(null);
          setConnection({ kind: "error", message: error instanceof Error ? error.message : String(error) });
        }
      }
    })();

    return () => {
      stopped = true;
      hubRef.current = null;
      requestMergeRef.current = null;
      onFrameRef.current = null;
      skipToRoomRef.current = null;
      onVisibilityChangeRef.current = null;
      ticker.stop();
      clearInterval(flushTimer);
      document.removeEventListener("visibilitychange", reportVisibility);
      void hub.stop();
    };
  }, [inviteCode, displayName, enabled, playerRef, videoRef, rejoinSeq]);

  useEffect(() => () => stopSamplerRef.current?.(), []);

  const enableSound = useCallback(() => {
    // Phím Win, Shift, Esc... cũng bắn keydown nhưng trình duyệt không tính là thao tác.
    if (!videoRef.current || !navigator.userActivation.hasBeenActive) {
      return;
    }
    restoreSound(videoRef.current)
      .then(setSoundBlocked)
      .catch(() => undefined);
  }, [videoRef]);

  // Bấm hay gõ phím ở đâu trên trang cũng là thao tác mà trình duyệt đòi.
  useEffect(() => {
    if (!soundBlocked) {
      return undefined;
    }
    document.addEventListener("click", enableSound);
    document.addEventListener("keydown", enableSound);
    return () => {
      document.removeEventListener("click", enableSound);
      document.removeEventListener("keydown", enableSound);
    };
  }, [enableSound, soundBlocked]);

  const play = useCallback(() => {
    void hubRef.current?.invoke(roomHub.play).catch(() => undefined);
  }, []);
  const pause = useCallback(() => {
    void hubRef.current?.invoke(roomHub.pause).catch(() => undefined);
  }, []);
  const seek = useCallback((positionMs: number) => {
    void hubRef.current?.invoke(roomHub.seek, positionMs).catch(() => undefined);
  }, []);
  const jumpToLive = useCallback(() => hubRef.current?.invoke(roomHub.jumpToLive) ?? Promise.resolve(), []);
  const changeSyncPolicy = useCallback(
    (policy: SyncPolicy) => hubRef.current?.invoke(roomHub.setSyncPolicy, policy) ?? Promise.resolve(),
    [],
  );
  const changePlaybackControl = useCallback(
    (control: PlaybackControl) => hubRef.current?.invoke(roomHub.setPlaybackControl, control) ?? Promise.resolve(),
    [],
  );
  const changePlayoutPriority = useCallback(
    (priority: PlayoutPriority) => hubRef.current?.invoke(roomHub.setPlayoutPriority, priority) ?? Promise.resolve(),
    [],
  );
  const changeQualityCeiling = useCallback(
    (request: SetQualityCeilingRequest) =>
      hubRef.current?.invoke(roomHub.setQualityCeiling, request) ?? Promise.resolve(),
    [],
  );
  const changeSource = useCallback(
    (request: SetSourceRequest) => hubRef.current?.invoke(roomHub.setSource, request) ?? Promise.resolve(),
    [],
  );
  const transferHost = useCallback(
    (targetViewerId: string) => hubRef.current?.invoke(roomHub.transferHost, targetViewerId) ?? Promise.resolve(),
    [],
  );
  const claimHost = useCallback(async (request: ClaimHostRequest): Promise<ClaimHostResponse> => {
    if (!hubRef.current) {
      return { succeeded: false, code: "not_connected", message: "Chưa kết nối tới Room." };
    }
    const response = await hubRef.current.invoke<ClaimHostResponse>(roomHub.claimHost, request);
    if (response.adminSession) {
      saveRememberedAdminSession(response.adminSession);
    }
    return response;
  }, []);
  const kickViewer = useCallback(
    (targetViewerId: string) => hubRef.current?.invoke(roomHub.kickViewer, targetViewerId) ?? Promise.resolve(),
    [],
  );
  const requestBreak = useCallback(async (note?: string) => {
    breakSteppedAwayRef.current = false;
    setBreakSteppedAway(false);
    setMissedBreakBannerMs(null);
    await hubRef.current?.invoke(roomHub.requestBreak, note ?? null);
  }, []);
  const acknowledgeBreak = useCallback(() => hubRef.current?.invoke(roomHub.acknowledgeBreak) ?? Promise.resolve(), []);
  const stepAwayFromBreak = useCallback(async () => {
    await hubRef.current?.invoke(roomHub.stepAwayFromBreak);
    breakSteppedAwayRef.current = true;
    setBreakSteppedAway(true);
    setMissedBreakBannerMs(null);
  }, []);
  const returnFromBreak = useCallback(async (): Promise<ReturnFromBreakResult> => {
    if (!hubRef.current) {
      return { succeeded: false, mode: "none", message: "Chưa kết nối tới Room." };
    }
    const res = await hubRef.current.invoke<ReturnFromBreakResult>(roomHub.returnFromBreak);
    if (res.succeeded && res.mode === "awayReturn") {
      breakSteppedAwayRef.current = false;
      setBreakSteppedAway(false);
      setMissedBreakBannerMs(res.missedMs ?? 0);
      requestMergeRef.current?.(false);
    }
    return res;
  }, []);
  const cancelBreak = useCallback(() => hubRef.current?.invoke(roomHub.cancelBreak) ?? Promise.resolve(), []);
  const dismissMissedBreak = useCallback(() => setMissedBreakBannerMs(null), []);
  const rejoinRoom = useCallback(() => {
    breakSteppedAwayRef.current = false;
    setBreakSteppedAway(false);
    setMissedBreakBannerMs(null);
    setBreakState(IDLE_BREAK_STATE);
    setLiveState(IDLE_LIVE_STATE);
    setConnection({ kind: "connecting" });
    setHostGrace(IDLE_HOST_GRACE);
    setJoining({ phase: "connecting", hidden: true });
    setRejoinSeq((n) => n + 1);
  }, []);
  const reportServerDegrade = useCallback(
    (detail?: string) => hubRef.current?.invoke(roomHub.reportServerDegrade, detail ?? null) ?? Promise.resolve(),
    [],
  );
  const reportViewerCapabilities = useCallback(
    (report: ViewerCapabilityReportRequest) =>
      hubRef.current?.invoke(roomHub.reportViewerCapabilities, report) ?? Promise.resolve(),
    [],
  );
  const openPlayback = useCallback((request: OpenPlaybackRequest) => {
    if (!hubRef.current) {
      return Promise.reject(new Error("Chưa kết nối tới Room."));
    }
    return hubRef.current.invoke<PlaybackGrant>(roomHub.openPlayback, request);
  }, []);
  const reportVariant = useCallback(
    (
      variantId: string,
      reason: VariantChangeReason,
      degradedFrom: string | null = null,
      detail: string | null = null,
    ) => {
      const hub = hubRef.current;
      if (!hub) {
        return;
      }
      const key = `${variantId}|${reason}|${degradedFrom ?? ""}|${detail ?? ""}`;
      if (lastVariantKeyRef.current === key) {
        return;
      }
      lastVariantKeyRef.current = key;
      const event = viewerVariantEvent(localNowMs() + offsetRef.current, variantId, reason, degradedFrom, detail);
      hub.invoke(roomHub.reportViewerEvent, event).catch(() => {
        lastVariantKeyRef.current = null;
      });
    },
    [],
  );
  const forceRun = useCallback(() => hubRef.current?.invoke(roomHub.forceRun) ?? Promise.resolve(), []);
  const withdrawFromWait = useCallback(() => hubRef.current?.invoke(roomHub.withdrawFromWait) ?? Promise.resolve(), []);
  const changeWaitTimeout = useCallback(
    (timeoutMs: number) => hubRef.current?.invoke(roomHub.setWaitTimeout, timeoutMs) ?? Promise.resolve(),
    [],
  );
  const rotateInviteLink = useCallback(async () => {
    if (!hubRef.current) {
      throw new Error("Chưa kết nối tới Room.");
    }
    return hubRef.current.invoke<string>(roomHub.rotateInvite);
  }, []);
  const serverNowMs = useCallback(() => localNowMs() + offsetRef.current, []);
  const roomTarget = useCallback((): RoomTarget => {
    const anchor = anchorRef.current;
    return { positionMs: anchor ? positionAtMs(anchor, serverNowMs()) : 0, seq: seqRef.current };
  }, [serverNowMs]);
  const skipToRoom = useCallback(() => skipToRoomRef.current?.(), []);

  // Video có frame đầu: lấy mẫu cho Skew telemetry. Đổi sang file khác sau khi đã vào thì đi lại Joining.
  const onVideoLoaded = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    stopSamplerRef.current?.();
    const stopSampler = startFrameSampler(
      video,
      (performanceMs) => performanceToEpochMs(performanceMs, offsetRef.current),
      (frame) => {
        batcherRef.current.offer({ mediaTimeMs: frame.mediaTimeMs, presentedAtMs: frame.presentedAtMs });
        onFrameRef.current?.(frame);
      },
    );
    const onPipChange = () => onVisibilityChangeRef.current?.();
    video.addEventListener("enterpictureinpicture", onPipChange);
    video.addEventListener("leavepictureinpicture", onPipChange);
    stopSamplerRef.current = () => {
      stopSampler();
      video.removeEventListener("enterpictureinpicture", onPipChange);
      video.removeEventListener("leavepictureinpicture", onPipChange);
    };
    if (!mergingRef.current) {
      requestMergeRef.current?.(true);
    }
  }, [videoRef]);

  const ready = enabled && displayName !== null;
  return {
    connection: ready ? connection : { kind: "idle" },
    joining: ready ? joining : null,
    clock,
    lastCommand,
    zone,
    isAway: awayState,
    roomPlaying,
    breakSteppedAway: ready ? breakSteppedAway : false,
    missedBreakBannerMs: ready ? missedBreakBannerMs : null,
    viewers,
    syncPolicy,
    syncPolicyChange,
    inviteChange,
    sourceSpec,
    sourceSeq,
    sourceChange,
    viewerCapabilities,
    wait,
    waitTimeoutMs,
    waitTimeoutChange,
    hostGrace: ready ? hostGrace : IDLE_HOST_GRACE,
    breakState: ready ? breakState : IDLE_BREAK_STATE,
    liveState: ready ? liveState : IDLE_LIVE_STATE,
    playbackControl,
    playbackControlChange,
    playoutPriorityChange,
    qualityCeiling,
    qualityCeilingChange,
    latestNotice: ready ? latestNotice : null,
    notices: ready ? notices : [],
    play,
    pause,
    seek,
    jumpToLive,
    changeSyncPolicy,
    changePlaybackControl,
    changePlayoutPriority,
    changeQualityCeiling,
    changeSource,
    transferHost,
    claimHost,
    kickViewer,
    requestBreak,
    acknowledgeBreak,
    stepAwayFromBreak,
    returnFromBreak,
    cancelBreak,
    dismissMissedBreak,
    rejoinRoom,
    reportServerDegrade,
    reportViewerCapabilities,
    openPlayback,
    soundBlocked,
    enableSound,
    reportVariant,
    forceRun,
    withdrawFromWait,
    changeWaitTimeout,
    rotateInviteLink,
    serverNowMs,
    onVideoLoaded,
    roomTarget,
    skipToRoom,
  };
}

// Đếm ngược của màn chờ: vài lần mỗi giây là đủ cho số giây (AGENTS.md, State và hiệu năng).
const WAIT_COUNTDOWN_REFRESH_MS = 250;

function useCountdown(active: boolean, sample: () => number): number {
  const [secondsLeft, setSecondsLeft] = useState(sample);
  useEffect(() => {
    const refresh = () => setSecondsLeft(sample());
    refresh();
    if (!active) {
      return undefined;
    }
    const timer = setInterval(refresh, WAIT_COUNTDOWN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, sample]);
  return secondsLeft;
}

export function useWaitCountdown(wait: RoomWait, serverNowMs: () => number): number {
  const sample = useCallback(() => waitSecondsLeft(wait, serverNowMs()), [wait, serverNowMs]);
  return useCountdown(wait.active, sample);
}

export function useHostGraceCountdown(hostGrace: HostGrace, serverNowMs: () => number): number {
  const sample = useCallback(() => hostGraceSecondsLeft(hostGrace, serverNowMs()), [hostGrace, serverNowMs]);
  return useCountdown(hostGrace.active, sample);
}

export function useBreakCountdown(breakState: RoomBreakState, serverNowMs: () => number): number {
  const sample = useCallback(() => breakCountdownSecondsLeft(breakState, serverNowMs()), [breakState, serverNowMs]);
  return useCountdown(breakState.active && breakState.phase === "resuming", sample);
}

export function useLiveDelaySeconds(liveState: RoomLiveState, serverNowMs: () => number): number {
  const sample = useCallback(() => liveDelaySeconds(liveState, serverNowMs()), [liveState, serverNowMs]);
  return useCountdown(liveState.isLive && liveState.paused, sample);
}

// Thông báo hợp nhất trong app cho cả phòng (toast AntD, không dùng OS notification; user-journey.md mục 2).
export function useRoomNoticeToast(
  latestNotice: FormattedRoomNotice | null,
  wait: RoomWait,
  selfViewerId: string | null,
) {
  const { message } = App.useApp();
  const lastNoticeIdRef = useRef<string | null>(null);
  const selfWaitWarnedRef = useRef(false);

  useEffect(() => {
    const isSelfFallen = selfViewerId !== null && wait.fallenBack.includes(selfViewerId);
    if (isSelfFallen && !selfWaitWarnedRef.current) {
      selfWaitWarnedRef.current = true;
      void message.warning("Phòng không chờ bạn nữa: máy bạn sẽ tự nhảy tới vị trí của phòng để không bị spoil.", 8);
      if (latestNotice) {
        lastNoticeIdRef.current = latestNotice.id;
      }
      return;
    }

    if (!isSelfFallen) {
      selfWaitWarnedRef.current = false;
    }

    if (!latestNotice || latestNotice.id === lastNoticeIdRef.current) {
      return;
    }

    lastNoticeIdRef.current = latestNotice.id;
    if (latestNotice.severity === "warning") {
      void message.warning(latestNotice.text, latestNotice.durationSec);
    } else {
      void message.info(latestNotice.text, latestNotice.durationSec);
    }
  }, [latestNotice, wait, selfViewerId, message]);
}

const syncPolicyNames: Record<SyncPolicy, string> = {
  waitForAll: "Wait for All",
  degradeThenSkip: "Degrade then Skip",
  free: "Free (không chống spoil)",
};

export const syncPolicyName = (policy: SyncPolicy) => syncPolicyNames[policy];

// Nạp thông tin instance, Skew hiện tại của Room và danh sách library đã phân tích cho dòng "Dự báo cho Room này".
export function useRoomForecastContext(
  roomId: string | null,
  isHost: boolean,
  sourceSeq: number,
  viewerCount: number,
  ceilingKey = "",
): {
  overview: InstanceOverview | null;
  skewSummary: RoomSkewSummary | null;
  libraryFiles: readonly MediaAnalysis[];
} {
  const [overview, setOverview] = useState<InstanceOverview | null>(null);
  const [skewSummary, setSkewSummary] = useState<RoomSkewSummary | null>(null);
  const [libraryFiles, setLibraryFiles] = useState<MediaAnalysis[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const instanceRes = await fetch(api.instance).catch(() => null);
      if (!cancelled && instanceRes?.ok) {
        setOverview((await instanceRes.json()) as InstanceOverview);
      }
      if (roomId) {
        const skewRes = await fetch(api.roomSkew(roomId)).catch(() => null);
        if (!cancelled && skewRes?.ok) {
          setSkewSummary((await skewRes.json()) as RoomSkewSummary);
        }
      }
      if (isHost) {
        const session = loadRememberedAdminSession(Date.now());
        if (session) {
          const libRes = await fetch(api.libraryFiles, {
            headers: { [ADMIN_TOKEN_HEADER]: session.token },
          }).catch(() => null);
          if (!cancelled && libRes?.ok) {
            setLibraryFiles((await libRes.json()) as MediaAnalysis[]);
          }
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [roomId, isHost, sourceSeq, viewerCount, ceilingKey]);

  return { overview, skewSummary, libraryFiles };
}
