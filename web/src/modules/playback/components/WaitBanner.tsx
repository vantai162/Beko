import { Alert, Button, Flex, Tooltip, Typography } from "antd";

import type { RoomWait } from "~/lib/contracts";
import { getLoadingStageNote } from "~/lib/loadingStages";
import { formatWaitSummary, isWaitingFor } from "~/lib/sync/waitForAll";
import { tabularNums } from "~/shared/theme/tokens";

type WaitBannerProps = {
  wait: RoomWait;
  secondsLeft: number;
  selfViewerId: string | null;
  canForce: boolean;
  onForceRun: () => void;
  onWithdraw: () => void;
};

// Màn chờ của Wait for All (sync-policy.md mục 19, Gợi ý cho team): cả phòng biết đang chờ ai, vì sao, còn bao lâu;
// người bị chờ biết cả phòng đang chờ mình và tự rút được.
export function WaitBanner({ wait, secondsLeft, selfViewerId, canForce, onForceRun, onWithdraw }: WaitBannerProps) {
  if (!wait.active) {
    return null;
  }

  const { waitingNames, reasons } = formatWaitSummary(wait, selfViewerId);

  if (isWaitingFor(wait, selfViewerId)) {
    return (
      <Alert
        type="warning"
        showIcon
        data-testid="wait-banner"
        title={
          <span data-testid="wait-who">
            Cả phòng đang chờ {waitingNames} ·{" "}
            <Typography.Text strong style={tabularNums} data-testid="wait-countdown">
              còn {secondsLeft} s
            </Typography.Text>
          </span>
        }
        description={
          <span data-testid="wait-reason">
            Vì sao: {reasons}. Hết thời gian thì phòng chạy tiếp, còn hình của bạn tạm hạ chất lượng; hạ hết mức vẫn lag
            thì nhảy tới vị trí của phòng.
          </span>
        }
        action={<Button onClick={onWithdraw}>Đừng chờ tôi</Button>}
      />
    );
  }

  return (
    <Alert
      type="info"
      showIcon
      data-testid="wait-banner"
      title={
        <span data-testid="wait-who">
          Đang chờ {waitingNames} ·{" "}
          <Typography.Text strong style={tabularNums} data-testid="wait-countdown">
            còn {secondsLeft} s
          </Typography.Text>
        </span>
      }
      description={
        <Flex vertical gap={2}>
          <span data-testid="wait-reason">Vì sao: {reasons}. Phòng sẽ chạy tiếp khi hết chờ hoặc hết thời gian.</span>
          <Typography.Text type="secondary" data-testid="loading-stage-waitForAll">
            {getLoadingStageNote("waitForAll")}
          </Typography.Text>
        </Flex>
      }
      action={
        <Tooltip title={canForce ? null : "Playback Control là Host Only: chỉ Host cho phòng chạy luôn được."}>
          <Button onClick={onForceRun} disabled={!canForce}>
            Chạy luôn
          </Button>
        </Tooltip>
      }
    />
  );
}
