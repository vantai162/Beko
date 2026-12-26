import { Flex, Switch, Typography } from "antd";

type DegradeSettingProps = {
  allow: boolean;
  // Khác null: công tắc bị khoá, kèm lý do.
  lockedReason: string | null;
  onChange: (allow: boolean) => void;
};

export function DegradeSetting({ allow, lockedReason, onChange }: DegradeSettingProps) {
  const note =
    lockedReason ??
    (allow
      ? "Khi phòng không chờ bạn: hình tạm xuống mức thấp hơn, hết lag thì tự về đúng mức bạn chọn."
      : "Khi phòng không chờ bạn: bạn sẽ bị nhảy tới vị trí của phòng thay vì hạ chất lượng.");
  return (
    <Flex align="center" gap="small" wrap>
      <Switch
        aria-label="Cho phép tạm hạ khi bị lag"
        data-testid="allow-degrade"
        checked={allow && lockedReason === null}
        disabled={lockedReason !== null}
        onChange={onChange}
      />
      <span>Cho phép tạm hạ khi bị lag</span>
      <Typography.Text type="secondary" data-testid="allow-degrade-note">
        {note}
      </Typography.Text>
    </Flex>
  );
}
