import { Badge, Button, Card, Flex, Layout, Space, Typography } from "antd";
import { Link } from "react-router";

import { useEffect, useState } from "react";

import { CreateRoomModal } from "~/modules/room/components/CreateRoomModal";
import { InstanceRoomsCard } from "~/modules/room/components/InstanceRoomsCard";
import { PerceivedSkewSettingsCard } from "~/modules/player/components/PerceivedSkewSettingsCard";
import { useRoomLobby } from "~/modules/room/room.hooks";
import { ServiceStatusCard } from "~/modules/status/components/ServiceStatusCard";
import { syncColors } from "~/shared/theme/tokens";

export function HomePage() {
  const {
    state,
    modalOpen,
    openCreateModal,
    closeCreateModal,
    submitCreateRoom,
    forgetAdminAccess,
    downloadTimeline,
    setUploadOverrideMbps,
    recordUploadMeasurement,
  } = useRoomLobby();
  const [audioContext] = useState<AudioContext | null>(() =>
    typeof AudioContext === "undefined" ? null : new AudioContext(),
  );

  useEffect(() => {
    return () => {
      if (audioContext) {
        void audioContext.close().catch(() => {});
      }
    };
  }, [audioContext]);

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Content>
        <Flex
          vertical
          justify="center"
          gap="large"
          style={{ maxWidth: 640, minHeight: "100vh", margin: "0 auto", padding: 24 }}
        >
          <Typography.Text strong type="secondary">
            BEKO
          </Typography.Text>
          <Typography.Title style={{ margin: 0 }}>Watch Party độ trễ thấp</Typography.Title>
          <Typography.Text type="secondary">Mọi người thấy cùng một khung hình cùng lúc.</Typography.Text>
          <Card size="small">
            <Flex gap="middle">
              <Badge color={syncColors.ok} text="đồng bộ" />
              <Badge color={syncColors.adjusting} text="đang chỉnh" />
              <Badge color={syncColors.off} text="lệch" />
            </Flex>
          </Card>
          <ServiceStatusCard />
          <PerceivedSkewSettingsCard audioContext={audioContext} device={null} />
          <InstanceRoomsCard
            state={state}
            onOpenCreate={openCreateModal}
            onForgetAdmin={forgetAdminAccess}
            onDownloadTimeline={(roomId) => void downloadTimeline(roomId)}
            onSetUploadOverride={setUploadOverrideMbps}
            onRecordUploadMeasurement={recordUploadMeasurement}
          />
          <Space wrap>
            <Button type="primary" size="large" onClick={openCreateModal}>
              Tạo phòng
            </Button>
            <Link to="/away">
              <Button size="large" data-testid="nav-away-link">
                Chế độ ẩn tab (Away)
              </Button>
            </Link>
          </Space>
          <CreateRoomModal
            open={modalOpen}
            state={state}
            onCancel={closeCreateModal}
            onForgetAdmin={forgetAdminAccess}
            onSubmit={submitCreateRoom}
          />
        </Flex>
      </Layout.Content>
    </Layout>
  );
}
