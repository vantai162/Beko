import { Alert, Button, Card, Flex, Form, Input, Layout, Space, Tag, Typography } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { loadSavedViewerIdentity, saveViewerIdentity } from "~/lib/adminAuth";
import { loadAwayPreferences } from "~/lib/away/awaySettings";
import { isPlayedTrack, tracksFromMediaAnalysis } from "~/lib/playback/analysisTracks";
import { isSameStep } from "~/lib/playback/degradeSteps";
import type { MediaPlayer } from "~/lib/playback/mediaPlayer";
import { playbackRequestFor, type PlayedTrack } from "~/lib/playback/playbackRequest";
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
import { QualitySelect } from "~/modules/playback/components/QualitySelect";
import { RoomNoticeBar } from "~/modules/playback/components/RoomNoticeBar";
import { RoomSettingsCard } from "~/modules/playback/components/RoomSettingsCard";
import { RoomSourceCard } from "~/modules/playback/components/RoomSourceCard";
import { RoomViewersCard } from "~/modules/playback/components/RoomViewersCard";
import { SoundBlockedNotice } from "~/modules/playback/components/SoundBlockedNotice";
import { ViewerCapabilityCard } from "~/modules/playback/components/ViewerCapabilityCard";
import { WaitBanner } from "~/modules/playback/components/WaitBanner";
import {
  useBreakCountdown,
  useDeviceBaselineProbe,
  useExternalUrlPlayback,
  useHostGraceCountdown,
  useLiveDelaySeconds,
  useMediaFilePlayback,
  usePlaybackSync,
  useRoomForecastContext,
  useRoomInviteLookup,
  useRoomNoticeToast,
  useServerOverloadReport,
  useWaitCountdown,
} from "~/modules/playback/playback.hooks";
import type { DegradeHandle, ExternalPlayoutHandle } from "~/modules/playback/playback.types";
import { formatQualityCeilingSummary, jumpToLiveAccess } from "~/lib/roomSettings";
import { useViewerCapabilities } from "~/modules/player/player.hooks";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";
import { tabularNums } from "~/shared/theme/tokens";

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

  const inviteLookup = useRoomInviteLookup(joinInviteCode);
  const baselineProbe = useDeviceBaselineProbe();
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<MediaPlayer>(null);
  const degradeRef = useRef<DegradeHandle>(null);
  const externalPlayoutRef = useRef<ExternalPlayoutHandle>(null);
  const sourceCardRef = useRef<HTMLDivElement>(null);
  const [videoMeta, setVideoMeta] = useState<{ sourceKey: string; width: number; height: number } | null>(null);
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
    return probed && video && sync.sourceSpec.media
      ? playbackRequestFor(sync.sourceSpec.media, video, played("audio-0"))
      : null;
  }, [playedTracks, probed, sourceTracks, sync.sourceSpec.media]);
  const sourceHeight = sync.sourceSpec.media?.video?.height ?? 0;
  const playback = useMediaFilePlayback(
    sync.openPlayback,
    joinedSnapshot && isMediaFile && sync.sourceSpec.target && playbackRequest
      ? { room: joinedSnapshot, sourceSeq: sync.sourceSeq, playback: playbackRequest, ceilingKey, sourceHeight }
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
    const awayPrefs = loadAwayPreferences();
    const report = buildViewerQualityReport({
      sourceSpec: sync.sourceSpec,
      playing,
      videoDims: activeVideoDims,
      trackDecisions: playedTracks,
      isAway: sync.isAway || sync.breakSteppedAway,
      awayFeatureEnabled: awayPrefs.featureEnabled,
      awayMode: awayPrefs.mode,
    });
    sync.reportVariant(report.variantId, report.reason, report.degradedFrom, report.detail);
  }, [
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

        {baselineProbe.kind === "probing" ? (
          <Alert
            type="info"
            data-testid="capability-probing-alert"
            title={<LoadingStageNote stage="deviceBaselineProbe" />}
          />
        ) : (
          <Alert
            type="info"
            showIcon
            data-testid="capability-ready-alert"
            title="Khả năng phát của thiết bị (dò trước khi phát)"
            description={<Typography.Text style={tabularNums}>{baselineProbe.summary}</Typography.Text>}
          />
        )}

        {sync.joining && (playback.grant === null || mediaUrl !== null) && <JoiningNotice phase={sync.joining.phase} />}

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

        <InviteLinkCard
          inviteCode={displayedInviteCode}
          isHost={isHost}
          inviteRotatedForRoom={sync.inviteChange !== null}
          onRotateInvite={handleRotateInvite}
        />

        <RoomNoticeBar
          latestNotice={sync.latestNotice}
          notices={sync.notices}
          disabled={!joined || sync.breakState.active}
          disabledReason={!joined ? "Chưa vào Room" : sync.breakState.active ? "Đang có Break Request đang chờ" : null}
          onRequestBreak={sync.requestBreak}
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
            libraryFiles={forecastCtx.libraryFiles}
            viewers={sync.viewers}
            viewerCapabilities={sync.viewerCapabilities}
            onChangeSource={sync.changeSource}
          />
        </div>

        <Card
          size="small"
          title={`Nội dung: ${SOURCE_LABELS[sync.sourceSpec.source]} (${DELIVERY_MODE_LABELS[sync.sourceSpec.deliveryMode]})`}
        >
          <Flex vertical gap="small">
            {sync.sourceSpec.source === "mediaFile" ? (
              <>
                <Typography.Text type="secondary">
                  {sync.sourceSpec.target
                    ? `Đang chọn: ${sync.sourceSpec.target}`
                    : "Chưa có Media File: Host chọn một file trong Library làm Source."}
                </Typography.Text>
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
                    onChoose={playback.choose}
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
                  choose={playback.choose}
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
                <FilmEndedBanner
                  mediaEnded={sync.mediaEnded}
                  isHost={isHost}
                  onPickNextSource={() => sourceCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                />
                {playback.player && (
                  <MediaFileVideo
                    key={playback.player.key}
                    videoRef={videoRef}
                    playerRef={playerRef}
                    player={playback.player.media}
                    events={playerEvents}
                    hidden={sync.joining?.hidden ?? false}
                    blurred={playback.overloaded !== null}
                    onDimensions={(width, height) => setVideoMeta({ sourceKey: currentSourceKey, width, height })}
                    onLoadedData={sync.onVideoLoaded}
                    onEnded={sync.reportMediaEnded}
                  />
                )}
                {playback.grant && !playback.overloaded && (
                  <QualitySelect
                    options={granted?.options ?? []}
                    choice={playback.choice}
                    hasAudio={hasAudio}
                    onChoose={playback.choose}
                    onRefresh={playback.refresh}
                  />
                )}
                {playback.grant && (
                  <DegradeSetting
                    allow={playback.allowDegrade}
                    lockedReason={playback.noLowerLevel}
                    onChange={playback.setAllowDegrade}
                  />
                )}
              </>
            ) : sync.sourceSpec.source === "externalUrl" ? (
              <>
                <Typography.Text type="secondary" data-testid="external-url-target-summary">
                  {sync.sourceSpec.target
                    ? `Đang mở link ngoài: ${sync.sourceSpec.target}`
                    : "Chưa có đường dẫn External URL: Host dán link YouTube hoặc URL video trực tiếp ở thẻ Source phía trên."}
                </Typography.Text>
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
                <FilmEndedBanner
                  mediaEnded={sync.mediaEnded}
                  isHost={isHost}
                  onPickNextSource={() => sourceCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                />
                <ExternalUrlPlayer
                  target={sync.sourceSpec.target}
                  sourceSeq={sync.sourceSeq}
                  hidden={false}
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
                  onVideoDimensions={(width, height) => setVideoMeta({ sourceKey: currentSourceKey, width, height })}
                  onVideoLoaded={sync.onVideoLoaded}
                />
                <DegradeSetting
                  allow={playback.allowDegrade}
                  lockedReason="Beko không đổi được chất lượng của link ngoài, nên khi lag bạn được nhảy tới vị trí của phòng."
                  onChange={playback.setAllowDegrade}
                />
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
            <PlaybackControls
              disabled={!canControl || baselineProbe.kind !== "ready"}
              disabledReason={controlsDisabledReason}
              allowSeek={!isLiveSourceKind(sync.sourceSpec.source)}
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
          </Flex>
        </Card>
        <ViewerCapabilityCard model={trackCapabilities} />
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
        <ClockStatusCard clock={sync.clock} lastCommand={sync.lastCommand} />
      </Flex>
    </Layout.Content>
  );
}
