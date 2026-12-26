import { Alert, Button, Flex, Typography } from "antd";
import type { VariantOption } from "~/lib/contracts";
import { stepKey } from "~/lib/playback/degradeSteps";
import type { PlaybackChoice } from "~/lib/playback/playbackRequest";

type OverloadedNoticeProps = {
  reason: string;
  options: readonly VariantOption[];
  choice: PlaybackChoice;
  previewing: boolean;
  hasAudio: boolean;
  onChoose: (choice: PlaybackChoice) => void;
};

// Hết Encode Slot hoặc hết upload (quality.md mục 18, 21, 24): Viewer chọn thứ đang có, hoặc cứ để đó, có chỗ là tự vào.
export function OverloadedNotice({ reason, options, choice, previewing, hasAudio, onChoose }: OverloadedNoticeProps) {
  return (
    <Alert
      type="warning"
      showIcon
      data-testid="overloaded-notice"
      title="Server quá tải: chọn cách xem"
      description={
        <Flex vertical gap="small">
          <Typography.Text>{reason}</Typography.Text>
          <Typography.Text type="secondary">
            {previewing ? "Hình mờ bên dưới là bản đang chạy sẵn trong Room. " : ""}
            Beko tự hỏi lại vài giây một lần và cho bạn vào mức tốt nhất khi có chỗ.
          </Typography.Text>
          {choice.kind !== "auto" && (
            <Flex>
              <Button data-testid="overloaded-auto" onClick={() => onChoose({ kind: "auto" })}>
                Tự động: tốt nhất máy bạn phát được
              </Button>
            </Flex>
          )}
          {options.map((option) => (
            <Flex key={stepKey(option)} align="center" gap="small" wrap>
              <Button
                disabled={!option.available}
                data-testid={`overloaded-variant-${stepKey(option)}`}
                onClick={() => onChoose({ kind: "variant", height: option.height, maxFps: option.maxFps })}
              >
                {option.label}
              </Button>
              <Typography.Text type="secondary">
                {option.lockedReason ?? (option.running ? "Đang có người trong Room xem mức này." : null)}
              </Typography.Text>
            </Flex>
          ))}
          <Flex align="center" gap="small" wrap>
            <Button
              disabled={!hasAudio}
              data-testid="overloaded-audio-only"
              onClick={() => onChoose({ kind: "audioOnly" })}
            >
              Chỉ âm thanh
            </Button>
            {!hasAudio && <Typography.Text type="secondary">File này không có tiếng.</Typography.Text>}
          </Flex>
        </Flex>
      }
    />
  );
}
