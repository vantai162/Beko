import { Card, Flex, List, Tag, Typography } from "antd";

import type { RoomAudienceForecast, ViewerForecastOutcome } from "~/lib/scenarios/forecast";

type RoomForecastCardProps = {
  forecast: RoomAudienceForecast;
};

const OUTCOME_TAG_COLOR: Record<ViewerForecastOutcome, "success" | "warning" | "processing" | "default"> = {
  original: "success",
  transcode: "warning",
  serverStream: "warning",
  probing: "processing",
  draft: "processing",
  unanalyzed: "default",
  externalUrl: "default",
};

// Dự báo theo từng Viewer đang có mặt cho Host trước khi bấm phát (quality.md mục 13, 31).
export function RoomForecastCard({ forecast }: RoomForecastCardProps) {
  return (
    <Card size="small" title="Dự báo phát cho từng Viewer" data-testid="room-forecast-card">
      <Flex vertical gap="small">
        <Typography.Text strong data-testid="room-forecast-headline">
          {forecast.headline}
        </Typography.Text>
        <List
          size="small"
          dataSource={forecast.rows}
          locale={{ emptyText: "Chưa có Viewer đang online trong Room." }}
          renderItem={(row) => (
            <List.Item data-testid="room-forecast-row" data-forecast-outcome={row.outcome}>
              <Flex justify="space-between" align="center" wrap gap="small" style={{ width: "100%" }}>
                <Typography.Text>
                  {row.displayName}
                  {row.isHost ? " · Host" : ""}
                </Typography.Text>
                <Flex align="center" wrap gap="small">
                  <Tag color={OUTCOME_TAG_COLOR[row.outcome]} data-testid="room-forecast-outcome-tag">
                    {row.label}
                  </Tag>
                  <Typography.Text type="secondary">{row.detail}</Typography.Text>
                </Flex>
              </Flex>
            </List.Item>
          )}
        />
      </Flex>
    </Card>
  );
}
