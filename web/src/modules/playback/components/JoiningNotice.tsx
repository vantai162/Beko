import { Alert, Spin } from "antd";

import type { JoinPhase } from "~/lib/sync/joining";

type JoiningNoticeProps = {
  phase: JoinPhase;
};

const PHASE_TEXT: Record<JoinPhase, string> = {
  connecting: "Đang kết nối tới Room…",
  reconnecting: "Mất kết nối, đang kết nối lại. Video vẫn chạy trên máy bạn.",
  clock: "Đang đồng bộ đồng hồ với Room…",
  waitingForFile: "Chọn Media File để vào cùng mọi người.",
  loading: "Đang nạp video tới vị trí của Room…",
  merging: "Sắp vào cùng mọi người…",
};

// Chỉ người đang Joining thấy; cả phòng vẫn phát bình thường (sync-policy.md mục 10).
export function JoiningNotice({ phase }: JoiningNoticeProps) {
  return (
    <Alert
      type={phase === "reconnecting" ? "warning" : "info"}
      showIcon
      icon={phase === "waitingForFile" ? undefined : <Spin size="small" />}
      title={PHASE_TEXT[phase]}
      data-testid="joining-notice"
    />
  );
}
