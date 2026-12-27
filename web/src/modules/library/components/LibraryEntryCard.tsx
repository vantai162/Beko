import { Alert, Button, Card, Typography } from "antd";

import { formatPreEncodeSize } from "~/lib/preEncode";
import { MediaAnalysisSummary } from "~/modules/library/components/MediaAnalysisSummary";
import type { LibraryEntry } from "~/modules/library/library.types";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";

type LibraryEntryCardProps = {
  entry: LibraryEntry;
  analyzing: boolean;
  error: string | null;
  preEncodeLockedReason: string | null;
  onRetry: () => void;
  onPreEncode: () => void;
};

export function LibraryEntryCard({
  entry,
  analyzing,
  error,
  preEncodeLockedReason,
  onRetry,
  onPreEncode,
}: LibraryEntryCardProps) {
  const lockedReason = entry.analysis ? preEncodeLockedReason : "Cần phân tích file xong trước.";
  return (
    <Card
      size="small"
      style={{ width: "100%" }}
      title={entry.name}
      data-testid="library-entry"
      extra={
        <Button
          size="small"
          disabled={lockedReason !== null}
          title={lockedReason ?? "Mã hoá sẵn các mức thấp hơn của file này"}
          onClick={onPreEncode}
        >
          Tạo trước
        </Button>
      }
    >
      {entry.analysis ? (
        <MediaAnalysisSummary analysis={entry.analysis} fromCache={false} />
      ) : error !== null ? (
        <Alert
          type="error"
          showIcon
          title="Không phân tích được file"
          description={error}
          action={
            <Button size="small" onClick={onRetry}>
              Thử lại, chạy idet
            </Button>
          }
        />
      ) : analyzing ? (
        <LoadingStageNote stage="libraryAnalysis" />
      ) : (
        <Typography.Text type="secondary">
          {`${formatPreEncodeSize(entry.sizeBytes)} · Đang chờ tới lượt phân tích.`}
        </Typography.Text>
      )}
    </Card>
  );
}
