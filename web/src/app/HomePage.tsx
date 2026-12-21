import { Badge, Button, Card, Flex, Input, Layout, Space, Typography } from "antd";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

import { extractInviteCodeFromInput } from "~/lib/adminAuth";
import { CreateRoomModal } from "~/modules/room/components/CreateRoomModal";
import { InstanceRoomsCard } from "~/modules/room/components/InstanceRoomsCard";
import { useRoomLobby } from "~/modules/room/room.hooks";
import { ServiceStatusCard } from "~/modules/status/components/ServiceStatusCard";
import { syncColors } from "~/shared/theme/tokens";

export function HomePage() {
  const navigate = useNavigate();
  const [inviteInput, setInviteInput] = useState("");
  const { state, modalOpen, openCreateModal, closeCreateModal, submitCreateRoom, forgetAdminAccess, downloadTimeline } =
    useRoomLobby();

  const handleJoinByInvite = () => {
    const code = extractInviteCodeFromInput(inviteInput);
    if (code) {
      void navigate(`/rooms/${encodeURIComponent(code)}`);
    }
  };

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
          <Card size="small" title="Vào Room bằng link mời">
            <Flex gap="small">
              <Input
                value={inviteInput}
                onChange={(e) => setInviteInput(e.target.value)}
                onPressEnter={handleJoinByInvite}
                placeholder="Dán link mời hoặc mã Room (không cần tài khoản)"
                data-testid="home-join-invite-input"
              />
              <Button
                onClick={handleJoinByInvite}
                disabled={extractInviteCodeFromInput(inviteInput).length === 0}
                data-testid="home-join-invite-btn"
              >
                Vào Room
              </Button>
            </Flex>
          </Card>
          <InstanceRoomsCard
            state={state}
            onOpenCreate={openCreateModal}
            onForgetAdmin={forgetAdminAccess}
            onDownloadTimeline={(roomId) => void downloadTimeline(roomId)}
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
