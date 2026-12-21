import { CopyOutlined } from "@ant-design/icons";
import { Alert, App, Button, Card, Flex, Layout, Typography } from "antd";
import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { useParams } from "react-router";

import { loadViewerIdentity } from "~/lib/adminAuth";
import { trackProbe } from "~/lib/playback/capability";
import { canControlPlayback, canForceRun } from "~/lib/sync/waitForAll";
import { ClockStatusCard } from "~/modules/playback/components/ClockStatusCard";
import { JoiningNotice } from "~/modules/playback/components/JoiningNotice";
import { PlaybackControls } from "~/modules/playback/components/PlaybackControls";
import { RoomSettingsCard } from "~/modules/playback/components/RoomSettingsCard";
import { RoomViewersCard } from "~/modules/playback/components/RoomViewersCard";
import { ViewerCapabilityCard } from "~/modules/playback/components/ViewerCapabilityCard";
import { WaitBanner } from "~/modules/playback/components/WaitBanner";
import {
  usePlaybackSync,
  useSyncPolicyNotice,
  useWaitCountdown,
  useWaitNotices,
} from "~/modules/playback/playback.hooks";
import { useViewerCapabilities } from "~/modules/player/player.hooks";

export function RoomPlaybackPage() {
  const { inviteCode = "" } = useParams();
  const { message } = App.useApp();
  const { displayName } = loadViewerIdentity();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const sync = usePlaybackSync(inviteCode, displayName, videoRef);
  useSyncPolicyNotice(sync.syncPolicyChange);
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
  const capabilities = useViewerCapabilities(sourceTracks, { needsMse: true });

  const joined = sync.connection.kind === "joined";
  const canControl = joined && canControlPlayback(sync.playbackControl, isHost);
  const controlsDisabledReason = !joined
    ? "Chưa vào Room"
    : !canControl
      ? "Playback Control là Host Only: chỉ Host điều khiển Play, Pause và Seek."
      : null;

  const onCopyInviteLink = () => {
    const inviteUrl = `${window.location.origin}/rooms/${encodeURIComponent(inviteCode)}`;
    navigator.clipboard
      .writeText(inviteUrl)
      .then(() => void message.success("Đã copy link mời Room"))
      .catch(() => void message.error("Không copy được link mời Room"));
  };

  return (
    <Layout.Content style={{ padding: 24, maxWidth: 960, margin: "0 auto", width: "100%" }}>
      <Flex vertical gap="middle">
        <Flex justify="space-between" align="center" wrap gap="small">
          <Typography.Title level={3} style={{ margin: 0 }}>
            {sync.connection.kind === "joined" ? sync.connection.room.name : "Room"}
          </Typography.Title>
          {inviteCode && (
            <Button icon={<CopyOutlined />} onClick={onCopyInviteLink} data-testid="copy-invite-link">
              Copy link mời
            </Button>
          )}
        </Flex>
        {sync.connection.kind === "error" && (
          <Alert type="error" showIcon title={`Không vào được Room: ${sync.connection.message}`} />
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
              disabled={!canControl}
              disabledReason={controlsDisabledReason}
              onPlay={sync.play}
              onPause={sync.pause}
              onSeek={sync.seek}
            />
          </Flex>
        </Card>
        <ViewerCapabilityCard model={capabilities} />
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
