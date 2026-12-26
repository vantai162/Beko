import { Alert, Button } from "antd";

type FilmEndedBannerProps = {
  mediaEnded: boolean;
  isHost: boolean;
  onPickNextSource: () => void;
};

// Hết phim (user-journey.md mục 18): phòng dừng ở cuối, Host chọn Source tiếp theo; Viewer thấy lý do bị khoá.
export function FilmEndedBanner({ mediaEnded, isHost, onPickNextSource }: FilmEndedBannerProps) {
  if (!mediaEnded) {
    return null;
  }

  return (
    <Alert
      type="info"
      showIcon
      data-testid="film-ended-alert"
      title="Đã hết"
      description={
        isHost
          ? "Phim đã dừng ở cuối. Chọn Source tiếp theo hoặc tua lại nếu muốn xem lại."
          : "Phim đã dừng ở cuối. Đang chờ Host chọn Source tiếp theo."
      }
      action={
        isHost ? (
          <Button type="primary" size="small" onClick={onPickNextSource} data-testid="pick-next-source-btn">
            Chọn Source tiếp theo
          </Button>
        ) : (
          <Button
            size="small"
            disabled
            title="Chỉ Host được chọn Source tiếp theo."
            data-testid="pick-next-source-locked-btn"
          >
            Chọn Source tiếp theo (chỉ Host)
          </Button>
        )
      }
    />
  );
}
