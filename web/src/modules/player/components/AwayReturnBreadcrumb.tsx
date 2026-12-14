import { Alert, Button, Space, Typography } from "antd";

type AwayReturnBreadcrumbProps = {
  visible: boolean;
  onDisableFeature: () => void;
  onOpenSettings: () => void;
  onDontRemind: () => void;
};

export function AwayReturnBreadcrumb({
  visible,
  onDisableFeature,
  onOpenSettings,
  onDontRemind,
}: AwayReturnBreadcrumbProps) {
  if (!visible) {
    return null;
  }

  return (
    <Alert
      type="info"
      showIcon
      data-testid="away-return-breadcrumb"
      title={
        <Space wrap align="center" size="small">
          <Typography.Text>Lúc bạn ở tab khác, hình đã được giảm chất lượng</Typography.Text>
          <Typography.Text type="secondary">·</Typography.Text>
          <Button size="small" onClick={onDisableFeature} data-testid="away-disable-btn">
            Tắt tính năng này
          </Button>
          <Button size="small" onClick={onOpenSettings} data-testid="away-settings-btn">
            Cài đặt
          </Button>
          <Button size="small" type="link" onClick={onDontRemind} data-testid="away-dont-remind-btn">
            Đừng nhắc lại
          </Button>
        </Space>
      }
    />
  );
}
