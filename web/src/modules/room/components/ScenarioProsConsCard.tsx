import { Alert, Collapse, Descriptions, Flex, Typography } from "antd";

import type { DeliveryMode, PlayoutPriority, SourceKind } from "~/lib/contracts";
import { SCENARIOS_CATALOG } from "~/lib/scenarios/catalog";
import { buildProsConsView, type ScenariosCatalog } from "~/lib/scenarios/scenarios";
import { toScenarioDeliveryMode, toScenarioPlayoutPriority, toScenarioSource } from "~/lib/source/sourceRules";

type ScenarioProsConsCardProps = {
  source: SourceKind;
  deliveryMode: DeliveryMode;
  playoutPriority: PlayoutPriority | null;
  roomForecast: string;
  defaultOpen: boolean;
  catalog?: ScenariosCatalog;
};

// Thẻ pros/cons 8 dòng theo quality.md mục 31 (#35): nội dung tĩnh và lý do giới hạn lấy từ docs/scenarios.md,
// không viết cứng trong UI; dòng thứ 8 là dự báo thời gian thực cho chính Room đang tạo/xem, luôn hiện
// kể cả khi phần so sánh đang gập.
export function ScenarioProsConsCard({
  source,
  deliveryMode,
  playoutPriority,
  roomForecast,
  defaultOpen,
  catalog = SCENARIOS_CATALOG,
}: ScenarioProsConsCardProps) {
  const view = buildProsConsView(
    catalog,
    {
      source: toScenarioSource(source),
      deliveryMode: toScenarioDeliveryMode(deliveryMode),
      playoutPriority: toScenarioPlayoutPriority(playoutPriority),
    },
    roomForecast,
  );

  if (!view) {
    return (
      <Alert
        type="warning"
        showIcon
        data-testid="scenario-card-invalid"
        title="Không tìm thấy thẻ kịch bản hợp lệ trong docs/scenarios.md cho lựa chọn hiện tại."
      />
    );
  }

  return (
    <Flex vertical gap="small" data-testid="scenario-pros-cons-card">
      <Collapse
        size="small"
        defaultActiveKey={defaultOpen ? ["prosCons"] : []}
        items={[
          {
            key: "prosCons",
            label: "So sánh được / mất của lựa chọn này",
            children: (
              <Flex vertical gap="small">
                <Typography.Text type="secondary">
                  {`Trần spoil tham khảo ~${view.spoilCeilingP99Ms} ms p99 (không phải SLO). ${view.spoilCeilingNote}`}
                </Typography.Text>
                <Descriptions size="small" column={1} bordered>
                  {view.rows
                    .filter((row) => row.key !== "roomForecast")
                    .map((row) => (
                      <Descriptions.Item key={row.key} label={<Typography.Text strong>{row.label}</Typography.Text>}>
                        <Typography.Text data-testid={`pros-cons-row-${row.key}`}>{row.value}</Typography.Text>
                      </Descriptions.Item>
                    ))}
                </Descriptions>
                <Alert
                  type="info"
                  showIcon={false}
                  title="Giới hạn (docs/scenarios.md)"
                  description={<Typography.Text data-testid="scenario-limits-note">{view.limits}</Typography.Text>}
                />
              </Flex>
            ),
          },
        ]}
      />
      <Typography.Text>
        <Typography.Text strong>Dự báo cho Room này: </Typography.Text>
        <span data-testid="pros-cons-row-roomForecast">{roomForecast}</span>
      </Typography.Text>
    </Flex>
  );
}
