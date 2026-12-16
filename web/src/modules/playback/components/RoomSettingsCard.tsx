import { Alert, App, Card, Collapse, Flex, Radio, Typography, type RadioChangeEvent } from "antd";

import type { SyncPolicy } from "~/lib/contracts";
import { syncPolicyName } from "~/modules/playback/playback.hooks";

type RoomSettingsCardProps = {
  syncPolicy: SyncPolicy;
  isHost: boolean;
  onChange: (policy: SyncPolicy) => Promise<void>;
};

// Câu chữ theo sync-policy.md (Gợi ý cho team). Wait for All và Degrade then Skip mới có Drift Correction; phần chờ và hạ
// chất lượng thuộc #10, #11, nên ghi rõ để không hứa điều chưa làm.
const descriptions: Record<SyncPolicy, string> = {
  waitForAll: "Cả phòng chờ người đang lag, có giới hạn thời gian. Hiện mới tự kéo về nhịp phòng; phần chờ thuộc #10.",
  degradeThenSkip:
    "Người lag hạ chất lượng rồi nhảy tới vị trí phòng; phòng không chờ. Hiện mới tự kéo về nhịp phòng; phần hạ thuộc #11.",
  free: "Không can thiệp gì: tắt cả tự kéo về nhịp phòng. Skew vẫn được đo và ghi để làm nhóm đối chứng.",
};

export function RoomSettingsCard({ syncPolicy, isHost, onChange }: RoomSettingsCardProps) {
  const { message } = App.useApp();
  const change = (event: RadioChangeEvent) => {
    onChange(event.target.value as SyncPolicy).catch(() => void message.error("Không đổi được Sync Policy"));
  };
  const option = (policy: SyncPolicy) => (
    <Radio value={policy}>
      <Flex vertical>
        <Typography.Text>{syncPolicyName(policy)}</Typography.Text>
        <Typography.Text type="secondary">{descriptions[policy]}</Typography.Text>
      </Flex>
    </Radio>
  );

  return (
    <Card size="small" title="Room Settings">
      <Flex vertical gap="small">
        <Typography.Text strong>Sync Policy</Typography.Text>
        {!isHost && <Typography.Text type="secondary">Chỉ Host đổi được Sync Policy.</Typography.Text>}
        <Radio.Group value={syncPolicy} onChange={change} disabled={!isHost}>
          <Flex vertical gap="small">
            {option("waitForAll")}
            {option("degradeThenSkip")}
          </Flex>
        </Radio.Group>
        <Collapse
          size="small"
          defaultActiveKey={syncPolicy === "free" ? ["advanced"] : []}
          items={[
            {
              key: "advanced",
              label: "Nâng cao",
              children: (
                <Flex vertical gap="small">
                  <Alert
                    type="warning"
                    showIcon
                    title="Free không chống spoil: chỉ dùng để đo đối chứng cho báo cáo."
                  />
                  <Radio.Group value={syncPolicy} onChange={change} disabled={!isHost}>
                    {option("free")}
                  </Radio.Group>
                </Flex>
              ),
            },
          ]}
        />
      </Flex>
    </Card>
  );
}
