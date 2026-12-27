import { Alert, Button, Flex, Space } from "antd";
import { LAG_CAUSE_TEXT } from "~/lib/playback/lagText";
import type { MediaFilePlayback } from "~/modules/playback/playback.types";

type LagNoticeProps = Pick<
  MediaFilePlayback,
  "allowDegrade" | "choose" | "degraded" | "dismissSkipped" | "restoreChosen" | "skipped"
> & {
  sourceHeight: number;
  hasAudio: boolean;
  skipSummary?: string | null;
};

// Degrade then Skip đang làm gì với người này, và lối thoát của họ. Tắt hình chỉ khi họ tự bấm (quality.md mục 18).
export function LagNotice({
  allowDegrade,
  choose,
  degraded,
  dismissSkipped,
  restoreChosen,
  skipped,
  sourceHeight,
  hasAudio,
  skipSummary = null,
}: LagNoticeProps) {
  if (!degraded && skipped === null) {
    return null;
  }
  const from = degraded?.fromLabel ?? `bản gốc ${sourceHeight}p`;
  const skipReason = allowDegrade ? "không còn mức nào thấp hơn" : "bạn đã tắt tạm hạ";
  return (
    <Alert
      type="warning"
      showIcon
      data-testid="lag-notice"
      title={degraded ? `${degraded.label} · tạm hạ từ ${from}` : "Vừa nhảy tới vị trí của phòng vì lag"}
      closable={!degraded}
      onClose={dismissSkipped}
      description={
        <Flex vertical gap="small">
          <span>
            {degraded?.detail ?? (skipped && LAG_CAUSE_TEXT[skipped])}{" "}
            {skipped !== null
              ? (skipSummary ?? `Vẫn lag mà ${skipReason}, nên bạn được nhảy để theo kịp phòng.`)
              : "Beko tự lên lại khi ổn định."}
          </span>
          <Space wrap>
            {degraded && (
              <>
                <Button data-testid="lag-keep" onClick={() => choose({ kind: "variant", ...degraded.step })}>
                  Giữ mức này
                </Button>
                <Button data-testid="lag-restore" onClick={restoreChosen}>
                  Thử lại {from}
                </Button>
              </>
            )}
            {hasAudio && (
              <Button data-testid="lag-audio-only" onClick={() => choose({ kind: "audioOnly" })}>
                Tắt hình, giữ tiếng đúng nhịp phòng
              </Button>
            )}
          </Space>
        </Flex>
      }
    />
  );
}
