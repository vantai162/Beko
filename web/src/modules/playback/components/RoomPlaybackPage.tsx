import { Alert, Button, Card, Flex, Form, Input, Layout, Space, Tag, Typography, theme } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useParams } from "react-router";
import { loadSavedViewerIdentity, saveViewerIdentity } from "~/lib/adminAuth";
import {
  EXTERNAL_URL_LOCKED_AUDIO_ONLY_REASON,
  EXTERNAL_URL_LOCKED_LOWEST_REASON,
  type PlaybackVariant,
} from "~/lib/away/away";
import { parseExternalUrlTarget } from "~/lib/external/externalUrl";
import { isPlayedTrack, tracksFromMediaAnalysis } from "~/lib/playback/analysisTracks";
import { isSameStep } from "~/lib/playback/degradeSteps";
import { useMeasuredBitrate } from "~/lib/playback/measuredBitrate";
import type { MediaPlayer } from "~/lib/playback/mediaPlayer";
import { playbackRequestFor, type PlaybackChoice, type PlayedTrack } from "~/lib/playback/playbackRequest";
import { buildSourceAndPlayingModel } from "~/lib/playback/sourceAndPlaying";
import {
  chooseTrackIndexByLanguage,
  loadViewerPreferences,
  saveViewerPreferences,
  type ViewerPreferences,
} from "~/lib/playback/viewerPreferences";
import { buildViewerQualityReport } from "~/lib/playback/viewerQuality";
import { DELIVERY_MODE_LABELS, SOURCE_LABELS, isLiveSourceKind } from "~/lib/source/sourceRules";
import { canControlPlayback, canForceRun } from "~/lib/sync/waitForAll";
import { BreakRequestBanner } from "~/modules/playback/components/BreakRequestBanner";
import { ClaimHostModal } from "~/modules/playback/components/ClaimHostModal";
import { ClockStatusCard } from "~/modules/playback/components/ClockStatusCard";
import { DegradeSetting } from "~/modules/playback/components/DegradeSetting";
import { ExternalUrlPlayer } from "~/modules/playback/components/ExternalUrlPlayer";
import { FilmEndedBanner } from "~/modules/playback/components/FilmEndedBanner";
import { HostGraceBanner } from "~/modules/playback/components/HostGraceBanner";
import { InviteLinkCard } from "~/modules/playback/components/InviteLinkCard";
import { JoiningNotice } from "~/modules/playback/components/JoiningNotice";
import { LagNotice } from "~/modules/playback/components/LagNotice";
import { MediaFileVideo } from "~/modules/playback/components/MediaFileVideo";
import { OverloadedNotice } from "~/modules/playback/components/OverloadedNotice";
import { PlaybackControls } from "~/modules/playback/components/PlaybackControls";
import { AudioSubtitleSelect } from "~/modules/playback/components/AudioSubtitleSelect";
import { QualitySelect } from "~/modules/playback/components/QualitySelect";
import { RoomForecastCard } from "~/modules/playback/components/RoomForecastCard";
import { RoomNoticeBar } from "~/modules/playback/components/RoomNoticeBar";
import { RoomSettingsCard } from "~/modules/playback/components/RoomSettingsCard";
import { RoomSourceCard } from "~/modules/playback/components/RoomSourceCard";
import { RoomViewersCard } from "~/modules/playback/components/RoomViewersCard";
import { SoundBlockedNotice } from "~/modules/playback/components/SoundBlockedNotice";
import { SourceAndPlayingCard } from "~/modules/playback/components/SourceAndPlayingCard";
import { ViewerPreferencesCard } from "~/modules/playback/components/ViewerPreferencesCard";
import { ViewerCapabilityCard } from "~/modules/playback/components/ViewerCapabilityCard";
import { WaitBanner } from "~/modules/playback/components/WaitBanner";
import {
  useBreakCountdown,
  useDeviceBaselineProbe,
  useExternalUrlPlayback,
  useFullscreen,
  useHostGraceCountdown,
  useIdleHidden,
  useLiveDelaySeconds,
  useMediaFilePlayback,
  usePlaybackSync,
  useRoomForecastContext,
  useRoomInviteLookup,
  useRoomNoticeToast,
  useServerOverloadReport,
  useVolume,
  useWaitCountdown,
} from "~/modules/playback/playback.hooks";
import type { DegradeHandle, ExternalPlayoutHandle, VideoMetadata } from "~/modules/playback/playback.types";
import { formatQualityCeilingSummary, jumpToLiveAccess } from "~/lib/roomSettings";
import { buildPerViewerForecast } from "~/lib/scenarios/forecast";
import { AwayReturnBreadcrumb } from "~/modules/player/components/AwayReturnBreadcrumb";
import { AwaySettingsCard } from "~/modules/player/components/AwaySettingsCard";
import { useRoomAwayController, useViewerCapabilities } from "~/modules/player/player.hooks";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";
import { tabularNums } from "~/shared/theme/tokens";

const AUTO_PLAYBACK_CHOICE: PlaybackChoice = { kind: "auto" };
const FILL_COLUMN: CSSProperties = { flex: "1 1 0", minHeight: 0, display: "flex", flexDirection: "column" };

