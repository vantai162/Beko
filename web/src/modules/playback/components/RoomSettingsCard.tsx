import { Alert, App, Card, Collapse, Flex, Radio, Typography, type RadioChangeEvent } from "antd";

import type { RoomSourceSpec, SyncPolicy } from "~/lib/contracts";
import { isLiveSourceKind } from "~/lib/source/sourceRules";
import { syncPolicyName } from "~/modules/playback/playback.hooks";
import { WaitTimeoutInput } from "~/shared/components/WaitTimeoutInput";

type RoomSettingsCardProps = {
  syncPolicy: SyncPolicy;
  sourceSpec?: RoomSourceSpec;
  isHost: boolean;
  onChange: (policy: SyncPolicy) => Promise<void>;
  waitTimeoutMs: number;
  onChangeWaitTimeout: (timeoutMs: number) => Promise<void>;
};

// Câu chữ theo sync-policy.md (Gợi ý cho team). Phần hạ chất lượng của Degrade then Skip thuộc #11, nên ghi rõ để không
// hứa điều chưa làm.
const descriptions: Record<SyncPolicy, string> = {
  waitForAll:
    "Cả phòng dừng chờ người đang lag, có giới hạn thời gian. Hết hạn thì riêng người đó nhảy tới vị trí phòng, phòng chạy tiếp.",
  degradeThenSkip:
    "Người lag hạ chất lượng rồi nhảy tới vị trí phòng; phòng không chờ. Hiện mới tự kéo về nhịp phòng; phần hạ thuộc #11.",
  free: "Không can thiệp gì: tắt cả tự kéo về nhịp phòng. Skew vẫn được đo và ghi để làm nhóm đối chứng.",
};

export function RoomSettingsCard({
  syncPolicy,
  sourceSpec,
  isHost,
  onChange,
  waitTimeoutMs,
  onChangeWaitTimeout,
}: RoomSettingsCardProps) {
  const { message } = App.useApp();
  const waitForAllLockedByInteractive =
    sourceSpec !== undefined && isLiveSourceKind(sourceSpec.source) && sourceSpec.playoutPriority === "interactive";
  const change = (event: RadioChangeEvent) => {
    onChange(event.target.value as SyncPolicy).catch(() => void message.error("Không đổi được Sync Policy"));
  };
  const option = (policy: SyncPolicy, extraDisabled = false, lockedReason?: string) => (
    <Radio value={policy} disabled={!isHost || extraDisabled}>
      <Flex vertical>
        <Typography.Text>{syncPolicyName(policy)}</Typography.Text>
        <Typography.Text type="secondary">{lockedReason ?? descriptions[policy]}</Typography.Text>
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
            {option(
              "waitForAll",
              waitForAllLockedByInteractive,
              waitForAllLockedByInteractive
                ? "Khoá ở chế độ Interactive: chờ làm đơ màn hình người đang thao tác (sync-policy.md mục 4)."
                : undefined,
            )}
            {option("degradeThenSkip")}
          </Flex>
        </Radio.Group>
        <Flex align="center" gap="small" wrap>
          <Typography.Text>Wait for All: chờ tối đa</Typography.Text>
          <WaitTimeoutInput
            valueMs={waitTimeoutMs}
            disabled={!isHost}
            onChange={(ms) => onChangeWaitTimeout(ms).catch(() => void message.error("Không đổi được thời gian chờ"))}
          />
          {!isHost && <Typography.Text type="secondary">Chỉ Host đổi được.</Typography.Text>}
        </Flex>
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
