import { Alert, Card, Flex, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";

import type { ComparisonRow, SourceAndPlayingModel } from "~/lib/playback/sourceAndPlaying";
import { tabularNums } from "~/shared/theme/tokens";

type SourceAndPlayingCardProps = {
  model: SourceAndPlayingModel;
};

// quality.md mục 9, 11, 21: Viewer so được bản gốc với cái đang xem, mỗi dòng chênh lệch có lý do.
export function SourceAndPlayingCard({ model }: SourceAndPlayingCardProps) {
  if (model.rows.length === 0) {
    return null;
  }
  const columns: ColumnsType<ComparisonRow> = [
    { title: "Thông số", dataIndex: "label", key: "label", width: 150 },
    { title: "Nguồn (Original)", dataIndex: "source", key: "source", render: (value: string) => <span style={tabularNums}>{value}</span> },
    {
      title: "Đang phát",
      dataIndex: "playing",
      key: "playing",
      render: (value: string, row) => (
        <Space size="small" wrap>
          <span style={tabularNums}>{value}</span>
          {row.changed && <Tag color="warning">Đổi</Tag>}
        </Space>
      ),
    },
    {
      title: "Lý do",
      key: "reason",
      render: (_, row) =>
        row.reason ? (
          <Typography.Text type="secondary" style={{ whiteSpace: "normal" }}>
            {row.reason}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">Không đổi</Typography.Text>
        ),
    },
  ];

  return (
    <Card size="small" title="Nguồn và đang phát">
      <Flex vertical gap="small">
        <Alert
          type={model.hasDifference ? "warning" : "success"}
          showIcon
          message={model.summary}
        />
        <Table
          size="small"
          pagination={false}
          rowKey="label"
          columns={columns}
          dataSource={model.rows}
          locale={{ emptyText: "Chưa có thông số để so sánh." }}
        />
      </Flex>
    </Card>
  );
}
