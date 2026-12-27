import { Alert, Button, Card, Checkbox, Flex, Form, Input, Modal, Space } from "antd";
import { useMemo, useState } from "react";

import type {
  PlaybackControl,
  PlayoutPriority,
  RoomQualityCeiling,
  SourceMediaSummary,
  SyncPolicy,
} from "~/lib/contracts";
import { DEFAULT_PLAYBACK_CONTROL, resolveSyncPolicyForSourceChange } from "~/lib/roomSettings";
import { formatExternalUrlSelectionHint, parseExternalUrlTarget } from "~/lib/external/externalUrl";
import { findAnalysis, needsAnalysis } from "~/lib/library";
import { computeRoomForecast } from "~/lib/scenarios/forecast";
import { defaultSyncPolicyForSource, isLiveSourceKind } from "~/lib/source/sourceRules";
import { DEFAULT_WAIT_TIMEOUT_MS } from "~/lib/sync/waitForAll";
import { RoomSettingsFields } from "~/modules/room/components/RoomSettingsFields";
import { SourceDeliverySelector, type SourceDeliveryDraft } from "~/modules/room/components/SourceDeliverySelector";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";
import type { CreateRoomFormInput, RoomLobbyState } from "~/modules/room/room.types";

type CreateRoomModalProps = {
  open: boolean;
  state: RoomLobbyState;
  onCancel: () => void;
  onForgetAdmin: () => void;
  onSubmit: (input: CreateRoomFormInput) => Promise<void>;
};

