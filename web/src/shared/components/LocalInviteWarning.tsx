import { Alert } from "antd";

export function LocalInviteWarning() {
  return (
    <Alert
      type="warning"
      showIcon
      data-testid="local-invite-warning"
      title="Link này chỉ mở được trên máy của bạn"
      description="Bạn đang mở Beko bằng localhost. Hãy mở Beko bằng địa chỉ mạng của máy này (ví dụ http://192.168.1.10:5173) rồi copy lại link, hoặc nhờ người quản trị đặt BEKO_PUBLIC_URL."
    />
  );
}
