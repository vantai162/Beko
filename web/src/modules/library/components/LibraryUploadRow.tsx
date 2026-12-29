import { Button, Flex, Progress, Typography } from "antd";

import { remainingUploadMs, type UploadItem, type UploadProgress } from "~/lib/libraryUpload";
import { formatPreEncodeSize, formatPreEncodeTime } from "~/lib/preEncode";
import { tabularNums } from "~/shared/theme/tokens";

type LibraryUploadRowProps = { item: UploadItem; progress: UploadProgress | null; onCancel: () => void };

function describe(item: UploadItem, progress: UploadProgress | null): string {
  const total = formatPreEncodeSize(item.file.size);
  switch (item.status) {
    case "done":
      return `${total} · Đã tải lên`;
    case "cancelled":
      return "Đã huỷ";
    case "failed":
      return item.error ?? "Tải lên thất bại.";
    case "waiting": {
      if (progress === null) {
        return `${total} · Đang chờ tới lượt`;
      }
      if (progress.loadedBytes >= item.file.size) {
        return `${total} · Đang lưu trên server…`;
      }
      const remaining = remainingUploadMs(progress, item.file.size);
      const eta = remaining === null ? "" : ` · còn khoảng ${formatPreEncodeTime(remaining)}`;
      return `${formatPreEncodeSize(progress.loadedBytes)} / ${total}${eta}`;
    }
  }
}

export function LibraryUploadRow({ item, progress, onCancel }: LibraryUploadRowProps) {
  const percent = item.status === "done" ? 100 : Math.floor((100 * (progress?.loadedBytes ?? 0)) / item.file.size);
  return (
    <Flex vertical data-testid="library-upload-row">
      <Flex justify="space-between" align="center" gap="small">
        <Typography.Text ellipsis={{ tooltip: item.file.name }}>{item.file.name}</Typography.Text>
        {item.status === "waiting" && (
          <Button size="small" aria-label={`Huỷ tải ${item.file.name}`} onClick={onCancel}>
            Huỷ
          </Button>
        )}
      </Flex>
      {(item.status === "done" || progress !== null) && (
        <Progress percent={percent} size="small" status={item.status === "done" ? "success" : "active"} />
      )}
      <Typography.Text type={item.status === "failed" ? "danger" : "secondary"} style={tabularNums}>
        {describe(item, progress)}
      </Typography.Text>
    </Flex>
  );
}
