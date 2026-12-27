import { Alert, App, Button, Card, Descriptions, Flex, Space, Tag, Typography } from "antd";
import { Link } from "react-router";

import { buildInviteUrl, isThisMachineOnlyUrl } from "~/lib/adminAuth";
import { copyText } from "~/lib/copyText";
import type { RoomLobbyState } from "~/modules/room/room.types";
import { UploadBudgetCard } from "~/modules/room/components/UploadBudgetCard";
import { LocalInviteWarning } from "~/shared/components/LocalInviteWarning";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";
import { syncColors, tabularNums } from "~/shared/theme/tokens";

type InstanceRoomsCardProps = {
  state: RoomLobbyState;
  onOpenCreate: () => void;
  onForgetAdmin: () => void;
  onDownloadTimeline: (roomId: string) => void;
  onSetUploadOverride: (mbps: number | null) => Promise<boolean>;
  onRecordUploadMeasurement: (mbps: number) => Promise<boolean>;
};

export function InstanceRoomsCard({
  state,
  onOpenCreate,
  onForgetAdmin,
  onDownloadTimeline,
  onSetUploadOverride,
  onRecordUploadMeasurement,
}: InstanceRoomsCardProps) {
  const { message } = App.useApp();
  if (state.loadingOverview) {
    return (
      <Card size="small" title="Instance & Room">
        <LoadingStageNote stage="instanceOverview" />
      </Card>
    );
  }

  if (state.overviewError || !state.overview) {
    return (
      <Card size="small" title="Instance & Room">
        <Alert
          type="warning"
          showIcon
          title={state.overviewError ?? "Không đọc được cấu hình instance từ coordinator."}
        />
      </Card>
    );
  }

  const { overview, rememberedAdmin, lastCreatedRoom } = state;

  const handleCopyInviteUrl = async (inviteCode: string) => {
    try {
      await copyText(buildInviteUrl(inviteCode, overview.publicUrl));
      void message.success("Đã copy link mời Room.");
    } catch {
      void message.error("Không copy được link mời.");
    }
  };

  return (
    <Flex vertical gap="small">
      {lastCreatedRoom && (
        <Alert
          type="success"
          showIcon
          data-testid="created-room-banner"
          title={`Đã tạo ${lastCreatedRoom.room.name} · Host: ${lastCreatedRoom.room.hostDisplayName}`}
          description={
            <Space vertical size={4}>
              <Space wrap size="small">
                <Typography.Text>Link mời:</Typography.Text>
                <Typography.Text code data-testid="created-invite-code">
                  {buildInviteUrl(lastCreatedRoom.room.inviteCode, overview.publicUrl)}
                </Typography.Text>
                <Button
                  size="small"
                  onClick={() => void handleCopyInviteUrl(lastCreatedRoom.room.inviteCode)}
                  data-testid="home-copy-invite-btn"
                >
                  Copy link
                </Button>
                <Link to={`/rooms/${lastCreatedRoom.room.inviteCode}`}>Vào Room</Link>
              </Space>
              {isThisMachineOnlyUrl(buildInviteUrl(lastCreatedRoom.room.inviteCode, overview.publicUrl)) && (
                <LocalInviteWarning />
              )}
              <Typography.Text type="secondary" style={tabularNums}>
                Trần Room: {lastCreatedRoom.room.ceiling.maxHeight}p · {lastCreatedRoom.room.ceiling.maxFps} fps · giữ
                chỗ {lastCreatedRoom.room.ceiling.reservedUploadMbps} Mbit/s
              </Typography.Text>
            </Space>
          }
        />
      )}

      <Card
        size="small"
        title="Instance · Quality Ceiling & Upload dùng chung"
        extra={
          <Space size="small">
            {rememberedAdmin ? (
              <Button size="small" onClick={onForgetAdmin} data-testid="forget-admin-btn">
                Xoá quyền admin đã nhớ
              </Button>
            ) : (
              <Tag>Chưa nhớ quyền admin</Tag>
            )}
            <Link to="/library">
              <Button size="small" data-testid="open-library-btn">
                Library
              </Button>
            </Link>
            <Button size="small" type="primary" onClick={onOpenCreate} data-testid="card-create-room-btn">
              Tạo Room
            </Button>
          </Space>
        }
      >
        <Flex vertical gap="small">
          {!overview.adminPasswordConfigured && (
            <Alert
              type="warning"
              showIcon
              title="BEKO_ADMIN_PASSWORD chưa được đặt trên coordinator"
              description="Không thể tạo Room cho tới khi người quản trị đặt BEKO_ADMIN_PASSWORD qua biến môi trường."
            />
          )}

          <Descriptions size="small" column={2}>
            <Descriptions.Item label="Quality Ceiling instance">
              <Typography.Text style={tabularNums} data-testid="instance-ceiling-spec">
                {overview.ceiling.maxHeight}p · {overview.ceiling.maxFps} fps
              </Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="Upload server dùng chung">
              <Typography.Text style={tabularNums} data-testid="instance-upload-usage">
                {overview.usage.usedUploadMbps.toFixed(1)} / {overview.ceiling.totalUploadMbps.toFixed(1)} Mbit/s
              </Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="Room đang chạy">
              <Typography.Text style={tabularNums} data-testid="instance-room-count">
                {overview.usage.activeRoomCount} / {overview.usage.maxConcurrentRooms}
              </Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="Luồng mã hoá lại">
              <Typography.Text style={tabularNums}>
                {overview.usage.usedEncodeSlots} / {overview.ceiling.maxConcurrentEncodeSlots}
              </Typography.Text>
            </Descriptions.Item>
            {overview.roomExpiryMs !== undefined && (
              <Descriptions.Item label="Hết hạn khi không có người">
                <Typography.Text style={tabularNums}>
                  {overview.roomExpiryMs <= 0
                    ? "Tắt"
                    : overview.roomExpiryMs >= 3_600_000
                      ? `${Math.round(overview.roomExpiryMs / 3_600_000)} giờ`
                      : `${Math.max(1, Math.round(overview.roomExpiryMs / 1000))} giây`}
                </Typography.Text>
              </Descriptions.Item>
            )}
          </Descriptions>

          <UploadBudgetCard
            overview={overview}
            canEdit={rememberedAdmin !== null}
            onSetOverride={onSetUploadOverride}
            onRecordMeasurement={onRecordUploadMeasurement}
          />

          {overview.usage.remainingEncodeSlots === 0 && (
            <Alert
              type="info"
              showIcon
              data-testid="encode-slots-exhausted"
              title="Đã dùng hết luồng mã hoá lại"
              description="Không ai phải chờ: Viewer đến sau dùng chung Variant đang chạy, không cao hơn mức máy họ xem được, kèm lý do; nếu không có mức phù hợp thì Degrade then Skip lo."
            />
          )}

          {overview.rooms.length === 0 ? (
            <Typography.Text type="secondary">Chưa có Room nào đang chạy trên instance này.</Typography.Text>
          ) : (
            <Flex vertical gap="small" data-testid="active-rooms-list">
              {overview.rooms.map((room) => (
                <Card key={room.roomId} size="small">
                  <Flex justify="space-between" align="center" wrap gap="small">
                    <Space size="small">
                      <Tag color={syncColors.ok}>Host: {room.hostDisplayName}</Tag>
                      <Typography.Text strong>{room.name}</Typography.Text>
                    </Space>
                    <Typography.Text type="secondary" style={tabularNums}>
                      {room.ceiling.maxHeight}p · {room.ceiling.maxFps} fps · {room.usedUploadMbps.toFixed(1)} Mbit/s
                    </Typography.Text>
                    <Button
                      size="small"
                      disabled={!rememberedAdmin}
                      title={rememberedAdmin ? undefined : "Cần quyền admin đã nhớ"}
                      onClick={() => onDownloadTimeline(room.roomId)}
                    >
                      Tải timeline
                    </Button>
                  </Flex>
                </Card>
              ))}
            </Flex>
          )}
        </Flex>
      </Card>
    </Flex>
  );
}
