import { Alert, Button, Tooltip } from "antd";

import type { RoomWait } from "~/lib/contracts";
import { isWaitingFor } from "~/lib/sync/waitForAll";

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
  if (isWaitingFor(wait, selfViewerId)) {
    return (
      <Alert
        type="warning"
        showIcon
        title={`Cả phòng đang chờ bạn tải xong · còn ${secondsLeft} s`}
        description="Hết thời gian thì phòng chạy tiếp và máy bạn tự nhảy tới vị trí của phòng."
        action={<Button onClick={onWithdraw}>Đừng chờ tôi</Button>}
      />
    );
  }
  const who = wait.waiting.map((v) => `${v.displayName} (${v.online ? "đang tải" : "mất kết nối"})`).join(", ");
  return (
    <Alert
      type="info"
      showIcon
      title={`Đang chờ ${who} · còn ${secondsLeft} s`}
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
