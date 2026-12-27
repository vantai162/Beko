import { Alert, Button, Card, Descriptions, Flex, Space, Table, Tag, Typography } from "antd";

import type { PreEncodeJobSpec, PreEncodeStatusResponse } from "~/modules/library/library.types";
import { formatPreEncodeSize, formatPreEncodeTime } from "~/lib/preEncode";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";
import { tabularNums } from "~/shared/theme/tokens";

export type PreEncodeCardProps = {
  status: PreEncodeStatusResponse | null;
  statusError: string | null;
  loading: boolean;
  onStartLibrary: () => void;
};

const stateColor = (state: PreEncodeJobSpec["state"]) =>
  state === "done" ? "success" : state === "failed" ? "error" : state === "running" ? "processing" : "default";

// Tạo trước Variant (#57, quality.md mục 6): Host/admin chọn tạo trước theo file hoặc library, thấy ước tính
// dung lượng/thời gian và trạng thái từng việc. Mặc định là tạo khi cần; tắt thì nói rõ hệ quả.
export function PreEncodeCard({ status, statusError, loading, onStartLibrary }: PreEncodeCardProps) {
  const canPreEncode = status?.allowPreEncode ?? false;
  const consequence = status?.message ?? "";

  return (
    <Card
      size="small"
      title="Tạo trước Variant"
      extra={
        status && (
          <Space size="small">
            <Tag color={canPreEncode ? "success" : "default"}>{canPreEncode ? "Bật" : "Tắt"}</Tag>
            <Tag>{status.hasGpu ? "GPU" : "CPU"}</Tag>
          </Space>
        )
      }
      data-testid="pre-encode-card"
    >
      <Flex vertical gap="small">
        {loading && <LoadingStageNote stage="preEncodeSubmitting" />}
        {status === null && statusError === null && <LoadingStageNote stage="preEncodeStatus" />}
        {statusError && <Alert type="warning" showIcon title={`Không đọc được trạng thái tạo trước: ${statusError}`} />}
        {consequence && <Typography.Text type="secondary">{consequence}</Typography.Text>}

        {status && !canPreEncode && (
          <Alert
            type="info"
            showIcon
            title="Tạo trước đang tắt"
            description="Instance đã tắt tạo trước (BEKO_ALLOW_PRE_ENCODE=false). Viewer yếu có thể bị Skip thay vì được hạ chất lượng khi server hết slot mã hoá."
          />
        )}

        <Space wrap>
          <Button size="small" loading={loading} disabled={!canPreEncode} onClick={onStartLibrary}>
            Tạo trước cho cả library
          </Button>
          <Typography.Text type="secondary">Muốn tạo cho một file thì bấm nút ở dòng của file đó.</Typography.Text>
        </Space>

        {status && status.jobs.length > 0 ? (
          <Table<PreEncodeJobSpec>
            size="small"
            rowKey="jobId"
            pagination={false}
            dataSource={status.jobs}
            columns={[
              {
                title: "Mức",
                render: (_, job) => (
                  <Typography.Text style={tabularNums}>
                    {job.targetHeight}p {job.backend}
                  </Typography.Text>
                ),
              },
              { title: "File", dataIndex: "path", ellipsis: true },
              {
                title: "Ước tính",
                render: (_, job) => (
                  <Typography.Text style={tabularNums}>
                    {formatPreEncodeSize(job.estimatedOutputBytes)} · {formatPreEncodeTime(job.estimatedEncodeMs)}
                  </Typography.Text>
                ),
              },
              {
                title: "Trạng thái",
                render: (_, job) => (
                  <Space size={4}>
                    <Tag color={stateColor(job.state)}>{job.state}</Tag>
                    {job.reason && <Typography.Text type="secondary">{job.reason}</Typography.Text>}
                  </Space>
                ),
              },
            ]}
          />
        ) : (
          <Descriptions size="small" column={1}>
            <Descriptions.Item label="Chưa có việc tạo trước nào">
              <Typography.Text type="secondary">
                Ước tính dung lượng và thời gian hiện ra trước khi bạn xác nhận.
              </Typography.Text>
            </Descriptions.Item>
          </Descriptions>
        )}
      </Flex>
    </Card>
  );
}
