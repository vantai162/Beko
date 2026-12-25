import { Alert, Button, Card, Flex, Form, Input, Layout, Tag, Typography } from "antd";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Link, useParams } from "react-router";
import { loadSavedViewerIdentity, saveViewerIdentity } from "~/lib/adminAuth";
import { loadAwayPreferences } from "~/lib/away/awaySettings";
import { tracksFromMediaAnalysis, tracksFromPickedFile } from "~/lib/playback/analysisTracks";
import { buildViewerQualityReport } from "~/lib/playback/viewerQuality";
import { DELIVERY_MODE_LABELS, SOURCE_LABELS } from "~/lib/source/sourceRules";
import { canControlPlayback, canForceRun } from "~/lib/sync/waitForAll";
import { ClockStatusCard } from "~/modules/playback/components/ClockStatusCard";
import { InviteLinkCard } from "~/modules/playback/components/InviteLinkCard";
import { JoiningNotice } from "~/modules/playback/components/JoiningNotice";
import { PlaybackControls } from "~/modules/playback/components/PlaybackControls";
import { RoomNoticeBar } from "~/modules/playback/components/RoomNoticeBar";
import { RoomSettingsCard } from "~/modules/playback/components/RoomSettingsCard";
import { RoomSourceCard } from "~/modules/playback/components/RoomSourceCard";
import { RoomViewersCard } from "~/modules/playback/components/RoomViewersCard";
import { ViewerCapabilityCard } from "~/modules/playback/components/ViewerCapabilityCard";
import { WaitBanner } from "~/modules/playback/components/WaitBanner";
import {
  useDeviceBaselineProbe,
  usePlaybackSync,
  useRoomForecastContext,
  useRoomInviteLookup,
  useRoomNoticeToast,
  useWaitCountdown,
} from "~/modules/playback/playback.hooks";
import { formatQualityCeilingSummary } from "~/lib/roomSettings";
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

  const inviteLookup = useRoomInviteLookup(joinInviteCode);
  const baselineProbe = useDeviceBaselineProbe();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [localMedia, setLocalMedia] = useState<{ sourceKey: string; file: File; url: string } | null>(null);
  const [videoMeta, setVideoMeta] = useState<{ sourceKey: string; width: number; height: number } | null>(null);
  const canJoin = inviteLookup.kind === "valid" && baselineProbe.kind === "ready" && confirmedDisplayName !== null;
  const sync = usePlaybackSync(joinInviteCode, confirmedDisplayName, canJoin, videoRef);

  const currentSourceKey = `${sync.sourceSpec.source}:${sync.sourceSpec.target ?? ""}`;
  const activeLocalMedia = localMedia?.sourceKey === currentSourceKey ? localMedia : null;
  const activeVideoDims = useMemo(
    () => (videoMeta?.sourceKey === currentSourceKey ? { width: videoMeta.width, height: videoMeta.height } : null),
    [currentSourceKey, videoMeta],
  );

  useEffect(() => {
    const objectUrl = localMedia?.url;
    return () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [localMedia]);

  const selfViewerId = sync.connection.kind === "joined" ? sync.connection.room.viewerId : null;
  const isHost = sync.connection.kind === "joined" && sync.connection.room.isHost;
  const roomId = sync.connection.kind === "joined" ? sync.connection.room.roomId : null;
  const ceilingKey = formatQualityCeilingSummary(sync.qualityCeiling);
  const forecastCtx = useRoomForecastContext(roomId, isHost, sync.sourceSeq, sync.viewers.length, ceilingKey);

  // Track của Source đang mở (#105): ưu tiên Media Analysis từ server; nếu chưa gắn file từ library thì suy từ file chọn trên máy.
  const sourceTracks = useMemo(() => {
    if (sync.sourceSpec.source !== "mediaFile") {
      return [];
    }
    if (sync.sourceSpec.media) {
      return tracksFromMediaAnalysis(sync.sourceSpec.media);
    }
    if (activeLocalMedia) {
      return tracksFromPickedFile(activeLocalMedia.file);
    }
    return [];
  }, [activeLocalMedia, sync.sourceSpec.media, sync.sourceSpec.source]);
  // Cần MSE khi đổi track/phụ đề động; ở trang phòng, file được phát qua thẻ video nên mặc định cần MSE.
  const trackCapabilities = useViewerCapabilities(sourceTracks, {
    needsMse: true,
    serverHasGpu: forecastCtx.overview?.hasGpu ?? false,
  });

  const lastReportedCapKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (sync.connection.kind !== "joined" || baselineProbe.kind !== "ready" || trackCapabilities.pending) {
      return;
    }
    const tracks = trackCapabilities.tracks;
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
          ? "Chưa chọn file (dò cơ bản sẵn sàng)"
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
    trackCapabilities.tracks,
  ]);

  const lastServerDegradeKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (sync.connection.kind !== "joined" || trackCapabilities.pending) {
      return;
    }
    const awayPrefs = loadAwayPreferences();
    const budgetDegraded = forecastCtx.overview?.budgetDegrade.degrade ?? false;
    const budgetMessage = budgetDegraded ? (forecastCtx.overview?.budgetDegrade.message ?? null) : null;
    const report = buildViewerQualityReport({
      sourceSpec: sync.sourceSpec,
      hasLocalFile: activeLocalMedia !== null,
      videoDims: activeVideoDims,
      trackDecisions: trackCapabilities.tracks,
      isAway: sync.isAway,
      awayFeatureEnabled: awayPrefs.featureEnabled,
      awayMode: awayPrefs.mode,
      serverBudgetMessage: budgetMessage,
    });
    sync.reportVariant(report.variantId, report.reason, report.degradedFrom, report.detail);

    if (budgetDegraded && report.reason === "degrade" && budgetMessage) {
      const serverDegradeKey = `${sync.sourceSeq}|${budgetMessage}`;
      if (lastServerDegradeKeyRef.current !== serverDegradeKey) {
        lastServerDegradeKeyRef.current = serverDegradeKey;
        void sync.reportServerDegrade(budgetMessage).catch(() => {
          lastServerDegradeKeyRef.current = null;
        });
      }
    }
  }, [
    activeLocalMedia,
    activeVideoDims,
    forecastCtx.overview?.budgetDegrade.degrade,
    forecastCtx.overview?.budgetDegrade.message,
    sync,
    sync.connection.kind,
    sync.isAway,
    sync.sourceSeq,
    sync.sourceSpec,
    trackCapabilities.pending,
    trackCapabilities.tracks,
  ]);

  useRoomNoticeToast(sync.latestNotice, sync.wait, selfViewerId);
  const secondsLeft = useWaitCountdown(sync.wait, sync.serverNowMs);

  const onPickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      setLocalMedia({
        sourceKey: currentSourceKey,
        file,
        url: URL.createObjectURL(file),
      });
    }
  };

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

  const joinedRoom = sync.connection.kind === "joined" ? sync.connection.room : null;
  const joined = joinedRoom !== null;
  const roomTitle = joinedRoom ? joinedRoom.name : inviteLookup.room.name;
  const canControl = joined && canControlPlayback(sync.playbackControl, isHost);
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

        {sync.joining && <JoiningNotice phase={sync.joining.phase} />}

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
          disabled={!joined}
          disabledReason={!joined ? "Chưa vào Room" : null}
          onRequestBreak={sync.requestBreak}
        />

        <RoomSourceCard
          key={sync.sourceSeq}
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

        <Card
          size="small"
          title={`Nội dung: ${SOURCE_LABELS[sync.sourceSpec.source]} (${DELIVERY_MODE_LABELS[sync.sourceSpec.deliveryMode]})`}
        >
          <Flex vertical gap="small">
            {sync.sourceSpec.source === "mediaFile" ? (
              <>
                <Typography.Text type="secondary">
                  {sync.sourceSpec.target
                    ? `Nguồn đang chọn: ${sync.sourceSpec.target} · Mỗi Viewer chọn cùng file trên máy (phát từ server thuộc #47).`
                    : "Tạm thời mỗi Viewer tự chọn cùng một file trên máy mình; phát Media File từ server thuộc #47."}
                </Typography.Text>
                <input
                  key={currentSourceKey}
                  type="file"
                  accept="video/*"
                  onChange={onPickFile}
                  aria-label="Chọn Media File"
                />
                {activeLocalMedia && (
                  <video
                    ref={videoRef}
                    src={activeLocalMedia.url}
                    preload="auto"
                    playsInline
                    style={{ width: "100%", visibility: sync.joining?.hidden ? "hidden" : "visible" }}
                    onLoadedMetadata={(e) => {
                      const video = e.currentTarget;
                      setVideoMeta({
                        sourceKey: currentSourceKey,
                        width: video.videoWidth,
                        height: video.videoHeight,
                      });
                    }}
                    onLoadedData={sync.onVideoLoaded}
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
            <PlaybackControls
              disabled={!canControl || baselineProbe.kind !== "ready"}
              disabledReason={controlsDisabledReason}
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
          onTransferHost={sync.transferHost}
        />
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
