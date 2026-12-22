import { Alert, Button, Card, Flex, Form, Input, Layout, Spin, Tag, Typography } from "antd";
import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { Link, useParams } from "react-router";
import { loadSavedViewerIdentity, saveViewerIdentity } from "~/lib/adminAuth";
import { canControlPlayback, canForceRun } from "~/lib/sync/waitForAll";
import { trackProbe } from "~/lib/playback/capability";
import { ClockStatusCard } from "~/modules/playback/components/ClockStatusCard";
import { InviteLinkCard } from "~/modules/playback/components/InviteLinkCard";
import { JoiningNotice } from "~/modules/playback/components/JoiningNotice";
import { PlaybackControls } from "~/modules/playback/components/PlaybackControls";
import { RoomSettingsCard } from "~/modules/playback/components/RoomSettingsCard";
import { RoomViewersCard } from "~/modules/playback/components/RoomViewersCard";
import { ViewerCapabilityCard } from "~/modules/playback/components/ViewerCapabilityCard";
import { WaitBanner } from "~/modules/playback/components/WaitBanner";
import {
  useDeviceBaselineProbe,
  useInviteNotice,
  usePlaybackSync,
  useRoomInviteLookup,
  useSyncPolicyNotice,
  useWaitCountdown,
  useWaitNotices,
} from "~/modules/playback/playback.hooks";
import { useViewerCapabilities } from "~/modules/player/player.hooks";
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
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const canJoin = inviteLookup.kind === "valid" && baselineProbe.kind === "ready" && confirmedDisplayName !== null;
  const sync = usePlaybackSync(joinInviteCode, confirmedDisplayName, canJoin, videoRef);

  // Track của Source đang mở: #105 dò Playback Method cho từng track trong Source đang mở. Chưa đọc được track của
  // file người dùng chọn (Media Analysis của file đó thuộc #55/#58), nên suy từ đuôi file: MKV thì container mkv.
  const sourceTracks = useMemo(() => {
    if (!pickedFile) {
      return [];
    }
    const container = pickedFile.name.toLowerCase().endsWith(".mkv")
      ? ("mkv" as const)
      : pickedFile.name.toLowerCase().endsWith(".webm")
        ? ("webm" as const)
        : ("mp4" as const);
    const videoCodec = /hevc|h265/i.test(pickedFile.name) ? "hvc1.2.4.L120.B0" : "avc1.640028";
    return [
      { id: "video", label: "Hình", probe: trackProbe({ kind: "video", codec: videoCodec, container }) },
      { id: "audio", label: "Âm thanh", probe: trackProbe({ kind: "audio", codec: "mp4a.40.2", container }) },
    ];
  }, [pickedFile]);
  // Cần MSE khi đổi track/phụ đề động; ở trang phòng, file được phát qua thẻ video nên mặc định cần MSE.
  const trackCapabilities = useViewerCapabilities(sourceTracks, { needsMse: true });

  useSyncPolicyNotice(sync.syncPolicyChange);
  useInviteNotice(sync.inviteChange);
  const selfViewerId = sync.connection.kind === "joined" ? sync.connection.room.viewerId : null;
  const isHost = sync.connection.kind === "joined" && sync.connection.room.isHost;
  useWaitNotices(sync.wait, sync.waitTimeoutChange, selfViewerId, sync.viewers);
  const secondsLeft = useWaitCountdown(sync.wait, sync.serverNowMs);

  const onPickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      setPickedFile(file);
      setFileUrl((previous) => {
        if (previous) {
          URL.revokeObjectURL(previous);
        }
        return URL.createObjectURL(file);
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
        <Card size="small">
          <Flex align="center" gap="small">
            <Spin size="small" />
            <Typography.Text>Đang kiểm tra link mời Room…</Typography.Text>
          </Flex>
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
                <Typography.Text type="secondary" data-testid="capability-probing-text">
                  Đang dò khả năng phát của trình duyệt trước khi phát (#61)…
                </Typography.Text>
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
            showIcon
            icon={<Spin size="small" />}
            data-testid="capability-probing-alert"
            title="Đang dò khả năng giải mã của máy bạn trước khi phát (#61)…"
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

        <Card size="small" title="Media File">
          <Flex vertical gap="small">
            <Typography.Text type="secondary">
              Tạm thời mỗi Viewer tự chọn cùng một file trên máy mình; phát Media File từ server thuộc #47.
            </Typography.Text>
            <input type="file" accept="video/*" onChange={onPickFile} aria-label="Chọn Media File" />
            {fileUrl && (
              <video
                ref={videoRef}
                src={fileUrl}
                preload="auto"
                playsInline
                style={{ width: "100%", visibility: sync.joining?.hidden ? "hidden" : "visible" }}
                onLoadedData={sync.onVideoLoaded}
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
        <RoomViewersCard viewers={sync.viewers} selfViewerId={selfViewerId} />
        <RoomSettingsCard
          syncPolicy={sync.syncPolicy}
          isHost={isHost}
          onChange={sync.changeSyncPolicy}
          waitTimeoutMs={sync.waitTimeoutMs}
          onChangeWaitTimeout={sync.changeWaitTimeout}
        />
        <ClockStatusCard clock={sync.clock} lastCommand={sync.lastCommand} />
      </Flex>
    </Layout.Content>
  );
}
