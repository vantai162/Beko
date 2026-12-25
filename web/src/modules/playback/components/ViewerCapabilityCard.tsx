import { Alert, Card, Flex, Space, Tag, Typography } from "antd";

import type { ViewerCapabilitiesViewModel } from "~/modules/player/player.hooks";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";

type ViewerCapabilityCardProps = {
  model: ViewerCapabilitiesViewModel;
};

// Playback Method của máy đang xem, cho từng track của Source đang mở (#105, quality.md mục 10). Khi không Direct
// Play, lý do cụ thể hiện ngay cạnh nhãn: khoá kèm lý do, không ẩn lựa chọn.
export function ViewerCapabilityCard({ model }: ViewerCapabilityCardProps) {
  if (model.pending) {
    return (
      <Card size="small" title="Cách phát trên máy này">
        <LoadingStageNote stage="trackCapabilities" />
      </Card>
    );
  }

  if (model.tracks.length === 0 && !model.error) {
    return null;
  }

  return (
    <Card size="small" title="Cách phát trên máy này">
      <Flex vertical gap="small">
        {model.error && <Alert type="error" showIcon title="Không dò được khả năng phát" description={model.error} />}
        {model.tracks.map((track) => (
          <Flex vertical key={track.id} gap={4}>
            <Space size="small" wrap>
              <Typography.Text strong>{track.label}</Typography.Text>
              <Tag color={track.degraded ? "warning" : "success"}>{track.methodLabel}</Tag>
              {track.hdr.sourceHdr !== "sdr" && (
                <Tag color={track.hdr.mode === "server" ? "warning" : "processing"}>{track.hdr.label}</Tag>
              )}
              <Typography.Text type="secondary" code>
                {track.mime}
              </Typography.Text>
            </Space>
            <Typography.Text type="secondary">{track.reason}</Typography.Text>
            {track.hdr.sourceHdr !== "sdr" && (
              <Typography.Text type="secondary">
                {track.hdr.reason}
                {track.hdr.serverOption?.lockedReason
                  ? ` (Tuỳ chọn Server tone-mapping đang khoá: ${track.hdr.serverOption.lockedReason})`
                  : ""}
              </Typography.Text>
            )}
          </Flex>
        ))}
      </Flex>
    </Card>
  );
}
