import { Badge, Card, Descriptions, Typography } from "antd";

import { useServiceStatus } from "~/modules/status/status.hooks";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";
import { syncColors, tabularNums } from "~/shared/theme/tokens";

const formatMs = (ms: number) => `${ms.toFixed(1)} ms`;

export function ServiceStatusCard() {
  const status = useServiceStatus();

  if (status.kind === "loading") {
    return (
      <Card size="small" title="Trạng thái service">
        <LoadingStageNote stage="serviceHealth" />
      </Card>
    );
  }

  if (status.kind === "error") {
    return (
      <Card size="small">
        <Badge color={syncColors.off} text={`Không gọi được coordinator: ${status.message}`} />
      </Card>
    );
  }

  const { health, clock } = status;
  return (
    <Card size="small" title="Trạng thái service">
      <Descriptions size="small" column={1}>
        <Descriptions.Item label="Coordinator">
          <Badge color={syncColors.ok} text="đang chạy" />
        </Descriptions.Item>
        <Descriptions.Item label="Media server">
          {health.media ? (
            <Badge color={syncColors.ok} text={`${health.media.version} · bootId ${health.media.bootId}`} />
          ) : (
            <Badge color={syncColors.off} text={health.mediaError ?? "không trả lời"} />
          )}
        </Descriptions.Item>
        <Descriptions.Item label="RTT trình duyệt ↔ coordinator">
          <Typography.Text style={tabularNums}>{formatMs(clock.rttMs)}</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label="Lệch đồng hồ (một mẫu)">
          <Typography.Text style={tabularNums}>{formatMs(clock.offsetMs)}</Typography.Text>
        </Descriptions.Item>
        {health.mediaRttMs !== null && (
          <Descriptions.Item label="RTT coordinator ↔ media server">
            <Typography.Text style={tabularNums}>{formatMs(health.mediaRttMs)}</Typography.Text>
          </Descriptions.Item>
        )}
      </Descriptions>
    </Card>
  );
}
