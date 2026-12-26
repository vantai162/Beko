import { Flex, Select, Typography } from "antd";
import type { VariantOption } from "~/lib/contracts";
import { stepKey } from "~/lib/playback/degradeSteps";
import type { PlaybackChoice } from "~/lib/playback/playbackRequest";

type QualitySelectProps = {
  options: readonly VariantOption[];
  choice: PlaybackChoice;
  hasAudio: boolean;
  onChoose: (choice: PlaybackChoice) => void;
  // Mức nào còn chỗ đổi theo người khác trong Room, nên hỏi lại mỗi lần mở.
  onRefresh: () => void;
};

const keyOf = (choice: PlaybackChoice) => (choice.kind === "variant" ? `variant-${stepKey(choice)}` : choice.kind);

// Mức không chọn được vẫn hiện, kèm lý do.
export function QualitySelect({ options, choice, hasAudio, onChoose, onRefresh }: QualitySelectProps) {
  const entries: Array<{ choice: PlaybackChoice; label: string; note: string | null; disabled: boolean }> = [
    { choice: { kind: "auto" }, label: "Tự động: tốt nhất máy bạn phát được", note: null, disabled: false },
    ...(choice.kind === "fallback"
      ? [{ choice, label: "Server mã hoá lại hình", note: choice.reason, disabled: false }]
      : []),
    ...options.map((option) => ({
      choice: { kind: "variant", height: option.height, maxFps: option.maxFps } as const,
      label: option.label,
      note: option.lockedReason ?? (option.running ? "Đang có người trong Room xem mức này." : null),
      disabled: !option.available,
    })),
    {
      choice: { kind: "audioOnly" },
      label: "Chỉ âm thanh",
      note: hasAudio ? null : "File này không có tiếng.",
      disabled: !hasAudio,
    },
  ];
  return (
    <Select
      aria-label="Chất lượng của riêng bạn"
      data-testid="quality-select"
      style={{ width: "100%", maxWidth: 420 }}
      popupMatchSelectWidth={false}
      value={keyOf(choice)}
      onOpenChange={(open) => open && onRefresh()}
      onChange={(key: string) => {
        const entry = entries.find((e) => keyOf(e.choice) === key);
        if (entry) {
          onChoose(entry.choice);
        }
      }}
      options={entries.map((e) => ({
        value: keyOf(e.choice),
        label: e.label,
        note: e.note,
        disabled: e.disabled,
        "data-testid": `quality-${keyOf(e.choice)}`,
      }))}
      optionRender={({ data }) => (
        <Flex vertical>
          <span>{data.label}</span>
          {data.note && (
            <Typography.Text type="secondary" style={{ whiteSpace: "normal", maxWidth: 420 }}>
              {data.note}
            </Typography.Text>
          )}
        </Flex>
      )}
    />
  );
}
