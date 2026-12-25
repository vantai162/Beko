import { Button, Card, Flex, List, Space, Tag, Tooltip, Typography } from "antd";

import type { RoomViewer } from "~/lib/contracts";
import { VIEWER_STATE_META, formatViewerChipTooltip } from "~/lib/playback/viewerQuality";
import { tabularNums } from "~/shared/theme/tokens";

type RoomViewersCardProps = {
  viewers: RoomViewer[];
  selfViewerId: string | null;
  selfIsHost: boolean;
  onTransferHost: (targetViewerId: string) => Promise<void>;
};

// Danh sách mọi người trong phòng kèm chip trạng thái, tooltip chất lượng và nút chuyển quyền Host (sync-policy.md
// mục 18, quality.md mục 21, user-journey.md mục 2).
export function RoomViewersCard({ viewers, selfViewerId, selfIsHost, onTransferHost }: RoomViewersCardProps) {
  return (
    <Card size="small" title="Mọi người trong phòng" data-testid="room-viewers-card">
      <List
        size="small"
        dataSource={viewers}
        locale={{ emptyText: "Chưa có ai" }}
        renderItem={(viewer) => {
          const meta = VIEWER_STATE_META[viewer.state];
          const tooltipText = formatViewerChipTooltip(viewer);
          const showTransfer = viewer.viewerId !== selfViewerId && !viewer.isHost;
          const transferReason = !selfIsHost
            ? "Bị khoá: chỉ Host chuyển được quyền Host"
            : !viewer.online
              ? "Bị khoá: Viewer đang mất kết nối"
              : "Chuyển quyền Host cho người này";
          return (
            <List.Item
              data-testid="room-viewer"
              data-viewer-state={viewer.online ? viewer.state : "offline"}
              data-viewer-quality={viewer.quality?.label ?? ""}
            >
              <Flex justify="space-between" align="center" wrap gap="small" style={{ width: "100%" }}>
                <Typography.Text type={viewer.online ? undefined : "secondary"}>
                  {viewer.displayName}
                  {viewer.isHost && " · Host"}
                  {viewer.viewerId === selfViewerId && " (bạn)"}
                </Typography.Text>

                <Space size="small" wrap>
                  {viewer.quality && (
                    <Typography.Text
                      type={viewer.quality.degraded ? "warning" : "secondary"}
                      style={tabularNums}
                      data-testid="viewer-quality-label"
                    >
                      {viewer.quality.label}
                    </Typography.Text>
                  )}
                  <Tooltip title={tooltipText}>
                    {viewer.online ? (
                      <Tag color={meta.color} tabIndex={0} aria-label={tooltipText} data-testid="viewer-state-chip">
                        {meta.label}
                      </Tag>
                    ) : (
                      <Tag tabIndex={0} aria-label={tooltipText} data-testid="viewer-state-chip">
                        Mất kết nối
                      </Tag>
                    )}
                  </Tooltip>
                  {showTransfer && (
                    <Tooltip title={transferReason}>
                      <Button
                        size="small"
                        disabled={!selfIsHost || !viewer.online}
                        onClick={() => void onTransferHost(viewer.viewerId).catch(() => undefined)}
                        data-testid="transfer-host-btn"
                      >
                        Chuyển Host
                      </Button>
                    </Tooltip>
                  )}
                </Space>
              </Flex>
            </List.Item>
          );
        }}
      />
    </Card>
  );
}
