import { Alert, Badge, Card, Descriptions, Flex, Tag, Typography, theme } from "antd";

import type { AwayMachineState, ViewerAwayCoordination } from "~/lib/away/away";
import type { AwayTelemetrySnapshot } from "~/modules/player/player.types";
import { syncColors, tabularNums } from "~/shared/theme/tokens";

type AwayStatusBarProps = {
  machine: AwayMachineState;
  coordination: ViewerAwayCoordination;
  telemetry: AwayTelemetrySnapshot;
  activeVariantLabel: string;
};

export function AwayStatusBar({ machine, coordination, telemetry, activeVariantLabel }: AwayStatusBarProps) {
  const { token } = theme.useToken();

  const phaseBadge =
    machine.phase === "away"
      ? { color: token.colorPrimary, text: "Away" }
      : machine.phase === "returning"
        ? { color: syncColors.adjusting, text: "Đang hồi phục" }
        : machine.phase === "pendingAway"
          ? { color: syncColors.adjusting, text: "Chờ Away (debounce)" }
          : { color: syncColors.ok, text: "In sync · Đang xem" };

  return (
    <Flex vertical gap="small">
      {coordination.recoveryStageNote && (
        <Alert type="warning" showIcon data-testid="away-recovery-stage" title={coordination.recoveryStageNote} />
      )}

      <Card size="small" title="Trạng thái Viewer & Sync Policy">
        <Flex vertical gap="small">
          <Flex wrap gap="small" align="center">
            <Badge color={phaseBadge.color} text={phaseBadge.text} data-testid="away-phase-badge" />
            <Tag color={coordination.shouldRoomWaitForViewer ? "default" : "blue"} data-testid="room-wait-tag">
              {coordination.shouldRoomWaitForViewer ? "Phòng chờ theo Sync Policy" : "Phòng không chờ Viewer Away"}
            </Tag>
            <Tag color={coordination.isExemptFromLagging ? "gold" : "green"} data-testid="lagging-exempt-tag">
              {coordination.isExemptFromLagging ? "Miễn tính Lagging Viewer" : "Đo Skew bình thường"}
            </Tag>
          </Flex>

          <Descriptions size="small" column={2}>
            <Descriptions.Item label="Hiển thị tab">
              <Typography.Text style={tabularNums} data-testid="tab-visibility-state">
                {machine.visibilityState} · focus {machine.hasFocus ? "có" : "mất"} · PiP{" "}
                {machine.inPictureInPicture ? "bật" : "tắt"}
              </Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="Hình đang phát">
              <Typography.Text style={tabularNums} data-testid="active-visual-mode">
                {machine.phase === "away" && machine.activeAwayMode === "audioOnly"
                  ? "Chỉ âm thanh (giữ tiếng)"
                  : activeVariantLabel}
              </Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="Drift Worker">
              <Typography.Text style={tabularNums} data-testid="worker-tick-count">
                {telemetry.workerTickCount} ticks ({telemetry.workerMode})
              </Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="Hiện hình lại gần nhất">
              <Typography.Text style={tabularNums} data-testid="last-recovery-ms">
                {telemetry.lastRecoveryMs !== null ? `${telemetry.lastRecoveryMs.toFixed(1)} ms` : "chưa đo"}
              </Typography.Text>
            </Descriptions.Item>
          </Descriptions>
        </Flex>
      </Card>
    </Flex>
  );
}
