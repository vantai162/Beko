import { HubConnectionBuilder, type HubConnection } from "@microsoft/signalr";
import { App } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import {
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
  type MediaEndedState,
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
  type ServerStreamAnswer,
  type ServerStreamLayerRequest,
  type ServerStreamOffer,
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
import { type ExternalPlaybackFailure, parseExternalUrlTarget } from "~/lib/external/externalUrl";
import { trackProbe, type TrackProbe } from "~/lib/playback/capability";
import { fetchLibrary } from "~/lib/library";
import { clampPosition, isSeekHeld, type SeekHold } from "~/lib/playback/seekBar";
import { loadVolume, saveVolume } from "~/lib/playback/volume";
import { loadAllowDegrade, saveAllowDegrade } from "~/lib/playback/degradeSettings";
import { degradeSteps, isSameStep, type VariantStep } from "~/lib/playback/degradeSteps";
import { LAG_CAUSE_TEXT } from "~/lib/playback/lagText";
import { createDirectPlayer, type MediaPlayer, type PlayerFailure, type RoomTarget } from "~/lib/playback/mediaPlayer";
import { applyChoice, TRANSCODED_VIDEO_MIME, type PlaybackChoice } from "~/lib/playback/playbackRequest";
import { createMsePlayer } from "~/lib/playback/msePlayer";
import { browserCapabilitySource, detectDisplayHdr, probeTrack, trackMime } from "~/lib/playback/probe";
import { performanceToEpochMs, startFrameSampler, type RawFrame } from "~/lib/skew/frameSampler";
import {
  createFrameTimingBatcher,
  FRAME_TIMING_BATCH_MS,
  viewerStateEvent,
  viewerVariantEvent,
} from "~/lib/skew/telemetry";
import { playheadErrorMs, positionAtMs } from "~/lib/sync/anchor";
import { planCommand, runCommand, type CommandClock, type PlayoutTarget } from "~/lib/sync/commands";
import { CLIENT_PLAYBACK_DEGRADE } from "~/lib/sync/degrade";
import { createDegradeController, followsDegradeThenSkip, type LagCause } from "~/lib/sync/degradeController";
import { createDriftController, driftCorrectionFor, isViewerAway } from "~/lib/sync/driftController";
import {
  YOUTUBE_INITIAL_SEEK_LEAD_MS,
  YOUTUBE_SAMPLE_INTERVAL_MS,
  YOUTUBE_SEEK_THRESHOLD_MS,
} from "~/lib/sync/youtubeSync";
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
import type { LibraryEntry } from "~/modules/library/library.types";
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
import { CLIENT_PLAYBACK_ZONES, YOUTUBE_PLAYBACK_ZONES, ZONE_TICK_MS, type SyncZone } from "~/lib/sync/zones";
import type {
  ClockStatus,
  DegradeHandle,
  ExternalPlayoutHandle,
  ExternalUrlPlayback,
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
        if (res.status === 410) {
          if (!cancelled) {
            setLookup({ kind: "expired" });
          }
          return;
        }
        if (res.status === 404) {
          const payload = (await res.json().catch(() => null)) as { code?: string } | null;
          if (!cancelled) {
            setLookup(payload?.code === "room_expired" ? { kind: "expired" } : { kind: "notFound" });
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

const AUTO_CHOICE: PlaybackChoice = { kind: "auto" };
// Lựa chọn: server quá tải hoặc chưa hỏi được thì hỏi lại chừng này một lần, để vào ngay khi có chỗ mà không cần bấm.
const OPEN_RETRY_MS = 5_000;

// Beko đang tự đổi mức vì lag. target null: xin lại đúng mức Viewer chọn. Mỗi lần đổi là một object mới, nên cùng target vẫn
// xin lại. Để riêng, không bao giờ ghi vào lựa chọn của Viewer.
type LagMove = { sourceSeq: number; from: VariantStep | null; target: VariantStep | null; cause: LagCause };

const stepOf = (grant: { videoHeight: number | null; videoMaxFps: number | null } | null): VariantStep | null =>
  grant === null || grant.videoHeight === null ? null : { height: grant.videoHeight, maxFps: grant.videoMaxFps ?? 0 };

// Xin phát Media File của Source hiện tại (#47). Vào lại Room, đổi Quality Ceiling hay hỏi lại lúc quá tải đều xin lại;
// coordinator trả cùng URL cho cùng bản phát nên video đang chạy không phải nạp lại.
export function useMediaFilePlayback(
  openPlayback: PlaybackSync["openPlayback"],
  request: MediaFileRequest | null,
  degradeRef: RefObject<DegradeHandle | null>,
): MediaFilePlayback {
  // move: lần tự đổi mức mà grant này trả lời; khác lagMove trong lúc chờ server.
  const [answer, setAnswer] = useState<{ grant: PlaybackGrant; move: LagMove | null } | null>(null);
  const [lagMove, setLagMove] = useState<LagMove | null>(null);
  const [skip, setSkip] = useState<{ sourceSeq: number | null; cause: LagCause } | null>(null);
  const [allowDegrade, setAllowDegradeState] = useState(() => loadAllowDegrade());
  const [attempt, setAttempt] = useState(0);
  const [refreshes, setRefreshes] = useState(0);
  const [failed, setFailed] = useState<{ key: string; reason: string | null } | null>(null);
  const [slowKey, setSlowKey] = useState<string | null>(null);
  const [chosen, setChosen] = useState<{ sourceSeq: number | null; choice: PlaybackChoice }>({
    sourceSeq: null,
    choice: AUTO_CHOICE,
  });
  const room = request?.room ?? null;
  const sourceSeq = request?.sourceSeq ?? null;
  const ceilingKey = request?.ceilingKey ?? null;
  // Lựa chọn cho Source cũ không áp cho Source mới.
  const choice = chosen.sourceSeq === sourceSeq ? chosen.choice : AUTO_CHOICE;
  const move = lagMove?.sourceSeq === sourceSeq ? lagMove : null;
  const wanted = request
    ? applyChoice(request.playback, move?.target ? { kind: "variant", ...move.target } : choice)
    : null;
  const method = wanted?.method ?? null;
  const audioCodec = wanted?.audioCodec ?? "copy";
  const videoHeight = wanted?.video?.height ?? null;
  const videoMaxFps = wanted?.video?.maxFps ?? null;

  const audioTrackIndex = request?.audioTrackIndex ?? 0;
  useEffect(() => {
    if (room === null || sourceSeq === null || method === null || ceilingKey === null) {
      return undefined;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const open = async () => {
      let again = true;
      try {
        const next = await openPlayback({
          sourceSeq,
          method,
          audioTrackIndex,
          audioCodec,
          videoHeight,
          videoMaxFps,
          automatic: move !== null,
        });
        if (cancelled) {
          return;
        }
        setAnswer({ grant: next, move });
        again = next.status === "slot_exhausted" || next.status === "upload_exhausted";
      } catch (error) {
        if (cancelled) {
          return;
        }
        // Không hỏi được server thì video đang phát vẫn phát tiếp được.
        setAnswer((held) =>
          held?.grant.sourceSeq === sourceSeq && held.grant.status !== "unavailable"
            ? held
            : {
                grant: {
                  status: "unavailable",
                  sourceSeq,
                  code: "open_failed",
                  reason: error instanceof Error ? error.message : String(error),
                },
                move: null,
              },
        );
      }
      if (again) {
        timer = setTimeout(() => void open(), OPEN_RETRY_MS);
      }
    };
    void open();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    attempt,
    audioCodec,
    audioTrackIndex,
    ceilingKey,
    method,
    move,
    openPlayback,
    refreshes,
    room,
    sourceSeq,
    videoHeight,
    videoMaxFps,
  ]);

  // Trả lời cho Source cũ không được dùng cho Source mới.
  const current = answer?.grant.sourceSeq === sourceSeq ? answer.grant : null;
  const granted = current && current.status !== "unavailable" ? current : null;
  const url = granted?.url ?? null;
  const playKey = url === null ? null : `${url}#${attempt}`;
  // Tách thành giá trị: grant cấp lại cho cùng file là object mới, nhưng không được dựng lại player đang chạy.
  const {
    durationMs = 0,
    timestampOffsetMs = 0,
    hasVideo = false,
    audioCodec: grantedAudio = null,
  } = granted?.segments ?? {};
  const segmented = granted?.segments != null;
  const videoMime = (granted?.videoHeight == null ? request?.playback.videoMime : TRANSCODED_VIDEO_MIME) ?? "";
  const audioMime = (grantedAudio && request?.playback.audioMimes?.[grantedAudio]) ?? null;
  const player = useMemo(() => {
    if (url === null || playKey === null) {
      return null;
    }
    const segments = { durationMs, timestampOffsetMs, hasVideo, audioCodec: grantedAudio };
    const media = segmented ? createMsePlayer({ root: url, segments, videoMime, audioMime }) : createDirectPlayer(url);
    return { key: playKey, media };
  }, [audioMime, durationMs, grantedAudio, hasVideo, playKey, segmented, timestampOffsetMs, url, videoMime]);

  const choose = useCallback(
    (next: PlaybackChoice) => {
      setChosen({ sourceSeq, choice: next });
      setLagMove(null);
      setSkip(null);
    },
    [sourceSeq],
  );

  // Mức tính theo thứ server cấp, không theo thứ đã xin. Xin về mức đã chọn mà được đúng nó (code null) là hết bị hạ.
  const playedStep = useMemo(() => stepOf(granted), [granted]);
  const answered = current ? (answer?.move ?? null) : null;
  const lagging =
    answered !== null && granted !== null && (answered.target !== null || granted.code !== null) ? answered : null;
  const from = lagging ? lagging.from : playedStep;
  const lowered = lagging !== null && !isSameStep(playedStep, from);
  const sourceHeight = request?.sourceHeight ?? 0;
  const audioOnly = granted?.method === "audioOnly";
  const steps = useMemo(
    () =>
      granted?.status === "ready" && !audioOnly ? degradeSteps(from, playedStep, sourceHeight, granted.options) : [],
    [audioOnly, from, granted, playedStep, sourceHeight],
  );
  const level = lowered ? steps.findIndex((s) => isSameStep(s, playedStep)) + 1 : 0;
  const slow = playKey !== null && slowKey === playKey;
  const restoreChosen = useCallback(() => setLagMove((held) => held && { ...held, target: null }), []);
  // Vòng sync gọi mỗi nhịp, nên chỉ xin một lần.
  const release = useCallback(
    () => setLagMove((held) => (held && held.target !== null ? { ...held, target: null } : held)),
    [],
  );
  useEffect(() => {
    if (request === null) {
      return undefined;
    }
    degradeRef.current = {
      level,
      levels: allowDegrade ? steps.length + 1 : 1,
      allowed: allowDegrade,
      slow,
      moveTo: (next, cause) => {
        if (sourceSeq !== null) {
          setLagMove({
            sourceSeq,
            from,
            target: next === 0 ? null : (steps[next - 1] ?? null),
            cause: cause ?? lagging?.cause ?? "device",
          });
          setSkip(null);
        }
      },
      release,
      onSkipped: (cause) => {
        setSkip({ sourceSeq, cause });
        // Có thể đã có chỗ cho mức thấp hơn từ lần hỏi trước.
        setRefreshes((n) => n + 1);
      },
    };
    return () => {
      degradeRef.current = null;
    };
  }, [allowDegrade, degradeRef, from, lagging, level, release, request, slow, sourceSeq, steps]);
  const setAllowDegrade = useCallback(
    (allow: boolean) => {
      saveAllowDegrade(allow);
      setAllowDegradeState(allow);
      if (!allow) {
        restoreChosen();
      }
    },
    [restoreChosen],
  );
  const labelOf = (step: VariantStep | null) => granted?.options.find((o) => isSameStep(o, step))?.label ?? null;
  // Bản gốc không giải mã được thì thử Transcode hình đúng một lần; bản đã mã hoá lại mà vẫn lỗi thì dừng và báo.
  // Qua ref: đổi onError là gắn lại player, tức là nạp lại video.
  const canFallBackRef = useRef(false);
  const reloadedUrlRef = useRef<string | null>(null);
  useEffect(() => {
    canFallBackRef.current = granted !== null && choice.kind === "auto" && granted.videoHeight === null;
  }, [choice.kind, granted]);
  const onError = useCallback(
    ({ reason, decode }: PlayerFailure) => {
      if (playKey === null) {
        return;
      }
      if (decode === "maybe" && reloadedUrlRef.current !== url) {
        reloadedUrlRef.current = url;
        setAttempt((n) => n + 1);
      } else if (decode && canFallBackRef.current) {
        choose({ kind: "fallback", reason: reason ?? "Trình duyệt không giải mã được file này." });
      } else {
        setFailed({ key: playKey, reason });
      }
    },
    [choose, playKey, url],
  );
  const onSlow = useCallback((slow: boolean) => setSlowKey(slow ? playKey : null), [playKey]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const refresh = useCallback(() => setRefreshes((n) => n + 1), []);
  return {
    grant: current,
    player,
    failure: failed?.key === playKey ? failed : null,
    onError,
    retry,
    refresh,
    overloaded:
      granted && granted.status !== "ready"
        ? { reason: granted.reason ?? "Server quá tải.", options: granted.options }
        : null,
    slow,
    onSlow,
    degraded:
      lowered && lagging && playedStep
        ? {
            label: labelOf(playedStep) ?? `${playedStep.height}p`,
            fromLabel: labelOf(from),
            step: playedStep,
            detail: granted?.code ? (granted.reason ?? LAG_CAUSE_TEXT.server) : LAG_CAUSE_TEXT[lagging.cause],
          }
        : null,
    skipped: skip?.sourceSeq === sourceSeq ? skip.cause : null,
    restoreChosen,
    dismissSkipped: () => setSkip(null),
    allowDegrade,
    setAllowDegrade,
    noLowerLevel:
      granted?.status !== "ready" || steps.length > 0
        ? null
        : audioOnly
          ? "Bạn đang chỉ nghe tiếng nên không còn gì để hạ."
          : "Server không có mức nào thấp hơn cho file này, nên khi lag bạn được nhảy tới vị trí của phòng.",
    choice,
    choose,
  };
}

// Quản lý trạng thái phát của External URL (#82): không có mức thấp hơn để hạ, nên Degrade then Skip chỉ còn Skip.
export function useExternalUrlPlayback(
  active: boolean,
  sourceSeq: number,
  target: string | null,
  degradeRef: RefObject<DegradeHandle | null>,
): ExternalUrlPlayback {
  const [failureState, setFailureState] = useState<{
    sourceSeq: number;
    target: string | null;
    attempt: number;
    failure: ExternalPlaybackFailure | null;
  } | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [skip, setSkip] = useState<{ sourceSeq: number; cause: LagCause } | null>(null);

  useEffect(() => {
    if (!active) {
      return undefined;
    }
    degradeRef.current = {
      level: 0,
      levels: 1,
      allowed: false,
      slow: false,
      moveTo: () => undefined,
      release: () => undefined,
      onSkipped: (cause) => setSkip({ sourceSeq, cause }),
    };
    return () => {
      degradeRef.current = null;
    };
  }, [active, degradeRef, sourceSeq]);

  const setFailure = useCallback(
    (failure: ExternalPlaybackFailure | null) => {
      setFailureState({ sourceSeq, target, attempt: retryAttempt, failure });
    },
    [retryAttempt, sourceSeq, target],
  );

  const retry = useCallback(() => {
    setFailureState(null);
    setRetryAttempt((n) => n + 1);
  }, []);

  const dismissSkipped = useCallback(() => setSkip(null), []);

  const failure =
    failureState &&
    failureState.sourceSeq === sourceSeq &&
    failureState.target === target &&
    failureState.attempt === retryAttempt
      ? failureState.failure
      : null;

  return {
    failure,
    setFailure,
    retryAttempt,
    retry,
    skipped: skip?.sourceSeq === sourceSeq ? skip.cause : null,
    dismissSkipped,
  };
}

// Server quá tải thì báo cả Room, trong đó có Host (quality.md mục 21); mỗi lý do báo một lần cho mỗi Source.
export function useServerOverloadReport(
  report: PlaybackSync["reportServerDegrade"],
  sourceSeq: number,
  detail: string | null,
): void {
  const reportedRef = useRef<{ sourceSeq: number; details: Set<string> }>({ sourceSeq: -1, details: new Set() });
  useEffect(() => {
    if (detail === null) {
      return;
    }
    if (reportedRef.current.sourceSeq !== sourceSeq) {
      reportedRef.current = { sourceSeq, details: new Set() };
    }
    const { details } = reportedRef.current;
    if (!details.has(detail)) {
      details.add(detail);
      void report(detail).catch(() => details.delete(detail));
    }
  }, [detail, report, sourceSeq]);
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
  degradeRef: RefObject<DegradeHandle | null>,
  externalPlayoutRef?: RefObject<ExternalPlayoutHandle | null>,
): PlaybackSync {
  const [connection, setConnection] = useState<PlaybackConnection>({ kind: "connecting" });
  const [joining, setJoining] = useState<JoiningStatus | null>({ phase: "connecting", hidden: true });
  const [clock, setClock] = useState<ClockStatus | null>(null);
  const [lastCommand, setLastCommand] = useState<LastCommand | null>(null);
  const [zone, setZone] = useState<SyncZone>("inSync");
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [awayState, setAwayState] = useState<boolean>(() => (typeof document !== "undefined" ? isAway() : false));
  const [roomPlaying, setRoomPlaying] = useState(false);
  const [mediaEnded, setMediaEnded] = useState(false);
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
  const externalFailedRef = useRef(false);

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
    const degrader = createDegradeController(CLIENT_PLAYBACK_DEGRADE);
    let selfViewerId: string | null = null;
    const followsDegrade = () =>
      followsDegradeThenSkip(
        syncPolicyRef.current,
        viewersRef.current.some((v) => v.viewerId === selfViewerId && v.fallenBack === true),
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

    // Đổi cách phát giữa chừng là thay thẻ video; seek và play() trên thẻ đã gỡ không bao giờ xong. Trả null khi bị thay.
    const onVideo = async <T>(video: HTMLVideoElement, work: Promise<T>): Promise<T | null> => {
      let settled = false;
      const done = work.finally(() => (settled = true));
      return Promise.race([
        done,
        waitFor(() => settled || videoRef.current !== video).then(() => (settled ? done : null)),
      ]);
    };

    const onYoutube = async <T>(yt: ExternalPlayoutHandle, work: Promise<T>): Promise<T | null> => {
      let settled = false;
      const done = work.finally(() => (settled = true));
      return Promise.race([
        done,
        waitFor(() => settled || externalPlayoutRef?.current !== yt || externalFailedRef.current).then(() =>
          settled ? done : null,
        ),
      ]);
    };

    const youtubePlayout = (): ExternalPlayoutHandle | null =>
      sourceSpecRef.current.source === "externalUrl" ? (externalPlayoutRef?.current ?? null) : null;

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
        const startedMs = localNowMs();
        try {
          await ping();
        } catch {
          // Mất kết nối: withAutomaticReconnect lo kết nối lại, vòng ping thử lại ở nhịp sau.
        }
        await sleep(nextPingDelayMs(samples.length, localNowMs() - startedMs));
      }
    };

    // Joining: chờ clock đủ mẫu và video có frame (với Media File / External URL), rồi nhập vào. seqBefore: vào lại mà
    // Room không có lệnh mới thì video trên máy vẫn đang theo đúng mốc, không cần seek (tránh một cú nhảy hình).
    const merge = async (hidden: boolean, seqBefore: number | null) => {
      reportState("joining");
      showPhase("clock", hidden);
      await waitFor(() => isClockReadyToJoin(samples.length));
      if (sourceSpecRef.current.source === "externalUrl") {
        const parsed = parseExternalUrlTarget(sourceSpecRef.current.target);
        if (parsed.kind === "empty" || parsed.kind === "invalid" || externalFailedRef.current) {
          drift.restart(true);
          showPhase(null, false);
          reportState(settledState());
          return;
        }
        if (parsed.kind === "youtube") {
          showPhase("loading", false);
          await waitFor(
            () =>
              Boolean(externalPlayoutRef?.current?.ready()) ||
              externalFailedRef.current ||
              sourceSpecRef.current.source !== "externalUrl",
          );
          const yt = externalPlayoutRef?.current ?? null;
          if (stopped || !yt || externalFailedRef.current || sourceSpecRef.current.source !== "externalUrl") {
            showPhase(null, false);
            return;
          }
          if (seqBefore !== seqRef.current) {
            const wasColdCued = yt.isColdCued();
            yt.setRate(1);
            const joining = runJoin(yt.target, commandClock, {
              room: () => ({ anchor: anchorRef.current!, seq: seqRef.current }),
              videoPlaying: () => yt.target.advancing(),
              seekLeadMs: YOUTUBE_INITIAL_SEEK_LEAD_MS,
              onPhase: (phase) => externalPlayoutRef?.current === yt && showPhase(phase, false),
            });
            await onYoutube(yt, joining).catch(() => undefined);
            yt.markSeekSettling(commandClock.serverNowMs(), wasColdCued);
            if (externalPlayoutRef?.current !== yt && !stopped && sourceSpecRef.current.source === "externalUrl") {
              await merge(false, null);
              return;
            }
          }
          drift.restart(true);
          showPhase(null, false);
          reportState(settledState());
          return;
        }
      } else if (sourceSpecRef.current.source !== "mediaFile") {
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
      await waitFor(
        () =>
          (videoRef.current?.readyState ?? 0) >= VIDEO_HAS_FRAME ||
          externalFailedRef.current ||
          (sourceSpecRef.current.source !== "mediaFile" && sourceSpecRef.current.source !== "externalUrl"),
      );
      const video = videoRef.current;
      if (stopped || !video || externalFailedRef.current) {
        showPhase(null, false);
        return;
      }
      if (seqBefore !== seqRef.current) {
        const joining = runJoin(videoTarget(video, setSoundBlocked), commandClock, {
          room: () => ({ anchor: anchorRef.current!, seq: seqRef.current }),
          videoPlaying: () => !video.paused,
          seekLeadMs: JOIN_SEEK_LEAD_MS,
          // Thẻ video đã bị thay thì lượt này coi như bỏ, không được ghi đè lượt mới.
          onPhase: (phase) => videoRef.current === video && showPhase(phase, hidden),
        });
        await onVideo(video, joining).catch(() => undefined);
        if (videoRef.current !== video && !stopped) {
          await merge(hidden, null);
          return;
        }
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
      const yt = youtubePlayout();
      if (yt?.hasActiveMedia()) {
        if (mergingRef.current) {
          return;
        }
        const leadMs = yt.seekLeadMs();
        const wasColdCued = yt.isColdCued();
        const plan = planCommand(previous, command, leadMs, yt.target.advancing());
        if (command.kind === "seek") {
          drift.recoverFromSeek(command.anchor.atServerMs);
        }
        busy = true;
        yt.setRate(1);
        const outcome = await onYoutube(
          yt,
          runCommand(plan, yt.target, commandClock, leadMs, () => seqRef.current === command.seq),
        )
          .catch(() => null)
          .finally(() => {
            busy = false;
          });
        yt.markSeekSettling(commandClock.serverNowMs(), command.kind === "play" && wasColdCued);
        drift.restart(command.anchor.playing);
        if (outcome && !("superseded" in outcome)) {
          setLastCommand({
            kind: command.kind,
            issuedBy: command.issuedBy === WAIT_FOR_ALL_ISSUER ? "Wait for All (tự động)" : command.issuedBy,
            leadMs: command.leadMs,
            ...outcome,
          });
        }
        return;
      }
      const video = videoRef.current;
      if (mergingRef.current || !video?.currentSrc) {
        return;
      }
      // Lead của preroll học từ các lần seek trước (client-playback-sync.md câu hỏi mở 7).
      const leadMs = drift.seekLeadMs();
      const plan = planCommand(previous, command, leadMs, !video.paused);
      if (command.kind === "seek") {
        drift.recoverFromSeek(command.anchor.atServerMs);
      }
      busy = true;
      video.playbackRate = 1;
      const outcome = await onVideo(
        video,
        runCommand(
          plan,
          videoTarget(video, setSoundBlocked),
          commandClock,
          leadMs,
          () => seqRef.current === command.seq,
        ),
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
    const join = async (seqBefore: number | null = null) => {
      const room = await hub.invoke<RoomSnapshot>(roomHub.joinRoom, inviteCode, displayName, viewerToken);
      if (room.viewerToken !== viewerToken || !viewerToken) {
        viewerToken = room.viewerToken;
        saveViewerIdentity(room.viewerToken, displayName);
      }
      anchorRef.current = room.anchor;
      seqRef.current = room.seq;
      // Vào lại mà Room không có lệnh mới thì merge không seek, video tự nạp nối tiếp.
      if (seqBefore !== room.seq) {
        playerRef.current?.prepare({
          positionMs: positionAtMs(room.anchor, commandClock.serverNowMs()),
          seq: room.seq,
        });
      }
      selfViewerId = room.viewerId;
      sourceSpecRef.current = room.sourceSpec;
      syncPolicyRef.current = room.syncPolicy;
      drift.setConfig(driftCorrectionFor(room.syncPolicy));
      drift.setZones(
        room.sourceSpec.source === "externalUrl" && parseExternalUrlTarget(room.sourceSpec.target).kind === "youtube"
          ? YOUTUBE_PLAYBACK_ZONES
          : CLIENT_PLAYBACK_ZONES,
      );
      joined = true;
      if (!stopped) {
        setConnection({ kind: "joined", room });
        setRoomPlaying(room.anchor.playing);
        setMediaEnded(Boolean(room.mediaEnded));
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

    const syncVisibilityChange = (returningCheck: boolean) => {
      const away = isAway();
      if (away !== wasAway) {
        const returningFromAway = wasAway && !away;
        wasAway = away;
        // Xoá cửa sổ mẫu cũ để không trộn timestamp rVFC (tab hiện / PiP) với currentTime nền (Away).
        drift.restart(false);
        youtubePlayout()?.resetDriftWindow();
        if (!stopped) {
          setAwayState(away);
        }
        if (returningCheck && returningFromAway && joined && anchorRef.current?.playing && !mergingRef.current) {
          const yt = youtubePlayout();
          const video = videoRef.current;
          const posMs = yt?.hasActiveMedia() ? yt.positionMs() : video ? video.currentTime * 1000 : 0;
          const paused = yt?.hasActiveMedia() ? yt.isPaused() : Boolean(video?.paused);
          const errMs = Math.abs(playheadErrorMs(posMs, commandClock.serverNowMs(), anchorRef.current));
          if (paused || errMs > YOUTUBE_SEEK_THRESHOLD_MS) {
            void requestMerge(false);
            return true;
          }
        }
      }
      return false;
    };
    const reportVisibility = () => {
      if (syncVisibilityChange(true)) {
        return;
      }
      if (!mergingRef.current) {
        reportState(settledState());
      }
    };
    onVisibilityChangeRef.current = reportVisibility;

    // Sửa lệch lớn: seek tới vị trí Room tại lúc seek dự kiến xong (lead học dần, client-playback-sync.md).
    const correctionSeek = async (video: HTMLVideoElement, detail = "nhảy tới vị trí chung") => {
      busy = true;
      video.playbackRate = 1;
      const anchor = anchorRef.current!;
      const targetMs = positionAtMs(anchor, commandClock.serverNowMs() + drift.seekLeadMs());
      await onVideo(video, videoTarget(video, setSoundBlocked).seekTo(targetMs));
      busy = false;
      drift.restart(true);
      if (joined && followsDegrade()) {
        void hub.invoke(roomHub.reportSkip, detail).catch(() => undefined);
      }
    };

    const correctionSeekYouTube = async (yt: ExternalPlayoutHandle, detail = "nhảy tới vị trí chung") => {
      const anchor = anchorRef.current;
      if (!anchor) {
        return;
      }
      busy = true;
      yt.setRate(1);
      const targetMs = positionAtMs(anchor, commandClock.serverNowMs() + yt.seekLeadMs());
      await onYoutube(yt, yt.target.seekTo(targetMs));
      yt.markSeekSettling(commandClock.serverNowMs(), false);
      busy = false;
      drift.restart(true);
      if (joined && followsDegrade()) {
        void hub.invoke(roomHub.reportSkip, detail).catch(() => undefined);
      }
    };

    // Degrade then Skip (#11): hạ, lên hay nhảy chỉ đụng tới trình phát của máy này, không bao giờ gửi lệnh cho Room.
    const runDegrade = (
      atMs: number,
      playing: boolean,
      ended: boolean,
      starved: boolean,
      seekOnSkip: (detail: string) => void,
    ) => {
      const handle = degradeRef.current;
      if (!handle || !joined) {
        return;
      }
      if (!followsDegrade()) {
        degrader.reset();
        handle.release();
        return;
      }
      const step = degrader.tick({
        atMs,
        watching: playing && !ended,
        joining: mergingRef.current,
        zone: currentZone,
        starved,
        level: handle.level,
        levels: handle.levels,
      });
      if (step.action === "none") {
        return;
      }
      const cause: LagCause = handle.slow ? "server" : step.starved ? "network" : "device";
      if (step.action !== "skip") {
        handle.moveTo(step.level, step.action === "upgrade" ? null : cause);
        return;
      }
      handle.onSkipped(cause);
      if (!busy) {
        seekOnSkip(
          !handle.allowed
            ? sourceSpecRef.current.source === "externalUrl"
              ? "External URL chỉ còn Skip"
              : "không cho tạm hạ khi lag"
            : handle.level > 0
              ? "đã ở mức thấp nhất mà vẫn lag"
              : "không có mức thấp hơn để tạm hạ",
        );
      }
    };
    skipToRoomRef.current = () => {
      const yt = youtubePlayout();
      if (yt?.hasActiveMedia() && anchorRef.current) {
        if (anchorRef.current.playing && yt.isPaused()) {
          void requestMerge(false);
        } else if (!busy) {
          void correctionSeekYouTube(yt);
        }
        return;
      }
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
    let lastYtTelemetryMs = 0;
    const ticker = startDriftTicker(
      () => {
        const anchor = anchorRef.current;
        if (!anchor || stopped) {
          return;
        }
        if (syncVisibilityChange(true)) {
          return;
        }
        const effectiveAway = isAway() || breakSteppedAwayRef.current;
        const nowMs = commandClock.serverNowMs();
        const yt = youtubePlayout();
        if (yt?.hasActiveMedia()) {
          const ytReady = yt.ready();
          const ytPaused = yt.isPaused();
          const ytEnded = yt.isEnded();
          const ytBuffering = yt.isBuffering();
          const posMs = yt.positionMs();
          const activePlayback = joined && !mergingRef.current && !busy && ytReady && !externalFailedRef.current;
          const playingFrame = activePlayback && anchor.playing && !ytPaused && !ytBuffering && !ytEnded;
          if (playingFrame) {
            if (nowMs - lastYtTelemetryMs >= YOUTUBE_SAMPLE_INTERVAL_MS - 10) {
              lastYtTelemetryMs = nowMs;
              batcherRef.current.offer({ mediaTimeMs: posMs, presentedAtMs: nowMs });
            }
            drift.audioSample({ positionMs: posMs, atMs: nowMs, anchor, measuring: true });
            const ytAction = yt.sampleDrift({
              atServerMs: nowMs,
              anchor,
              policy: syncPolicyRef.current,
              measuring: true,
            });
            if (ytAction.kind === "rate") {
              yt.setRate(ytAction.rate);
            } else if (ytAction.kind === "seek" && !busy) {
              void correctionSeekYouTube(yt);
            }
          } else if (syncPolicyRef.current === "free" && yt.rate() !== 1) {
            yt.setRate(1);
          }

          currentZone = drift.tick({
            atMs: nowMs,
            anchor,
            measuring: activePlayback && !effectiveAway,
            videoStopped: ytPaused || ytBuffering,
            positionMs: posMs,
            buffered: !ytBuffering && ytReady,
          });
          setZone(currentZone);
          runDegrade(nowMs, anchor.playing && !effectiveAway, ytEnded, ytBuffering, (detail) => {
            void correctionSeekYouTube(yt, detail);
          });
          if (
            currentZone === "lagging" &&
            syncPolicyRef.current !== "free" &&
            activePlayback &&
            !effectiveAway &&
            anchor.playing &&
            ytPaused &&
            !ytEnded
          ) {
            void requestMerge(false);
            return;
          }
          if (!mergingRef.current) {
            reportState(settledState());
          }
          return;
        }

        const video = videoRef.current;
        if (!video) {
          return;
        }
        const activePlayback = joined && !mergingRef.current && !busy && Boolean(video.currentSrc);
        // Tab ẩn hoặc Đi luôn: Worker giữ Drift Correction theo currentTime để khi quay lại âm thanh vẫn đúng vị trí
        // (sync-policy.md mục 14, 23). Chỉ âm thanh thì không bao giờ có rVFC.
        const noFrames = effectiveAway || video.videoWidth === 0;
        if (
          noFrames &&
          activePlayback &&
          anchor.playing &&
          !video.paused &&
          video.readyState >= VIDEO_HAS_FUTURE_DATA
        ) {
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
        runDegrade(
          nowMs,
          anchor.playing && !effectiveAway,
          video.ended,
          video.readyState < VIDEO_HAS_FUTURE_DATA,
          (detail) => {
            void correctionSeek(video, detail);
          },
        );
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
      if (nextConfig.method === "off") {
        if (videoRef.current && videoRef.current.playbackRate !== 1) {
          videoRef.current.playbackRate = 1;
        }
        youtubePlayout()?.setRate(1);
      }
      if (!followsDegrade()) {
        degrader.reset();
        degradeRef.current?.release();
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
      externalFailedRef.current = false;
      lastVariantKeyRef.current = null;
      degrader.reset();
      drift.setZones(
        change.source.source === "externalUrl" && parseExternalUrlTarget(change.source.target).kind === "youtube"
          ? YOUTUBE_PLAYBACK_ZONES
          : CLIENT_PLAYBACK_ZONES,
      );
      if (!stopped) {
        setRoomPlaying(change.anchor.playing);
        setMediaEnded(false);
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
    hub.on(roomHub.mediaEndedChanged, (next: MediaEndedState) => {
      anchorRef.current = next.anchor;
      seqRef.current = next.seq;
      if (!stopped) {
        setRoomPlaying(next.anchor.playing);
        setMediaEnded(next.ended);
      }
      drift.restart(next.anchor.playing);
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
        await join(seqBefore);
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
          const raw = error instanceof Error ? error.message : String(error);
          const message = raw.includes("room_expired") ? "Room đã hết hạn." : raw;
          setConnection({ kind: "error", message });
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
  }, [inviteCode, degradeRef, displayName, enabled, externalPlayoutRef, playerRef, videoRef, rejoinSeq]);

  useEffect(() => () => stopSamplerRef.current?.(), []);

  const enableSound = useCallback(() => {
    // Phím Win, Shift, Esc... cũng bắn keydown nhưng trình duyệt không tính là thao tác.
    if (!navigator.userActivation.hasBeenActive) {
      return;
    }
    if (externalPlayoutRef?.current?.hasActiveMedia()) {
      setSoundBlocked(externalPlayoutRef.current.enableSound());
      return;
    }
    if (!videoRef.current) {
      return;
    }
    restoreSound(videoRef.current)
      .then(setSoundBlocked)
      .catch(() => undefined);
  }, [externalPlayoutRef, videoRef]);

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
  const reportMediaEnded = useCallback(() => {
    void hubRef.current?.invoke(roomHub.reportMediaEnded).catch(() => undefined);
  }, []);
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
  const startServerStream = useCallback((request?: ServerStreamLayerRequest) => {
    if (!hubRef.current) {
      return Promise.reject(new Error("Chưa kết nối tới Room."));
    }
    return hubRef.current.invoke<ServerStreamOffer>(roomHub.startServerStream, request ?? null);
  }, []);
  const sendSdpAnswer = useCallback((answer: ServerStreamAnswer) => {
    if (!hubRef.current) {
      return Promise.reject(new Error("Chưa kết nối tới Room."));
    }
    return hubRef.current.invoke(roomHub.sendSdpAnswer, answer);
  }, []);
  const setServerStreamLayer = useCallback((request: ServerStreamLayerRequest) => {
    if (!hubRef.current) {
      return Promise.reject(new Error("Chưa kết nối tới Room."));
    }
    return hubRef.current.invoke<{ layerId: string }>(roomHub.setServerStreamLayer, request).then((r) => r.layerId);
  }, []);
  const stopServerStream = useCallback(
    () => hubRef.current?.invoke(roomHub.stopServerStream) ?? Promise.resolve(),
    [],
  );
  const reportServerStreamFloor = useCallback(
    (floorMs: number) => hubRef.current?.invoke(roomHub.reportServerStreamFloor, floorMs) ?? Promise.resolve(),
    [],
  );
  const getServerStreamTarget = useCallback(
    () => hubRef.current?.invoke<number>(roomHub.getServerStreamTarget) ?? Promise.resolve(0),
    [],
  );
  const onServerStreamTarget = useCallback((listener: (targetMs: number) => void) => {
    const hub = hubRef.current;
    if (!hub) {
      return () => undefined;
    }
    const handler = (targetMs: number) => listener(targetMs);
    hub.on(roomHub.serverStreamTargetChanged, handler);
    return () => {
      hub.off(roomHub.serverStreamTargetChanged, handler);
    };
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
  const reportSoundBlocked = useCallback((blocked: boolean) => setSoundBlocked(blocked), []);
  const onExternalReady = useCallback(() => {
    externalFailedRef.current = false;
    if (!mergingRef.current) {
      requestMergeRef.current?.(false);
    }
  }, []);
  const setExternalFailed = useCallback((failed: boolean) => {
    externalFailedRef.current = failed;
  }, []);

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
    mediaEnded: ready ? mediaEnded : false,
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
    reportMediaEnded,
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
    startServerStream,
    sendSdpAnswer,
    setServerStreamLayer,
    stopServerStream,
    reportServerStreamFloor,
    getServerStreamTarget,
    onServerStreamTarget,
    soundBlocked,
    enableSound,
    reportSoundBlocked,
    reportVariant,
    forceRun,
    withdrawFromWait,
    changeWaitTimeout,
    rotateInviteLink,
    serverNowMs,
    onVideoLoaded,
    onExternalReady,
    setExternalFailed,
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

// Thanh tua chạy theo vị trí của Room. Trong lúc kéo chỉ đổi số trên thanh; thả tay mới gửi lệnh Seek cho cả phòng.
export function useSeekBar(
  roomPositionMs: () => number,
  durationMs: number,
  onSeek: (positionMs: number) => void,
): { shownMs: number; preview: (positionMs: number) => void; commit: (positionMs: number) => void } {
  const [draftMs, setDraftMs] = useState<number | null>(null);
  const holdRef = useRef<SeekHold | null>(null);
  const sample = useCallback(() => {
    const positionMs = roomPositionMs();
    if (isSeekHeld(holdRef.current, positionMs, performance.now())) {
      return holdRef.current.positionMs;
    }
    holdRef.current = null;
    return clampPosition(positionMs, durationMs);
  }, [durationMs, roomPositionMs]);
  const roomMs = useCountdown(true, sample);

  const commit = useCallback(
    (positionMs: number) => {
      holdRef.current = { positionMs, startedAtMs: performance.now() };
      setDraftMs(null);
      onSeek(positionMs);
    },
    [onSeek],
  );
  return { shownMs: draftMs ?? roomMs, preview: setDraftMs, commit };
}

export function useVolume(): { volume: number; setVolume: (volume: number) => void; toggleMute: () => void } {
  const [volume, setVolumeState] = useState(() => loadVolume());
  const audibleRef = useRef(volume > 0 ? volume : 1);
  const setVolume = useCallback((next: number) => {
    if (next > 0) {
      audibleRef.current = next;
    }
    setVolumeState(next);
    saveVolume(next);
  }, []);
  const toggleMute = useCallback(() => setVolume(volume > 0 ? 0 : audibleRef.current), [setVolume, volume]);
  return { volume, setVolume, toggleMute };
}

// Đưa cả trang lên toàn màn hình chứ không riêng thẻ video, để toast và banner của Room vẫn hiện trên phim.
export function useFullscreen(): { fullscreen: boolean; toggleFullscreen: () => void } {
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === document.documentElement);
    document.addEventListener("fullscreenchange", update);
    return () => {
      document.removeEventListener("fullscreenchange", update);
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, []);
  // Trang phía sau vẫn dài hơn màn hình: giấu thanh cuộn của nó khi khung phim đang phủ lên.
  useEffect(() => {
    if (!fullscreen) {
      return undefined;
    }
    const { style } = document.documentElement;
    const previous = style.overflow;
    style.overflow = "hidden";
    return () => {
      style.overflow = previous;
    };
  }, [fullscreen]);
  const toggleFullscreen = useCallback(() => {
    const change = document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen();
    void change.catch(() => undefined);
  }, []);
  return { fullscreen, toggleFullscreen };
}

// Lựa chọn UX: đủ lâu để tìm nút, đủ ngắn để không che phim.
const CONTROLS_IDLE_MS = 3_000;

// Ẩn thanh điều khiển khi chuột và bàn phím đứng yên; con trỏ còn nằm trên thanh (đang định bấm) thì giữ.
export function useIdleHidden(active: boolean, controlsRef: RefObject<HTMLElement | null>): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout>;
    let pointer = "";
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => (controlsRef.current?.matches(":hover") ? arm() : setIdle(true)), CONTROLS_IDLE_MS);
    };
    const wake = () => {
      setIdle(false);
      arm();
    };
    const onPointerMove = (event: PointerEvent) => {
      // Chrome tự bắn pointermove khi trang vẽ lại dưới con trỏ đang đứng yên.
      const position = `${event.screenX},${event.screenY}`;
      if (position !== pointer) {
        pointer = position;
        wake();
      }
    };
    arm();
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerdown", wake);
    document.addEventListener("keydown", wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerdown", wake);
      document.removeEventListener("keydown", wake);
      setIdle(false);
    };
  }, [active, controlsRef]);
  return active && idle;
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

// Nạp thông tin instance, Skew hiện tại của Room và danh sách library cho dòng "Dự báo cho Room này".
export function useRoomForecastContext(
  roomId: string | null,
  isHost: boolean,
  sourceSeq: number,
  viewerCount: number,
  ceilingKey = "",
): {
  overview: InstanceOverview | null;
  skewSummary: RoomSkewSummary | null;
  library: readonly LibraryEntry[];
} {
  const [overview, setOverview] = useState<InstanceOverview | null>(null);
  const [skewSummary, setSkewSummary] = useState<RoomSkewSummary | null>(null);
  const [library, setLibrary] = useState<readonly LibraryEntry[]>([]);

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
          const found = await fetchLibrary(session.token).catch(() => null);
          if (!cancelled && found) {
            setLibrary(found.entries);
          }
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [roomId, isHost, sourceSeq, viewerCount, ceilingKey]);

  return { overview, skewSummary, library };
}
