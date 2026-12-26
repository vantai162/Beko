import { SoundOutlined } from "@ant-design/icons";
import { Alert, Button } from "antd";

type SoundBlockedNoticeProps = { onEnable: () => void };

export function SoundBlockedNotice({ onEnable }: SoundBlockedNoticeProps) {
  return (
    <Alert
      type="warning"
      showIcon
      data-testid="sound-blocked"
      title="Video đang chạy cùng mọi người nhưng chưa có tiếng"
      description="Trình duyệt tắt tiếng cho tới khi bạn bấm vào trang."
      action={
        <Button type="primary" icon={<SoundOutlined />} onClick={onEnable} data-testid="sound-on">
          Bật tiếng
        </Button>
      }
    />
  );
}
