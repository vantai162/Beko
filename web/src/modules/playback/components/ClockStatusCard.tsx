import { Badge, Card, Descriptions, Typography } from "antd";

import type { ClockStatus, LastCommand } from "~/modules/playback/playback.types";
import { syncColors, tabularNums } from "~/shared/theme/tokens";

type ClockStatusCardProps = { clock: ClockStatus | null; lastCommand: LastCommand | null };

const formatMs = (ms: number) => `${ms.toFixed(1)} ms`;

const commandLabels: Record<LastCommand["kind"], string> = { play: "Play", pause: "Pause", seek: "Seek" };

export function ClockStatusCard({ clock, lastCommand }: ClockStatusCardProps) {
  return (
    <Card size="small" title="Đồng hồ chung">
      <Descriptions size="small" column={1}>
        <Descriptions.Item label="Lệch đồng hồ so với server">
          <Typography.Text style={tabularNums}>{clock ? formatMs(clock.offsetMs) : "đang đo…"}</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label="Sai số tối đa (± RTT/2)">
          <Typography.Text style={tabularNums}>
            {clock ? `±${formatMs(clock.errorBoundMs)} · ${clock.sampleCount} mẫu` : "—"}
          </Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label="Lệnh gần nhất">
          {lastCommand ? (
            <Badge
              color={lastCommand.marginMs >= 0 ? syncColors.ok : syncColors.off}
              text={
                <Typography.Text style={tabularNums}>
                  {commandLabels[lastCommand.kind]} bởi {lastCommand.issuedBy} · hẹn trước {lastCommand.leadMs} ms · tới
                  sớm {formatMs(lastCommand.marginMs)} · làm trễ {formatMs(lastCommand.lateMs)}
                </Typography.Text>
              }
            />
          ) : (
            "chưa có"
          )}
        </Descriptions.Item>
      </Descriptions>
    </Card>
  );
}