export function RoomPlaybackPage() {
  const { inviteCode: routeInviteCode = "" } = useParams();
  const [joinInviteCode] = useState(routeInviteCode);
  const [displayedInviteCode, setDisplayedInviteCode] = useState(routeInviteCode);
  const [savedIdentity] = useState(() => loadSavedViewerIdentity());
  const [confirmedDisplayName, setConfirmedDisplayName] = useState<string | null>(() =>
    savedIdentity.viewerToken && savedIdentity.displayName ? savedIdentity.displayName : null,
  );
  const [draftName, setDraftName] = useState(() => savedIdentity.displayName ?? "");
  const [claimHostOpen, setClaimHostOpen] = useState(false);
  const [viewerPreferences, setViewerPreferences] = useState<ViewerPreferences>(() => loadViewerPreferences());
  const [userChoiceState, setUserChoiceState] = useState<{ sourceSeq: number | null; choice: PlaybackChoice }>({
    sourceSeq: null,
    choice: viewerPreferences.quality ?? AUTO_PLAYBACK_CHOICE,
  });

  const inviteLookup = useRoomInviteLookup(joinInviteCode);
  const baselineProbe = useDeviceBaselineProbe();
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<MediaPlayer>(null);
  const degradeRef = useRef<DegradeHandle>(null);
  const externalPlayoutRef = useRef<ExternalPlayoutHandle>(null);
  const sourceCardRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const awaySettingsRef = useRef<HTMLDivElement>(null);
  const awaySavedChoiceRef = useRef<{ sourceSeq: number; choice: PlaybackChoice } | null>(null);
  const [youtubeDuration, setYoutubeDuration] = useState<{ sourceKey: string; durationMs: number } | null>(null);
  const [videoMeta, setVideoMeta] = useState<(VideoMetadata & { sourceKey: string }) | null>(null);
  const { volume, setVolume, toggleMute } = useVolume();
  const { fullscreen, toggleFullscreen } = useFullscreen();
  const { token } = theme.useToken();
  const canJoin = inviteLookup.kind === "valid" && baselineProbe.kind === "ready" && confirmedDisplayName !== null;
  const sync = usePlaybackSync(
    joinInviteCode,
    confirmedDisplayName,
    canJoin,
    videoRef,
    playerRef,
    degradeRef,
    externalPlayoutRef,
  );

  const externalKind =
    sync.sourceSpec.source === "externalUrl" ? parseExternalUrlTarget(sync.sourceSpec.target).kind : null;
  const isYouTube = externalKind === "youtube";
  // Phòng đang dừng thì giữ nút Play trên màn hình. YouTube: chuột trên iframe không báo về trang nên ẩn rồi khó gọi lại.
  const controlsHidden = useIdleHidden(fullscreen && sync.roomPlaying && !isYouTube, controlsRef);
  const { roomTarget } = sync;
  const roomPositionMs = useCallback(() => roomTarget().positionMs, [roomTarget]);

  const currentSourceKey = `${sync.sourceSpec.source}:${sync.sourceSpec.target ?? ""}`;
  const activeVideoDims = useMemo(
    () => (videoMeta?.sourceKey === currentSourceKey ? { width: videoMeta.width, height: videoMeta.height } : null),
    [currentSourceKey, videoMeta],
  );

  const selfViewerId = sync.connection.kind === "joined" ? sync.connection.room.viewerId : null;
  const isHost = sync.connection.kind === "joined" && sync.connection.room.isHost;
  const roomId = sync.connection.kind === "joined" ? sync.connection.room.roomId : null;
  const ceilingKey = formatQualityCeilingSummary(sync.qualityCeiling);
  const forecastCtx = useRoomForecastContext(roomId, isHost, sync.sourceSeq, sync.viewers.length, ceilingKey);
  const audienceForecast = useMemo(
    () =>
      buildPerViewerForecast({
        source: sync.sourceSpec.source,
        deliveryMode: sync.sourceSpec.deliveryMode,
        playoutPriority: sync.sourceSpec.playoutPriority,
        mediaSummary: sync.sourceSpec.media,
        overview: forecastCtx.overview,
        viewers: sync.viewers,
        viewerCapabilities: sync.viewerCapabilities,
        sourceSeq: sync.sourceSeq,
        skewSummary: forecastCtx.skewSummary,
      }),
    [
      forecastCtx.overview,
      forecastCtx.skewSummary,
      sync.sourceSeq,
      sync.sourceSpec.deliveryMode,
      sync.sourceSpec.media,
      sync.sourceSpec.playoutPriority,
      sync.sourceSpec.source,
      sync.viewerCapabilities,
      sync.viewers,
    ],
  );

  // Track của Source đang mở (#105), từ Media Analysis của server.
  const sourceTracks = useMemo(
    () =>
      sync.sourceSpec.source === "mediaFile" && sync.sourceSpec.media
        ? tracksFromMediaAnalysis(sync.sourceSpec.media)
        : [],
    [sync.sourceSpec.media, sync.sourceSpec.source],
  );
  // Dò đúng cách sẽ phát: MP4/WebM phát thẳng bằng <video src>, file phải Remux thì hook tự dò theo MSE.
  const trackCapabilities = useViewerCapabilities(sourceTracks, {
    serverHasGpu: forecastCtx.overview?.hasGpu ?? false,
  });
  const playedTracks = useMemo(() => trackCapabilities.tracks.filter(isPlayedTrack), [trackCapabilities.tracks]);
  const joinedSnapshot = sync.connection.kind === "joined" ? sync.connection.room : null;
  const preferredAudioTrackIndex = useMemo(
    () => chooseTrackIndexByLanguage(sync.sourceSpec.media?.audio ?? [], viewerPreferences.audioLanguages),
    [sync.sourceSpec.media?.audio, viewerPreferences.audioLanguages],
  );
  const isMediaFile = sync.sourceSpec.source === "mediaFile";
  // Dò xong mới xin phát: track của Source mới chưa có kết quả thì kết quả cũ còn nằm trong state.
  const probed = !trackCapabilities.pending && trackCapabilities.tracks.length === sourceTracks.length;
  const playbackRequest = useMemo(() => {
    const played = (id: string): PlayedTrack | null => {
      const probe = sourceTracks.find((t) => t.id === id)?.probe;
      const method = playedTracks.find((t) => t.id === id)?.method;
      return probe && method ? { probe, method } : null;
    };
    const video = played("video");
    const preferredAudio =
      preferredAudioTrackIndex >= 0
        ? (played(`audio-${preferredAudioTrackIndex}`) ?? played("audio-0"))
        : played("audio-0");
    return probed && video && sync.sourceSpec.media
      ? playbackRequestFor(sync.sourceSpec.media, video, preferredAudio)
      : null;
  }, [playedTracks, preferredAudioTrackIndex, probed, sourceTracks, sync.sourceSpec.media]);
  const sourceHeight = sync.sourceSpec.media?.video?.height ?? 0;
  const playback = useMediaFilePlayback(
    sync.openPlayback,
    joinedSnapshot && isMediaFile && sync.sourceSpec.target && playbackRequest
      ? {
          room: joinedSnapshot,
          sourceSeq: sync.sourceSeq,
          playback: playbackRequest,
          ceilingKey,
          sourceHeight,
          audioTrackIndex: Math.max(0, preferredAudioTrackIndex),
        }
      : null,
    degradeRef,
  );
  const externalPlayback = useExternalUrlPlayback(
    sync.sourceSpec.source === "externalUrl",
    sync.sourceSeq,
    sync.sourceSpec.target,
    degradeRef,
  );
  const playerEvents = useMemo(
    () => ({
      start: sync.roomTarget,
      onOutOfWindow: sync.skipToRoom,
      onError: playback.onError,
      onSlow: playback.onSlow,
    }),
    [playback.onError, playback.onSlow, sync.roomTarget, sync.skipToRoom],
  );
  const granted = playback.grant && playback.grant.status !== "unavailable" ? playback.grant : null;
  const mediaUrl = granted?.url ?? null;
  const measuredBitrate = useMeasuredBitrate(mediaUrl);
  const sourceAndPlaying = useMemo(
    () =>
      buildSourceAndPlayingModel({
        sourceSpec: sync.sourceSpec,
        sourceSeq: sync.sourceSeq,
        playing: granted
          ? {
              method: granted.method,
              step:
                granted.videoHeight === null ? null : { height: granted.videoHeight, maxFps: granted.videoMaxFps ?? 0 },
              options: granted.options,
              chosen: playback.choice.kind === "variant" && granted.status === "ready",
              degradedFrom: playback.degraded?.fromLabel ?? null,
              reason:
                playback.degraded?.detail ??
                (playback.choice.kind === "fallback" ? playback.choice.reason : granted.reason),
              measuredBitrate,
            }
          : null,
        videoDims: activeVideoDims,
        reasons: [
          ...trackCapabilities.tracks.filter((t) => t.degraded).map((t) => t.reason),
          ...(playback.degraded ? [playback.degraded.detail] : []),
        ],
      }),
    [
      activeVideoDims,
      granted,
      measuredBitrate,
      playback.choice,
      playback.degraded,
      sync.sourceSeq,
      sync.sourceSpec,
      trackCapabilities.tracks,
    ],
  );
  const lagDetail = playback.degraded?.detail ?? null;
  const lagFromLabel = playback.degraded?.fromLabel ?? null;
  const playing = useMemo(
    () =>
      granted?.url
        ? {
            method: granted.method,
            label:
              granted.videoHeight === null
                ? null
                : (granted.options.find((o) =>
                    isSameStep(o, { height: granted.videoHeight!, maxFps: granted.videoMaxFps ?? 0 }),
                  )?.label ?? `${granted.videoHeight}p`),
            chosen: playback.choice.kind === "variant" && granted.status === "ready",
            detail: lagDetail ?? (playback.choice.kind === "fallback" ? playback.choice.reason : granted.reason),
            laggedFrom: lagDetail === null ? null : { label: lagFromLabel },
          }
        : null,
    [granted, lagDetail, lagFromLabel, playback.choice],
  );
  const hasAudio = (sync.sourceSpec.media?.audio.length ?? 0) > 0;
  const isExternalUrl = sync.sourceSpec.source === "externalUrl";
  const sourceVideo = sync.sourceSpec.media?.video ?? null;
  const sourceFpsRaw = sync.sourceSpec.media?.fps?.trueFps || sync.sourceSpec.media?.fps?.claimedFps || 0;
  const baseFps = sourceFpsRaw > 0 ? Math.round(sourceFpsRaw * 1000) / 1000 : 24;
  const baseHeight = sourceVideo?.height ?? activeVideoDims?.height ?? 720;
  const baseWidth = sourceVideo?.width ?? activeVideoDims?.width ?? Math.round((baseHeight * 16) / 9);
  const originalVariant = useMemo<PlaybackVariant>(
    () => ({
      id: "original",
      label: sourceVideo ? `${sourceVideo.height}p · ${baseFps} fps · Original` : "Original",
      width: baseWidth,
      height: baseHeight,
      fps: baseFps,
      isOriginal: true,
    }),
    [baseFps, baseHeight, baseWidth, sourceVideo],
  );
  // Client Playback không ép transcode khi Away: chỉ xét Variant thấp đã đang chạy trên server.
  const eligibleAwayOptions = useMemo(
    () =>
      !isMediaFile || !granted
        ? []
        : granted.options.filter((o) =>
            sync.sourceSpec.deliveryMode === "serverStream" ? o.available : o.available && o.running,
          ),
    [granted, isMediaFile, sync.sourceSpec.deliveryMode],
  );
  const awayVariants = useMemo<PlaybackVariant[]>(() => {
    const ratio = baseHeight > 0 && baseWidth > 0 ? baseWidth / baseHeight : 16 / 9;
    const extras = eligibleAwayOptions.map((o) => ({
      id: `v:${o.height}:${o.maxFps}`,
      label: o.label,
      width: Math.round(o.height * ratio),
      height: o.height,
      fps: o.maxFps > 0 ? o.maxFps : baseFps,
      isOriginal: false,
    }));
    return [originalVariant, ...extras];
  }, [baseFps, baseHeight, baseWidth, eligibleAwayOptions, originalVariant]);
  const userChoice: PlaybackChoice =
    userChoiceState.sourceSeq === sync.sourceSeq
      ? userChoiceState.choice
      : (viewerPreferences.quality ?? AUTO_PLAYBACK_CHOICE);
  const handleUserChoose = (next: PlaybackChoice) => {
    awaySavedChoiceRef.current = null;
    setUserChoiceState({ sourceSeq: sync.sourceSeq, choice: next });
    const persistedQuality = next.kind === "fallback" ? null : next;
    setViewerPreferences((prev) => {
      const updated = { ...prev, quality: persistedQuality };
      saveViewerPreferences(updated);
      return updated;
    });
    playback.choose(next);
  };
  const updateViewerPreferences = (next: ViewerPreferences) => {
    setViewerPreferences(next);
    saveViewerPreferences(next);
  };
  const awaySelectedVariant = useMemo(() => {
    if (userChoice.kind === "variant") {
      const match = awayVariants.find((v) => v.id === `v:${userChoice.height}:${userChoice.maxFps}`);
      if (match) {
        return match;
      }
    }
    return originalVariant;
  }, [awayVariants, originalVariant, userChoice]);
  const awayHasAudio = isMediaFile ? hasAudio : false;
  const awayAudioLockReason = isExternalUrl ? EXTERNAL_URL_LOCKED_AUDIO_ONLY_REASON : null;
  const awayLowestLockReason = isExternalUrl ? EXTERNAL_URL_LOCKED_LOWEST_REASON : null;
  const away = useRoomAwayController({
    videoRef,
    settingsSectionRef: awaySettingsRef,
    deliveryMode: sync.sourceSpec.deliveryMode,
    variants: awayVariants,
    selectedVariant: awaySelectedVariant,
    hasAudio: awayHasAudio,
    audioOnlyLockedReasonOverride: awayAudioLockReason,
    lowestLockedReasonOverride: awayLowestLockReason,
  });
  const playbackChoose = playback.choose;
  const playbackChoice = playback.choice;
  useEffect(() => {
    if (!isMediaFile || !granted) {
      awaySavedChoiceRef.current = null;
      return;
    }
    if (awaySavedChoiceRef.current && awaySavedChoiceRef.current.sourceSeq !== sync.sourceSeq) {
      awaySavedChoiceRef.current = null;
    }
    if (away.machine.phase === "away" && away.machine.activeAwayMode === "audioOnly" && awayHasAudio) {
      if (!awaySavedChoiceRef.current) {
        awaySavedChoiceRef.current = { sourceSeq: sync.sourceSeq, choice: userChoice };
      }
      if (playbackChoice.kind !== "audioOnly") {
        playbackChoose({ kind: "audioOnly" });
      }
      return;
    }
    if (
      away.machine.phase === "away" &&
      away.machine.activeAwayMode === "lowestVariant" &&
      away.machine.activeVariantId?.startsWith("v:")
    ) {
      const [, hRaw, fRaw] = away.machine.activeVariantId.split(":");
      const targetStep = { height: Number(hRaw), maxFps: Number(fRaw) };
      if (!awaySavedChoiceRef.current) {
        awaySavedChoiceRef.current = { sourceSeq: sync.sourceSeq, choice: userChoice };
      }
      if (!isSameStep(playbackChoice.kind === "variant" ? playbackChoice : null, targetStep)) {
        playbackChoose({ kind: "variant", ...targetStep });
      }
      return;
    }
    if (awaySavedChoiceRef.current && awaySavedChoiceRef.current.sourceSeq === sync.sourceSeq) {
      const saved = awaySavedChoiceRef.current.choice;
      awaySavedChoiceRef.current = null;
      playbackChoose(saved);
    }
  }, [
    away.machine.activeAwayMode,
    away.machine.activeVariantId,
    away.machine.phase,
    awayHasAudio,
    granted,
    isMediaFile,
    playbackChoice,
    playbackChoose,
    sync.sourceSeq,
    userChoice,
  ]);
  // Lý do cố định cho mỗi loại, để số Mbit/s thay đổi không thành một thông báo mới.
  const shortage = granted?.code ?? granted?.status;
  const overloadDetail =
    shortage === "slot_exhausted"
      ? "hết Encode Slot"
      : shortage === "upload_exhausted"
        ? "hết ngân sách upload"
        : playback.slow
          ? "mã hoá hình chậm hơn thời gian thực"
          : null;
  useServerOverloadReport(sync.reportServerDegrade, sync.sourceSeq, overloadDetail);

  const lastReportedCapKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (sync.connection.kind !== "joined" || baselineProbe.kind !== "ready" || trackCapabilities.pending) {
      return;
    }
    // Chưa có Media Analysis thì chưa biết codec/track thật: không báo nhầm originalSupported = true.
    if (sync.sourceSpec.source === "mediaFile" && !sync.sourceSpec.media) {
      lastReportedCapKeyRef.current = null;
      return;
    }
    const tracks = playedTracks;
    const degradedTrack = tracks.find((t) => t.degraded);
    const originalSupported = tracks.length > 0 ? !degradedTrack : true;
    const methodKind = degradedTrack
      ? degradedTrack.method.kind
      : tracks.length > 0
        ? (tracks[0]?.method.kind ?? "directPlay")
        : sync.sourceSpec.deliveryMode;
    const methodLabel = degradedTrack
      ? degradedTrack.methodLabel
      : tracks.length > 0
        ? (tracks[0]?.methodLabel ?? "Direct Play")
        : sync.sourceSpec.source === "mediaFile"
          ? "Chưa có Media Analysis (dò cơ bản sẵn sàng)"
          : DELIVERY_MODE_LABELS[sync.sourceSpec.deliveryMode];
    const reason = degradedTrack
      ? degradedTrack.reason
      : tracks.length > 0
        ? (tracks[0]?.reason ?? "Phát được bản gốc.")
        : baselineProbe.summary;

    const payload = {
      sourceSeq: sync.sourceSeq,
      originalSupported,
      methodKind,
      methodLabel,
      reason,
      displayHdr: baselineProbe.displayHdr,
    };
    const key = JSON.stringify(payload);
    if (lastReportedCapKeyRef.current === key) {
      return;
    }
    lastReportedCapKeyRef.current = key;
    void sync.reportViewerCapabilities(payload).catch(() => {
      lastReportedCapKeyRef.current = null;
    });
  }, [
    baselineProbe,
    sync,
    sync.connection.kind,
    sync.sourceSeq,
    sync.sourceSpec.deliveryMode,
    sync.sourceSpec.source,
    trackCapabilities.pending,
    playedTracks,
  ]);

  useEffect(() => {
    if (sync.connection.kind !== "joined" || trackCapabilities.pending) {
      return;
    }
    const report = buildViewerQualityReport({
      sourceSpec: sync.sourceSpec,
      playing,
      videoDims: activeVideoDims,
      trackDecisions: playedTracks,
      isAway: sync.isAway || sync.breakSteppedAway,
      awayFeatureEnabled: away.preferences.featureEnabled,
      awayMode: away.plan.effectiveMode,
    });
    sync.reportVariant(report.variantId, report.reason, report.degradedFrom, report.detail);
  }, [
    away.plan.effectiveMode,
    away.preferences.featureEnabled,
    playing,
    activeVideoDims,
    sync,
    sync.connection.kind,
    sync.isAway,
    sync.breakSteppedAway,
    sync.sourceSeq,
    sync.sourceSpec,
    trackCapabilities.pending,
    playedTracks,
  ]);

  useRoomNoticeToast(sync.latestNotice, sync.wait, selfViewerId);
  const secondsLeft = useWaitCountdown(sync.wait, sync.serverNowMs);
  const graceSecondsLeft = useHostGraceCountdown(sync.hostGrace, sync.serverNowMs);
  const breakSecondsLeft = useBreakCountdown(sync.breakState, sync.serverNowMs);
  const liveDelaySec = useLiveDelaySeconds(sync.liveState, sync.serverNowMs);

  const handleConfirmName = () => {
    const trimmed = draftName.trim();
    if (!trimmed) {
      return;
    }
    saveViewerIdentity(savedIdentity.viewerToken, trimmed);
    setConfirmedDisplayName(trimmed);
  };

  const handleRotateInvite = async (): Promise<string> => {
    const nextCode = await sync.rotateInviteLink();
    setDisplayedInviteCode(nextCode);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `/rooms/${encodeURIComponent(nextCode)}`);
    }
    return nextCode;
  };

  if (inviteLookup.kind === "checking") {
    return (
      <Layout.Content style={{ padding: 24, maxWidth: 640, margin: "0 auto", width: "100%" }}>
        <Card size="small" title="Kiểm tra Room">
          <LoadingStageNote stage="inviteLookup" />
        </Card>
      </Layout.Content>
    );
  }

  if (inviteLookup.kind === "expired") {
    return (
      <Layout.Content style={{ padding: 24, maxWidth: 640, margin: "0 auto", width: "100%" }}>
        <Flex vertical gap="middle">
          <Alert
            type="warning"
            showIcon
            data-testid="expired-room-alert"
            title="Room đã hết hạn"
            description="Room không có người vào trong thời gian quy định nên đã hết hạn."
          />
          <Link to="/">
            <Button>Về trang chủ</Button>
          </Link>
        </Flex>
      </Layout.Content>
    );
  }

  if (inviteLookup.kind === "notFound") {
    return (
      <Layout.Content style={{ padding: 24, maxWidth: 640, margin: "0 auto", width: "100%" }}>
        <Flex vertical gap="middle">
          <Alert
            type="error"
            showIcon
            data-testid="invalid-invite-alert"
            title="Link mời không hợp lệ hoặc đã hết hạn"
            description="Link có thể vừa được Host đổi sang link mới hoặc Room không còn hoạt động."
          />
          <Link to="/">
            <Button>Về trang chủ</Button>
          </Link>
        </Flex>
      </Layout.Content>
    );
  }

  if (inviteLookup.kind === "error") {
    return (
      <Layout.Content style={{ padding: 24, maxWidth: 640, margin: "0 auto", width: "100%" }}>
        <Flex vertical gap="middle">
          <Alert type="error" showIcon title={`Không kiểm tra được link Room: ${inviteLookup.message}`} />
          <Link to="/">
            <Button>Về trang chủ</Button>
          </Link>
        </Flex>
      </Layout.Content>
    );
  }

  if (confirmedDisplayName === null) {
    return (
      <Layout.Content style={{ padding: 24, maxWidth: 520, margin: "0 auto", width: "100%" }}>
        <Card size="small" title={`Vào Room: ${inviteLookup.room.name}`} data-testid="viewer-name-gate">
          <Form layout="vertical" onFinish={handleConfirmName}>
            <Flex vertical gap="small">
              <Typography.Text type="secondary">
                Host: {inviteLookup.room.hostDisplayName} · Không cần tài khoản; chỉ cần nhập tên hiển thị của bạn.
              </Typography.Text>
              <Form.Item label="Tên hiển thị của bạn" required style={{ marginBottom: 8 }}>
                <Input
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  placeholder="Ví dụ: Lan"
                  maxLength={40}
                  autoFocus
                  data-testid="viewer-display-name-input"
                />
              </Form.Item>
              {baselineProbe.kind === "probing" ? (
                <LoadingStageNote stage="deviceBaselineProbe" data-testid="capability-probing-text" />
              ) : (
                <Typography.Text type="secondary" style={tabularNums} data-testid="capability-summary-preview">
                  Đã dò thiết bị: {baselineProbe.summary}
                </Typography.Text>
              )}
              <Button
                type="primary"
                htmlType="submit"
                disabled={draftName.trim().length === 0}
                data-testid="join-room-submit-btn"
              >
                Vào Room
              </Button>
            </Flex>
          </Form>
        </Card>
      </Layout.Content>
    );
  }

  if (sync.connection.kind === "kicked") {
    return (
      <Layout.Content style={{ padding: 24, maxWidth: 640, margin: "0 auto", width: "100%" }}>
        <Flex vertical gap="middle">
          <Alert
            type="warning"
            showIcon
            data-testid="kicked-alert"
            title={`Bạn đã được Host (${sync.connection.kickedBy}) mời ra khỏi Room`}
            description="Beko không có danh sách cấm: bạn vẫn có thể vào lại bằng link này trừ khi Host đã đổi link mời."
          />
          <Space wrap>
            <Button type="primary" onClick={sync.rejoinRoom} data-testid="rejoin-after-kick-btn">
              Vào lại Room
            </Button>
            <Link to="/">
              <Button>Về trang chủ</Button>
            </Link>
          </Space>
        </Flex>
      </Layout.Content>
    );
  }

  const joinedRoom = sync.connection.kind === "joined" ? sync.connection.room : null;
  const joined = joinedRoom !== null;
  const roomTitle = joinedRoom ? joinedRoom.name : inviteLookup.room.name;
  const canControl = joined && canControlPlayback(sync.playbackControl, isHost);
  const liveAccess = jumpToLiveAccess({
    source: sync.sourceSpec.source,
    syncPolicy: sync.syncPolicy,
    playoutPriority: sync.sourceSpec.playoutPriority,
    isHost,
    joined,
  });
  const ownsVideoElement = isMediaFile
    ? playback.player !== null
    : externalKind === "directVideo" && externalPlayback.failure === null;
  const hasScreenControls = ownsVideoElement || (isYouTube && externalPlayback.failure === null);
  const youtubeDurationMs = youtubeDuration?.sourceKey === currentSourceKey ? youtubeDuration.durationMs : null;
  const directDurationMs = videoMeta?.sourceKey === currentSourceKey ? videoMeta.durationMs : null;
  const durationMs = isMediaFile
    ? (sync.sourceSpec.media?.durationMs ?? null)
    : isYouTube
      ? youtubeDurationMs
      : ownsVideoElement
        ? directDurationMs
        : null;
  const scrollToSource = () => {
    if (fullscreen) {
      toggleFullscreen();
    }
    sourceCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  // Dưới 1000 (modal, toast, dropdown của antd) để chúng vẫn hiện trên phim.
  const stageStyle: CSSProperties | undefined = fullscreen
    ? {
        position: "fixed",
        inset: 0,
        zIndex: 900,
        overflow: "auto",
        background: token.colorBgContainer,
        cursor: controlsHidden ? "none" : undefined,
      }
    : undefined;
  // Nằm đè lên phim để hình không đổi cỡ mỗi lần thanh ẩn hay hiện; riêng YouTube nằm dưới vì điều khoản cấm che iframe.
  const controlsStyle: CSSProperties | undefined =
    fullscreen && !isYouTube
      ? {
          position: "absolute",
          insetInline: 0,
          bottom: 0,
          padding: token.padding,
          background: token.colorBgContainer,
          opacity: controlsHidden ? 0 : 0.92,
          transition: `opacity ${token.motionDurationSlow}`,
        }
      : undefined;
  const controlsDisabledReason = !joined
    ? "Chưa vào Room"
    : baselineProbe.kind !== "ready"
      ? "Đang dò thiết bị"
      : !canControl
        ? "Playback Control là Host Only: chỉ Host điều khiển Play, Pause và Seek."
        : null;

  return (
    <Layout.Content style={{ padding: 24, maxWidth: 960, margin: "0 auto", width: "100%" }}>
      <Flex vertical gap="middle">
        <Flex justify="space-between" align="center" wrap gap="small">
          <Typography.Title level={3} style={{ margin: 0 }}>
            {roomTitle}
          </Typography.Title>
          {joinedRoom && (
            <Tag color={isHost ? "gold" : "blue"} data-testid="self-identity-badge">
              Bạn là {joinedRoom.displayName}
              {isHost ? " · Host" : ""}
              {joinedRoom.rejoined ? " (đã nhớ danh tính)" : ""}
            </Tag>
          )}
        </Flex>
        {sync.connection.kind === "error" && (
          <Alert type="error" showIcon title={`Không vào được Room: ${sync.connection.message}`} />
        )}

        <Flex vertical gap="middle" data-testid="room-stage" style={stageStyle}>
          {baselineProbe.kind === "probing" && (
            <Alert
              type="info"
              data-testid="capability-probing-alert"
              title={<LoadingStageNote stage="deviceBaselineProbe" />}
            />
          )}

          {sync.joining && (playback.grant === null || mediaUrl !== null) && (
            <JoiningNotice phase={sync.joining.phase} />
          )}

          <AwayReturnBreadcrumb
            visible={away.coordination.showReturnBreadcrumb}
            onDisableFeature={() => away.setFeatureEnabled(false)}
            onOpenSettings={away.openSettingsFromBreadcrumb}
            onDontRemind={() => away.setDontRemindOnReturn(true)}
          />

          {away.coordination.recoveryStageNote && (
            <Alert type="info" showIcon data-testid="away-recovery-stage" title={away.coordination.recoveryStageNote} />
          )}

          <HostGraceBanner hostGrace={sync.hostGrace} secondsLeft={graceSecondsLeft} />

          <BreakRequestBanner
            breakState={sync.breakState}
            breakSteppedAway={sync.breakSteppedAway}
            missedBreakMs={sync.missedBreakBannerMs}
            selfViewerId={selfViewerId}
            isHost={isHost}
            playbackControl={sync.playbackControl}
            roomPlaying={sync.roomPlaying}
            countdownSecondsLeft={breakSecondsLeft}
            onAcknowledge={sync.acknowledgeBreak}
            onPauseAtQuietScene={sync.pause}
            onReturn={sync.returnFromBreak}
            onStepAway={sync.stepAwayFromBreak}
            onRunEarly={sync.play}
            onCancel={sync.cancelBreak}
            onDismissMissed={sync.dismissMissedBreak}
          />

          <WaitBanner
            wait={sync.wait}
            secondsLeft={secondsLeft}
            selfViewerId={selfViewerId}
            canForce={canForceRun(sync.playbackControl, isHost)}
            onForceRun={() => void sync.forceRun().catch(() => undefined)}
            onWithdraw={() => void sync.withdrawFromWait().catch(() => undefined)}
          />

          <Card
            size="small"
            title={
              fullscreen
                ? undefined
                : `Nội dung: ${SOURCE_LABELS[sync.sourceSpec.source]} (${DELIVERY_MODE_LABELS[sync.sourceSpec.deliveryMode]})`
            }
            style={fullscreen ? FILL_COLUMN : undefined}
            styles={{ body: fullscreen ? FILL_COLUMN : undefined }}
          >
            <Flex vertical gap="small" style={fullscreen ? FILL_COLUMN : undefined}>
              {sync.sourceSpec.source === "mediaFile" ? (
                <>
                  {!sync.sourceSpec.target && (
                    <Space wrap>
                      <Typography.Text type="secondary">
                        Chưa có Media File: Host chọn một file trong Library làm Source.
                      </Typography.Text>
                      {isHost && <Button onClick={scrollToSource}>Chọn Source</Button>}
                    </Space>
                  )}
                  {sync.sourceSpec.target && !sync.sourceSpec.media && (
                    <Alert
                      type="warning"
                      showIcon
                      data-testid="source-not-analyzed"
                      title="File này chưa được phân tích nên chưa phát được"
                      description="Host mở Library bằng admin password để phân tích file, rồi đặt lại Source."
                    />
                  )}
                  {playback.grant?.status === "unavailable" && (
                    <Alert
                      type="warning"
                      showIcon
                      data-testid="playback-unavailable"
                      title="Máy bạn chưa phát được file này"
                      description={playback.grant.reason}
                      action={<Button onClick={playback.retry}>Thử lại</Button>}
                    />
                  )}
                  {playback.failure && (
                    <Alert
                      type="error"
                      showIcon
                      data-testid="playback-failed"
                      title="Không nạp được video từ server"
                      description={
                        playback.failure.reason ?? "Mạng bị gián đoạn, hoặc trình duyệt không giải mã được file."
                      }
                      action={<Button onClick={playback.retry}>Nạp lại</Button>}
                    />
                  )}
                  {playback.overloaded && (
                    <OverloadedNotice
                      {...playback.overloaded}
                      choice={playback.choice}
                      previewing={playback.player !== null}
                      hasAudio={hasAudio}
                      onChoose={handleUserChoose}
                    />
                  )}
                  {playback.slow && (
                    <Alert
                      type="warning"
                      showIcon
                      data-testid="encode-slow"
                      title="Server quá tải: mã hoá hình chậm hơn thời gian thực"
                      description="Video có thể khựng. Chọn mức thấp hơn, hoặc Chỉ âm thanh, để theo kịp phòng."
                    />
                  )}
                  <LagNotice
                    allowDegrade={playback.allowDegrade}
                    choose={handleUserChoose}
                    degraded={playback.degraded}
                    dismissSkipped={playback.dismissSkipped}
                    restoreChosen={playback.restoreChosen}
                    skipped={playback.skipped}
                    sourceHeight={sourceHeight}
                    hasAudio={hasAudio}
                  />
                  {granted?.method === "audioOnly" && (
                    <Alert
                      type="info"
                      showIcon
                      data-testid="audio-only"
                      title="Bạn đang chỉ nghe tiếng, vẫn khớp với phòng"
                    />
                  )}
                  {mediaUrl && sync.soundBlocked && <SoundBlockedNotice onEnable={sync.enableSound} />}
                  <FilmEndedBanner mediaEnded={sync.mediaEnded} isHost={isHost} onPickNextSource={scrollToSource} />
                  {playback.player && (
                    <MediaFileVideo
                      key={playback.player.key}
                      videoRef={videoRef}
                      playerRef={playerRef}
                      player={playback.player.media}
                      events={playerEvents}
                      hidden={sync.joining?.hidden ?? false}
                      blurred={playback.overloaded !== null}
                      volume={volume}
                      fill={fullscreen}
                      onMetadata={(metadata) => setVideoMeta({ sourceKey: currentSourceKey, ...metadata })}
                      onLoadedData={sync.onVideoLoaded}
                      onEnded={sync.reportMediaEnded}
                    />
                  )}
                  {playback.grant && !playback.overloaded && !fullscreen && (
                    <>
                      <QualitySelect
                        options={granted?.options ?? []}
                        choice={playback.choice}
                        hasAudio={hasAudio}
                        onChoose={handleUserChoose}
                        onRefresh={playback.refresh}
                      />
                      <AudioSubtitleSelect
                        audioTracks={sync.sourceSpec.media?.audio ?? []}
                        subtitleTracks={sync.sourceSpec.media?.subtitles ?? []}
                        preferences={viewerPreferences}
                        onChange={updateViewerPreferences}
                      />
                    </>
                  )}
                  {playback.grant && !fullscreen && (
                    <DegradeSetting
                      allow={playback.allowDegrade}
                      lockedReason={playback.noLowerLevel}
                      onChange={playback.setAllowDegrade}
                    />
                  )}
                </>
              ) : sync.sourceSpec.source === "externalUrl" ? (
                <>
                  {!fullscreen && (
                    <Typography.Text type="secondary" data-testid="external-url-target-summary">
                      {sync.sourceSpec.target
                        ? `Đang mở link ngoài: ${sync.sourceSpec.target}`
                        : "Chưa có đường dẫn External URL: Host dán link YouTube hoặc URL video trực tiếp ở thẻ Source phía dưới."}
                    </Typography.Text>
                  )}
                  <LagNotice
                    allowDegrade={false}
                    choose={playback.choose}
                    degraded={null}
                    dismissSkipped={externalPlayback.dismissSkipped}
                    restoreChosen={playback.restoreChosen}
                    skipped={externalPlayback.skipped}
                    sourceHeight={sourceHeight}
                    hasAudio={false}
                    skipSummary="External URL không đổi được chất lượng bên thứ ba, nên bạn được nhảy thẳng tới vị trí của phòng."
                  />
                  {sync.soundBlocked && <SoundBlockedNotice onEnable={sync.enableSound} />}
                  <FilmEndedBanner mediaEnded={sync.mediaEnded} isHost={isHost} onPickNextSource={scrollToSource} />
                  <ExternalUrlPlayer
                    target={sync.sourceSpec.target}
                    sourceSeq={sync.sourceSeq}
                    hidden={false}
                    volume={volume}
                    fill={fullscreen}
                    isHost={isHost}
                    playbackControl={sync.playbackControl}
                    roomPlaying={sync.roomPlaying}
                    joined={joined}
                    merging={sync.joining !== null}
                    isAway={sync.isAway}
                    retryAttempt={externalPlayback.retryAttempt}
                    failure={externalPlayback.failure}
                    externalPlayoutRef={externalPlayoutRef}
                    videoRef={videoRef}
                    playerRef={playerRef}
                    onSoundBlocked={sync.reportSoundBlocked}
                    onReady={sync.onExternalReady}
                    onFailure={externalPlayback.setFailure}
                    onExternalFailedFlag={sync.setExternalFailed}
                    onRetry={() => {
                      sync.setExternalFailed(false);
                      externalPlayback.retry();
                    }}
                    onSwitchToVirtualBrowser={() =>
                      void sync
                        .changeSource({
                          source: "virtualBrowser",
                          deliveryMode: "serverStream",
                          playoutPriority: "synchronized",
                          target: sync.sourceSpec.target,
                        })
                        .catch(() => undefined)
                    }
                    onEnded={sync.reportMediaEnded}
                    onSkipToRoom={sync.skipToRoom}
                    onRoomTarget={sync.roomTarget}
                    onVideoMetadata={(metadata) => setVideoMeta({ sourceKey: currentSourceKey, ...metadata })}
                    onVideoLoaded={sync.onVideoLoaded}
                    onYouTubeDuration={(durationMs) => setYoutubeDuration({ sourceKey: currentSourceKey, durationMs })}
                  />
                  {!fullscreen && (
                    <DegradeSetting
                      allow={playback.allowDegrade}
                      lockedReason="Beko không đổi được chất lượng của link ngoài, nên khi lag bạn được nhảy tới vị trí của phòng."
                      onChange={playback.setAllowDegrade}
                    />
                  )}
                </>
              ) : (
                <Alert
                  type="info"
                  showIcon
                  title={`Đang đặt Source ${SOURCE_LABELS[sync.sourceSpec.source]} · ${DELIVERY_MODE_LABELS[sync.sourceSpec.deliveryMode]}`}
                  description={
                    sync.sourceSpec.target
                      ? `Mục tiêu: ${sync.sourceSpec.target}. Luồng phát chuyên biệt cho Source này thuộc các epic tiếp theo.`
                      : "Luồng phát chuyên biệt cho Source này thuộc các epic tiếp theo."
                  }
                />
              )}
              <div ref={controlsRef} style={controlsStyle}>
                <PlaybackControls
                  disabled={!canControl || baselineProbe.kind !== "ready"}
                  disabledReason={controlsDisabledReason}
                  allowSeek={!isLiveSourceKind(sync.sourceSpec.source)}
                  timeline={{ durationMs, roomPositionMs }}
                  screenControls={
                    hasScreenControls
                      ? {
                          volume,
                          onVolumeChange: setVolume,
                          onToggleMute: toggleMute,
                          fullscreen,
                          onToggleFullscreen: toggleFullscreen,
                        }
                      : null
                  }
                  liveControls={
                    liveAccess.visible
                      ? {
                          liveDelaySeconds: liveDelaySec,
                          jumpDisabled: !liveAccess.enabled,
                          jumpDisabledReason: liveAccess.disabledReason,
                          onJumpToLive: () => void sync.jumpToLive().catch(() => undefined),
                        }
                      : null
                  }
                  onPlay={sync.play}
                  onPause={sync.pause}
                  onSeek={sync.seek}
                />
              </div>
            </Flex>
          </Card>
        </Flex>

        {isHost && !fullscreen && <RoomForecastCard forecast={audienceForecast} />}

        <RoomNoticeBar
          latestNotice={sync.latestNotice}
          notices={sync.notices}
          disabled={!joined || sync.breakState.active}
          disabledReason={!joined ? "Chưa vào Room" : sync.breakState.active ? "Đang có Break Request đang chờ" : null}
          onRequestBreak={sync.requestBreak}
        />

        <RoomViewersCard
          viewers={sync.viewers}
          selfViewerId={selfViewerId}
          selfIsHost={isHost}
          joined={joined}
          adminPasswordConfigured={forecastCtx.overview?.adminPasswordConfigured ?? true}
          onTransferHost={sync.transferHost}
          onKickViewer={sync.kickViewer}
          onOpenClaimHost={() => setClaimHostOpen(true)}
        />
        {claimHostOpen && (
          <ClaimHostModal open={claimHostOpen} onCancel={() => setClaimHostOpen(false)} onClaimHost={sync.claimHost} />
        )}
        <InviteLinkCard
          inviteCode={displayedInviteCode}
          publicUrl={forecastCtx.overview?.publicUrl ?? null}
          isHost={isHost}
          inviteRotatedForRoom={sync.inviteChange !== null}
          onRotateInvite={handleRotateInvite}
        />

        <div ref={sourceCardRef}>
          <RoomSourceCard
            key={`${sync.sourceSeq}:${sync.sourceSpec.source}:${sync.sourceSpec.deliveryMode}:${sync.sourceSpec.target ?? ""}`}
            roomSource={sync.sourceSpec}
            sourceSeq={sync.sourceSeq}
            isHost={isHost}
            joined={joined}
            overview={forecastCtx.overview}
            skewSummary={forecastCtx.skewSummary}
            library={forecastCtx.library}
            viewers={sync.viewers}
            viewerCapabilities={sync.viewerCapabilities}
            onChangeSource={sync.changeSource}
          />
        </div>

        {baselineProbe.kind === "ready" && (
          <Alert
            type="info"
            showIcon
            data-testid="capability-ready-alert"
            title="Khả năng phát của thiết bị (dò trước khi phát)"
            description={<Typography.Text style={tabularNums}>{baselineProbe.summary}</Typography.Text>}
          />
        )}
        <ViewerCapabilityCard model={trackCapabilities} />
        <ViewerPreferencesCard
          preferences={viewerPreferences}
          audioLanguages={[
            ...new Set((sync.sourceSpec.media?.audio ?? []).map((a) => a.language.toLowerCase())),
          ].sort()}
          onChange={updateViewerPreferences}
        />
        <SourceAndPlayingCard model={sourceAndPlaying} />
        <RoomSettingsCard
          syncPolicy={sync.syncPolicy}
          waitTimeoutMs={sync.waitTimeoutMs}
          playbackControl={sync.playbackControl}
          sourceSpec={sync.sourceSpec}
          qualityCeiling={sync.qualityCeiling}
          instanceOverview={forecastCtx.overview}
          isHost={isHost}
          onChangeSyncPolicy={sync.changeSyncPolicy}
          onChangeWaitTimeout={sync.changeWaitTimeout}
          onChangePlaybackControl={sync.changePlaybackControl}
          onChangePlayoutPriority={sync.changePlayoutPriority}
          onChangeQualityCeiling={sync.changeQualityCeiling}
        />
        <div ref={awaySettingsRef}>
          <AwaySettingsCard
            contextLabel={`${SOURCE_LABELS[sync.sourceSpec.source]} · ${DELIVERY_MODE_LABELS[sync.sourceSpec.deliveryMode]}`}
            preferences={away.preferences}
            options={away.options}
            plan={away.plan}
            onSelectMode={away.selectAwayMode}
            onToggleFeature={away.setFeatureEnabled}
            onToggleDontRemind={away.setDontRemindOnReturn}
          />
        </div>
        <ClockStatusCard clock={sync.clock} lastCommand={sync.lastCommand} />
      </Flex>
    </Layout.Content>
  );
}
