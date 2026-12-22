import { Card, Flex, List, Tag, Typography } from "antd";

import type { RoomViewer, ViewerState } from "~/lib/contracts";

type RoomViewersCardProps = { viewers: RoomViewer[]; selfViewerId: string | null };

// Chip trạng thái của sync-policy.md (Gợi ý cho team); màu theo preset của antd, lấy từ token của theme.
const stateTags: Record<ViewerState, { label: string; color: string; hint: string }> = {
  inSync: { label: "In sync", color: "success", hint: "đang khớp với phòng" },
  correcting: { label: "Correcting", color: "warning", hint: "máy đang tự kéo về nhịp phòng" },
  lagging: { label: "Lagging", color: "error", hint: "đứng hình hoặc lệch quá lâu" },
  joining: { label: "Joining", color: "processing", hint: "đang nạp để nhập vào phòng" },
  away: { label: "Away", color: "default", hint: "đang ở tab khác, vẫn nghe tiếng" },
};

export function RoomViewersCard({ viewers, selfViewerId }: RoomViewersCardProps) {
  return (
    <Card size="small" title="Mọi người trong phòng">
      <List
        size="small"
        dataSource={viewers}
        locale={{ emptyText: "Chưa có ai" }}
        renderItem={(viewer) => {
          const tag = stateTags[viewer.state];
          return (
            <List.Item data-testid="room-viewer" data-viewer-state={viewer.online ? viewer.state : "offline"}>
              <Flex justify="space-between" align="center" style={{ width: "100%" }}>
                <Typography.Text type={viewer.online ? undefined : "secondary"}>
                  {viewer.displayName}
                  {viewer.isHost && " · Host"}
                  {viewer.viewerId === selfViewerId && " (bạn)"}
                </Typography.Text>
                {viewer.online ? (
                  <Tag color={tag.color} title={tag.hint}>
                    {tag.label}
                  </Tag>
                ) : (
                  <Tag title="mất kết nối; vào lại sẽ giữ tên và vai trò">Mất kết nối</Tag>
                )}
              </Flex>
            </List.Item>
          );
        }}
      />
    </Card>
  );
}
