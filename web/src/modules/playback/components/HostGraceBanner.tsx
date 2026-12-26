import { Alert, Typography } from "antd";

import type { HostGrace } from "~/lib/contracts";
import { tabularNums } from "~/shared/theme/tokens";

type HostGraceBannerProps = {
  hostGrace: HostGrace;
  secondsLeft: number;
};

// Báo cả phòng khi Host thoát: phim vẫn phát bình thường, hiển thị thời gian grace còn lại trước khi quyền tự chuyển
// cho Viewer ở trong Room lâu nhất (sync-policy.md mục 17, user-journey.md mục 2).
export function HostGraceBanner({ hostGrace, secondsLeft }: HostGraceBannerProps) {
  if (!hostGrace.active) {
    return null;
  }

  return (
    <Alert
      type="warning"
      showIcon
      data-testid="host-grace-banner"
      title={
        <span>
          Host ({hostGrace.hostDisplayName ?? "Host"}) đã thoát ·{" "}
          <Typography.Text strong style={tabularNums} data-testid="host-grace-countdown">
            còn {secondsLeft} s
          </Typography.Text>
        </span>
      }
      description="Phim vẫn tiếp tục phát bình thường. Hết thời gian chờ mà Host chưa quay lại, quyền Host sẽ tự chuyển cho Viewer ở trong Room lâu nhất (người có admin password luôn lấy lại được quyền Host)."
    />
  );
}
