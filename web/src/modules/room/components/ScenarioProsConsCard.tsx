import { Alert, Card, Descriptions, Flex, Tag, Typography } from "antd";

import type { DeliveryMode, PlayoutPriority, SourceKind } from "~/lib/contracts";
import { SCENARIOS_CATALOG } from "~/lib/scenarios/catalog";
import { buildProsConsView, type ScenariosCatalog } from "~/lib/scenarios/scenarios";
import { toScenarioDeliveryMode, toScenarioPlayoutPriority, toScenarioSource } from "~/lib/source/sourceRules";

type ScenarioProsConsCardProps = {
  source: SourceKind;
  deliveryMode: DeliveryMode;
  playoutPriority: PlayoutPriority | null;
  roomForecast: string;
  catalog?: ScenariosCatalog;
};

// Thẻ pros/cons 8 dòng theo quality.md mục 31 (#35): nội dung tĩnh và lý do giới hạn lấy từ docs/scenarios.md,
// không viết cứng trong UI; dòng thứ 8 là dự báo thời gian thực cho chính Room đang tạo/xem.
export function ScenarioProsConsCard({
  source,
  deliveryMode,
  playoutPriority,
  roomForecast,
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
    <Card
      size="small"
      title="So sánh được / mất của lựa chọn này"
      extra={<Tag color="processing">{`Trần spoil tham khảo ~${view.spoilCeilingP99Ms} ms p99 (không phải SLO)`}</Tag>}
      data-testid="scenario-pros-cons-card"
    >
      <Flex vertical gap="small">
        <Typography.Text type="secondary">{view.spoilCeilingNote}</Typography.Text>

        <Descriptions size="small" column={1} bordered>
          {view.rows.map((row) => (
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
    </Card>
  );
}
