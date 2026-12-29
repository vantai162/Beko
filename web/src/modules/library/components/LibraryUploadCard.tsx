import { InboxOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Flex, Typography, Upload } from "antd";

import { MEDIA_FILE_EXTENSIONS, type UploadItem, type UploadProgress } from "~/lib/libraryUpload";
import { LibraryUploadRow } from "~/modules/library/components/LibraryUploadRow";

type LibraryUploadCardProps = {
  lockedReason: string | null;
  items: readonly UploadItem[];
  progress: UploadProgress | null;
  onAdd: (files: readonly File[]) => void;
  onCancel: (id: number) => void;
  onClearFinished: () => void;
};

// Tải Media File từ máy đang mở trang vào thư mục media của server.
export function LibraryUploadCard({
  lockedReason,
  items,
  progress,
  onAdd,
  onCancel,
  onClearFinished,
}: LibraryUploadCardProps) {
  return (
    <Card size="small" title="Thêm phim" data-testid="library-upload-card">
      <Flex vertical gap="small">
        {lockedReason !== null && (
          <Alert type="warning" showIcon title="Chưa tải phim lên được từ trình duyệt" description={lockedReason} />
        )}
        <Upload.Dragger
          multiple
          accept={MEDIA_FILE_EXTENSIONS.join(",")}
          disabled={lockedReason !== null}
          showUploadList={false}
          beforeUpload={(file, files) => {
            if (file === files[0]) {
              onAdd(files);
            }
            return false;
          }}
        >
          <Flex vertical align="center" gap={4}>
            <InboxOutlined style={{ fontSize: 32 }} />
            <Typography.Text strong>Kéo thả phim vào đây, hoặc bấm để chọn file</Typography.Text>
            <Typography.Text type="secondary">
              {`${MEDIA_FILE_EXTENSIONS.join(" ")} · Nên tải trước giờ xem: tải lên lúc Room đang phát có thể làm phòng bị lag.`}
            </Typography.Text>
          </Flex>
        </Upload.Dragger>
        {items.map((item) => (
          <LibraryUploadRow
            key={item.id}
            item={item}
            progress={progress?.id === item.id ? progress : null}
            onCancel={() => onCancel(item.id)}
          />
        ))}
        {items.some((item) => item.status === "waiting") && (
          <Typography.Text type="secondary">Giữ trang này mở tới khi tải xong.</Typography.Text>
        )}
        {items.some((item) => item.status !== "waiting") && (
          <Button size="small" style={{ alignSelf: "flex-start" }} onClick={onClearFinished}>
            Dọn danh sách
          </Button>
        )}
      </Flex>
    </Card>
  );
}
