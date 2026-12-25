import { Flex, Spin, Typography } from "antd";

import { WAITING_STAGE_NOTES, type LoadingStageId } from "~/lib/loadingStages";

type LoadingStageNoteProps = {
  stage: LoadingStageId;
  note?: string;
  spinning?: boolean;
  "data-testid"?: string;
};

// Mọi trạng thái chờ của Beko dùng chung component này để luôn kèm ghi chú giai đoạn (user-journey.md, skew-targets.md).
export function LoadingStageNote({
  stage,
  note,
  spinning = stage !== "join.waitingForFile",
  "data-testid": testId,
}: LoadingStageNoteProps) {
  const text = note ?? WAITING_STAGE_NOTES[stage];
  return (
    <Flex align="center" gap="small" data-testid={testId ?? `loading-stage-${stage}`}>
      {spinning && <Spin size="small" />}
      <Typography.Text type="secondary">{text}</Typography.Text>
    </Flex>
  );
}