export function CreateRoomModal({ open, state, onCancel, onForgetAdmin, onSubmit }: CreateRoomModalProps) {
  const ceiling = state.overview?.ceiling;
  const remainingUpload = state.overview?.usage.remainingUploadMbps ?? 100;

  const [adminPassword, setAdminPassword] = useState("");
  const [rememberAdmin, setRememberAdmin] = useState(true);
  const [roomName, setRoomName] = useState("");
  const [hostDisplayName, setHostDisplayName] = useState(state.initialHostDisplayName);
  const [selectedHeight, setSelectedHeight] = useState<number | null>(null);
  const [selectedFps, setSelectedFps] = useState<number | null>(null);
  const [reservedUploadMbps, setReservedUploadMbps] = useState<number>(0);
  const [waitTimeoutMs, setWaitTimeoutMs] = useState(DEFAULT_WAIT_TIMEOUT_MS);
  const [playbackControl, setPlaybackControl] = useState<PlaybackControl>(DEFAULT_PLAYBACK_CONTROL);
  const [syncPolicy, setSyncPolicy] = useState<SyncPolicy>("waitForAll");
  const [sourceDraft, setSourceDraft] = useState<SourceDeliveryDraft>({
    source: "mediaFile",
    deliveryMode: "clientPlayback",
    playoutPriority: null,
    target: "",
  });

  const effectiveHeight = ceiling ? Math.min(selectedHeight ?? ceiling.maxHeight, ceiling.maxHeight) : 1080;
  const effectiveFps = ceiling ? Math.min(selectedFps ?? ceiling.maxFps, ceiling.maxFps) : 60;
  const roomCeilingDraft: RoomQualityCeiling = useMemo(
    () => ({ maxHeight: effectiveHeight, maxFps: effectiveFps, reservedUploadMbps }),
    [effectiveFps, effectiveHeight, reservedUploadMbps],
  );

  const selectedAnalysis = useMemo((): SourceMediaSummary | null => {
    if (sourceDraft.source !== "mediaFile" || !sourceDraft.target.trim()) {
      return null;
    }
    const found = findAnalysis(sourceDraft.target.trim(), state.library);
    if (!found) {
      return null;
    }
    return {
      path: found.path,
      formatName: found.formatName,
      durationMs: found.durationMs,
      fps: found.fps,
      video: found.video,
      audio: found.audio,
      warnings: found.warnings,
    };
  }, [sourceDraft.source, sourceDraft.target, state.library]);

  const roomForecast = useMemo(
    () =>
      computeRoomForecast({
        source: sourceDraft.source,
        deliveryMode: sourceDraft.deliveryMode,
        playoutPriority: sourceDraft.playoutPriority,
        mediaSummary: selectedAnalysis,
        overview: state.overview,
        viewers: [],
        viewerCapabilities: [],
        skewSummary: null,
      }),
    [selectedAnalysis, sourceDraft.deliveryMode, sourceDraft.playoutPriority, sourceDraft.source, state.overview],
  );

  const handleSourceDraftChange = (next: SourceDeliveryDraft) => {
    const liveChanged = isLiveSourceKind(next.source) !== isLiveSourceKind(sourceDraft.source);
    const nextPolicy = liveChanged
      ? defaultSyncPolicyForSource(next.source)
      : resolveSyncPolicyForSourceChange(next.source, next.playoutPriority, syncPolicy);
    setSourceDraft(next);
    setSyncPolicy(nextPolicy);
  };

  const handlePlayoutPriorityChange = (priority: PlayoutPriority) => {
    const nextSourceDraft: SourceDeliveryDraft = { ...sourceDraft, playoutPriority: priority };
    setSourceDraft(nextSourceDraft);
    setSyncPolicy((prev) => resolveSyncPolicyForSourceChange(sourceDraft.source, priority, prev));
  };

  const handleCeilingChange = (next: RoomQualityCeiling) => {
    setSelectedHeight(next.maxHeight);
    setSelectedFps(next.maxFps);
    setReservedUploadMbps(next.reservedUploadMbps);
  };

  const handleOk = async () => {
    const passwordToSend = adminPassword;
    setAdminPassword("");
    await onSubmit({
      adminPassword: passwordToSend,
      rememberAdmin,
      roomName,
      hostDisplayName,
      maxHeight: effectiveHeight,
      maxFps: effectiveFps,
      reservedUploadMbps,
      waitTimeoutMs,
      playbackControl,
      syncPolicy,
      source: sourceDraft.source,
      deliveryMode: sourceDraft.deliveryMode,
      playoutPriority: sourceDraft.playoutPriority,
      sourceTarget: sourceDraft.target,
    });
  };

  const handleCancel = () => {
    setAdminPassword("");
    onCancel();
  };

  const externalHint =
    sourceDraft.source === "externalUrl"
      ? formatExternalUrlSelectionHint(parseExternalUrlTarget(sourceDraft.target))
      : null;

  return (
    <Modal
      open={open}
      width={820}
      title="Tạo Room mới"
      okText="Tạo Room (làm Host)"
      cancelText="Huỷ"
      confirmLoading={state.creating}
      okButtonProps={{ disabled: externalHint?.status === "error" }}
      onCancel={handleCancel}
      onOk={() => void handleOk()}
    >
      <Form layout="vertical">
        {state.createError && (
          <Alert
            type="error"
            showIcon
            data-testid="create-room-error"
            title={state.createError.message}
            style={{ marginBottom: 16 }}
          />
        )}

        {state.rememberedAdmin ? (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            data-testid="remembered-admin-notice"
            title="Đang dùng quyền admin đã nhớ trên trình duyệt này"
            description={
              <Button size="small" onClick={onForgetAdmin} data-testid="modal-forget-admin-btn">
                Xoá quyền admin đã nhớ để nhập password khác
              </Button>
            }
          />
        ) : (
          <Space vertical size="small" style={{ width: "100%", marginBottom: 16 }}>
            <Form.Item label="Admin password" required style={{ marginBottom: 4 }}>
              <Input.Password
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="Nhập BEKO_ADMIN_PASSWORD của instance"
                autoComplete="current-password"
                data-testid="admin-password-input"
              />
            </Form.Item>
            <Checkbox
              checked={rememberAdmin}
              onChange={(e) => setRememberAdmin(e.target.checked)}
              data-testid="remember-admin-checkbox"
            >
              Nhớ quyền admin trên trình duyệt này để lần sau không phải gõ lại
            </Checkbox>
          </Space>
        )}

        <Form.Item label="Tên hiển thị của bạn (Host)">
          <Input
            value={hostDisplayName}
            onChange={(e) => setHostDisplayName(e.target.value)}
            placeholder="Host"
            data-testid="host-display-name-input"
          />
        </Form.Item>

        <Form.Item label="Tên Room (tuỳ chọn)">
          <Input
            value={roomName}
            onChange={(e) => setRoomName(e.target.value)}
            placeholder="Ví dụ: Phim tối thứ bảy"
            data-testid="room-name-input"
          />
        </Form.Item>

        <Flex vertical gap="middle">
          <Card size="small" title="Chọn Source & Delivery Mode">
            <Flex vertical gap="small">
              <SourceDeliverySelector
                value={sourceDraft}
                library={state.library}
                prosConsOpen
                roomForecast={roomForecast}
                showPlayoutPriority={false}
                onChange={handleSourceDraftChange}
              />
              {externalHint && (
                <Alert
                  type={externalHint.status}
                  showIcon
                  data-testid="create-room-external-hint"
                  title={externalHint.text}
                />
              )}
            </Flex>
          </Card>

          <Card size="small" title="Room Settings (cài đặt khi tạo Room)">
            <RoomSettingsFields
              source={sourceDraft.source}
              syncPolicy={syncPolicy}
              waitTimeoutMs={waitTimeoutMs}
              playbackControl={playbackControl}
              playoutPriority={sourceDraft.playoutPriority}
              ceiling={roomCeilingDraft}
              instanceCeiling={ceiling ?? null}
              maxUploadInput={remainingUpload}
              canEdit
              onSyncPolicyChange={setSyncPolicy}
              onWaitTimeoutChange={setWaitTimeoutMs}
              onPlaybackControlChange={setPlaybackControl}
              onPlayoutPriorityChange={handlePlayoutPriorityChange}
              onCeilingDraftChange={handleCeilingChange}
            />
          </Card>
          {state.creating && needsAnalysis(sourceDraft.source, sourceDraft.target.trim(), state.library) && (
            <LoadingStageNote stage="libraryAnalysis" />
          )}
        </Flex>
      </Form>
    </Modal>
  );
}
