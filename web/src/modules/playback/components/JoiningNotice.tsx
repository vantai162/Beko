import { Alert, Spin } from "antd";

import { getJoinStageId, getLoadingStageNote } from "~/lib/loadingStages";
import type { JoinPhase } from "~/lib/sync/joining";

type JoiningNoticeProps = {
  phase: JoinPhase;
};

// Chỉ người đang Joining thấy; cả phòng vẫn phát bình thường (sync-policy.md mục 10, user-journey.md mục 2).
export function JoiningNotice({ phase }: JoiningNoticeProps) {
  return (
    <Alert
      type={phase === "reconnecting" ? "warning" : "info"}
      showIcon
      icon={phase === "waitingForFile" ? undefined : <Spin size="small" />}
      title={getLoadingStageNote(getJoinStageId(phase))}
      data-testid="joining-notice"
    />
  );
}
