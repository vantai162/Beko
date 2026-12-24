import { Alert, Button, Card, Checkbox, Flex, Form, Input, InputNumber, Modal, Select, Space, Typography } from "antd";
import { useMemo, useState } from "react";

import { buildCeilingFpsOptions, buildCeilingHeightOptions } from "~/lib/adminAuth";
import type { SourceMediaSummary } from "~/lib/contracts";
import { computeRoomForecast } from "~/lib/scenarios/forecast";
import { defaultSyncPolicyForSource } from "~/lib/source/sourceRules";
import { WaitTimeoutInput } from "~/shared/components/WaitTimeoutInput";
import { DEFAULT_WAIT_TIMEOUT_MS } from "~/lib/sync/waitForAll";
import { SourceDeliverySelector, type SourceDeliveryDraft } from "~/modules/room/components/SourceDeliverySelector";
import type { CreateRoomFormInput, RoomLobbyState } from "~/modules/room/room.types";
import { tabularNums } from "~/shared/theme/tokens";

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
  const [sourceDraft, setSourceDraft] = useState<SourceDeliveryDraft>({
    source: "mediaFile",
    deliveryMode: "clientPlayback",
    playoutPriority: null,
    target: "",
  });

  const effectiveHeight = ceiling ? Math.min(selectedHeight ?? ceiling.maxHeight, ceiling.maxHeight) : 1080;
  const effectiveFps = ceiling ? Math.min(selectedFps ?? ceiling.maxFps, ceiling.maxFps) : 60;

  const selectedAnalysis = useMemo((): SourceMediaSummary | null => {
    if (sourceDraft.source !== "mediaFile" || !sourceDraft.target.trim()) {
      return null;
    }
    const found = state.libraryFiles.find((f) => f.path === sourceDraft.target.trim());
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
  }, [sourceDraft.source, sourceDraft.target, state.libraryFiles]);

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

  const heightOptions = useMemo(() => (ceiling ? buildCeilingHeightOptions(ceiling) : []), [ceiling]);
  const fpsOptions = useMemo(() => (ceiling ? buildCeilingFpsOptions(ceiling) : []), [ceiling]);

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

  return (
    <Modal
      open={open}
      width={820}
      title="Tạo Room mới"
      okText="Tạo Room (làm Host)"
      cancelText="Huỷ"
      confirmLoading={state.creating}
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

        <Form.Item
          label="Wait for All: chờ người đang lag tối đa"
          extra={`Sync Policy mặc định cho Source này: ${
            defaultSyncPolicyForSource(sourceDraft.source) === "degradeThenSkip" ? "Degrade then Skip" : "Wait for All"
          }. Đổi được giữa chừng trong Room.`}
        >
          <WaitTimeoutInput valueMs={waitTimeoutMs} onChange={setWaitTimeoutMs} />
        </Form.Item>

        <Card size="small" title="Chọn Source & Delivery Mode" style={{ marginBottom: 16 }}>
          <SourceDeliverySelector
            value={sourceDraft}
            libraryFiles={state.libraryFiles}
            roomForecast={roomForecast}
            onChange={setSourceDraft}
          />
        </Card>

        {ceiling && (
          <Flex vertical gap="small">
            <Flex gap="small">
              <Form.Item label="Trần độ phân giải Room" style={{ flex: 1, marginBottom: 8 }}>
                <Select
                  value={effectiveHeight}
                  onChange={setSelectedHeight}
                  data-testid="room-ceiling-height-select"
                  options={heightOptions.map((opt) => ({
                    value: opt.value,
                    disabled: !opt.enabled,
                    label: opt.enabled ? opt.label : `${opt.label} (Khoá: ${opt.lockedReason})`,
                  }))}
                />
              </Form.Item>

              <Form.Item label="Trần fps Room" style={{ flex: 1, marginBottom: 8 }}>
                <Select
                  value={effectiveFps}
                  onChange={setSelectedFps}
                  data-testid="room-ceiling-fps-select"
                  options={fpsOptions.map((opt) => ({
                    value: opt.value,
                    disabled: !opt.enabled,
                    label: opt.enabled ? opt.label : `${opt.label} (Khoá: ${opt.lockedReason})`,
                  }))}
                />
              </Form.Item>
            </Flex>

            <Form.Item label={`Upload dự phòng cho Room (tối đa còn lại ${remainingUpload.toFixed(1)} Mbit/s)`}>
              <InputNumber
                min={0}
                max={remainingUpload}
                step={5}
                value={reservedUploadMbps}
                onChange={(val) => setReservedUploadMbps(typeof val === "number" ? val : 0)}
                suffix="Mbit/s"
                style={{ width: "100%" }}
              />
            </Form.Item>

            <Typography.Text type="secondary" style={tabularNums}>
              Các Room trên instance này dùng chung Quality Ceiling ({ceiling.maxHeight}p · {ceiling.maxFps} fps) và
              ngân sách upload {ceiling.totalUploadMbps.toFixed(1)} Mbit/s.
            </Typography.Text>
          </Flex>
        )}
      </Form>
    </Modal>
  );
}
