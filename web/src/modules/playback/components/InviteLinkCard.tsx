import { App, Button, Card, Flex, Space, Typography } from "antd";
import { useState } from "react";

import { buildInviteUrl, isThisMachineOnlyUrl } from "~/lib/adminAuth";
import { copyText } from "~/lib/copyText";
import { LocalInviteWarning } from "~/shared/components/LocalInviteWarning";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";
import { tabularNums } from "~/shared/theme/tokens";

type InviteLinkCardProps = {
  inviteCode: string;
  publicUrl: string | null;
  isHost: boolean;
  inviteRotatedForRoom: boolean;
  onRotateInvite: () => Promise<string>;
};

export function InviteLinkCard({
  inviteCode,
  publicUrl,
  isHost,
  inviteRotatedForRoom,
  onRotateInvite,
}: InviteLinkCardProps) {
  const { message } = App.useApp();
  const [rotating, setRotating] = useState(false);

  const inviteUrl = buildInviteUrl(inviteCode, publicUrl);
  const showShareableUrl = isHost || !inviteRotatedForRoom;

  const handleCopy = async () => {
    try {
      await copyText(inviteUrl);
      void message.success("Đã copy link mời Room.");
    } catch {
      void message.error("Không copy được vào clipboard; hãy copy trực tiếp link bên dưới.");
    }
  };

  const handleRotate = async () => {
    setRotating(true);
    try {
      await onRotateInvite();
      void message.success("Đã đổi link mời mới. Link cũ không còn hiệu lực.");
    } catch {
      void message.error("Không đổi được link mời.");
    } finally {
      setRotating(false);
    }
  };

  return (
    <Card size="small" title="Link mời Room">
      <Flex justify="space-between" align="center" wrap gap="small">
        <Flex vertical gap={4}>
          {showShareableUrl ? (
            <Typography.Text code style={tabularNums} data-testid="room-invite-url">
              {inviteUrl}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary" data-testid="room-invite-rotated-notice">
              Host đã đổi link mời mới — link bạn dùng để vào trước đó không còn hiệu lực.
            </Typography.Text>
          )}
          <Typography.Text type="secondary">
            Chỉ cần mở link và nhập tên hiển thị để vào Room (không cần tài khoản).
          </Typography.Text>
          {showShareableUrl && isThisMachineOnlyUrl(inviteUrl) && <LocalInviteWarning />}
        </Flex>
        <Space wrap>
          {showShareableUrl && (
            <Button onClick={() => void handleCopy()} data-testid="copy-invite-btn">
              Copy link mời
            </Button>
          )}
          <Flex vertical gap={2}>
            <Button
              disabled={!isHost}
              loading={rotating}
              onClick={() => void handleRotate()}
              data-testid="rotate-invite-btn"
            >
              Đổi link mời
            </Button>
            {rotating && <LoadingStageNote stage="inviteRotating" />}
            {!isHost && (
              <Typography.Text type="secondary" data-testid="rotate-invite-locked-reason">
                Bị khoá: chỉ Host đổi được link mời.
              </Typography.Text>
            )}
          </Flex>
        </Space>
      </Flex>
    </Card>
  );
}
