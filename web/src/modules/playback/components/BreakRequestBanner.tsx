import { Alert, Button, Flex, Space, Tag, Tooltip, Typography } from "antd";

import type { PlaybackControl, RoomBreakState } from "~/lib/contracts";
import { buildBreakReturnBannerText, getBreakOverrideAccess } from "~/lib/sync/breakRequest";
import { tabularNums } from "~/shared/theme/tokens";

type BreakRequestBannerProps = {
  breakState: RoomBreakState;
  breakSteppedAway: boolean;
  missedBreakMs: number | null;
  selfViewerId: string | null;
  isHost: boolean;
  playbackControl: PlaybackControl;
  roomPlaying: boolean;
  countdownSecondsLeft: number;
  onAcknowledge: () => Promise<void>;
  onPauseAtQuietScene: () => void;
  onReturn: () => Promise<unknown>;
  onStepAway: () => Promise<void>;
  onRunEarly: () => void;
  onCancel: () => Promise<void>;
  onDismissMissed: () => void;
};

// Luồng Break Request (sync-policy.md mục 20-23, gợi ý: raise hand, 👍 dừng ở đoạn lắng, Tôi quay lại rồi -> 3-2-1, Đi luôn).
export function BreakRequestBanner({
  breakState,
  breakSteppedAway,
  missedBreakMs,
  selfViewerId,
  isHost,
  playbackControl,
  roomPlaying,
  countdownSecondsLeft,
  onAcknowledge,
  onPauseAtQuietScene,
  onReturn,
  onStepAway,
  onRunEarly,
  onCancel,
  onDismissMissed,
}: BreakRequestBannerProps) {
  if (!breakState.active && !breakSteppedAway && missedBreakMs === null) {
    return null;
  }

  const isRequester = selfViewerId !== null && breakState.requesterViewerId === selfViewerId;
  const alreadyAcked = selfViewerId !== null && breakState.willingViewers.some((w) => w.viewerId === selfViewerId);
  const controllerAccess = getBreakOverrideAccess(playbackControl, isHost, isRequester, false);
  const cancelAccess = getBreakOverrideAccess(playbackControl, isHost, isRequester, true);

  return (
    <Flex vertical gap="small">
      {missedBreakMs !== null && (
        <Alert
          type="info"
          showIcon
          data-testid="break-missed-alert"
          title={<Typography.Text style={tabularNums}>{buildBreakReturnBannerText(missedBreakMs)}</Typography.Text>}
          action={
            <Button size="small" onClick={onDismissMissed} data-testid="break-missed-dismiss-btn">
              Đã hiểu
            </Button>
          }
        />
      )}

      {breakSteppedAway && (
        <Alert
          type="warning"
          showIcon
          data-testid="break-stepped-away-alert"
          title="Bạn đang tạm đi luôn (như Away)"
          description="Phòng vẫn phát và không chờ bạn; chất lượng hình đã giảm để nhẹ máy. Khi quay lại bạn sẽ nhập vào vị trí phòng (không xem lại riêng)."
          action={
            <Button
              type="primary"
              size="small"
              onClick={() => void onReturn().catch(() => undefined)}
              data-testid="break-away-return-btn"
            >
              Tôi quay lại rồi
            </Button>
          }
        />
      )}

      {breakState.active && breakState.phase === "requested" && (
        <Alert
          type="info"
          showIcon
          data-testid="break-request-banner"
          title={`✋ ${breakState.requesterDisplayName ?? "Viewer"} báo cần nghỉ${breakState.note ? `: ${breakState.note}` : ""}`}
          description={
            <Flex vertical gap={4}>
              <Typography.Text type="secondary">
                Break Request không tự dừng phim — người giữ Playback Control chọn đoạn lắng để tạm dừng.
              </Typography.Text>
              {breakState.willingViewers.length > 0 && (
                <Space size={4} wrap data-testid="break-willing-list">
                  <Typography.Text type="secondary">Sẵn sàng chờ:</Typography.Text>
                  {breakState.willingViewers.map((w) => (
                    <Tag key={w.viewerId} color="blue">
                      👍 {w.displayName}
                    </Tag>
                  ))}
                </Space>
              )}
            </Flex>
          }
          action={
            <Space wrap size="small">
              {!isRequester && (
                <Button
                  size="small"
                  disabled={alreadyAcked}
                  onClick={() => void onAcknowledge().catch(() => undefined)}
                  data-testid="break-ack-btn"
                >
                  {alreadyAcked ? "Đã 👍 dừng ở đoạn lắng" : "👍 dừng ở đoạn lắng"}
                </Button>
              )}
              {roomPlaying && (
                <Tooltip title={controllerAccess.lockedReason ?? "Tạm dừng phòng ở đoạn lắng để chờ"}>
                  <Button
                    size="small"
                    disabled={!controllerAccess.allowed}
                    onClick={onPauseAtQuietScene}
                    data-testid="break-pause-btn"
                  >
                    Pause ở đoạn lắng
                  </Button>
                </Tooltip>
              )}
              {isRequester && (
                <Button
                  size="small"
                  onClick={() => void onStepAway().catch(() => undefined)}
                  data-testid="break-step-away-btn"
                >
                  Đi luôn
                </Button>
              )}
              {cancelAccess.allowed && (
                <Button
                  size="small"
                  onClick={() => void onCancel().catch(() => undefined)}
                  data-testid="break-cancel-btn"
                >
                  Huỷ
                </Button>
              )}
            </Space>
          }
        />
      )}

      {breakState.active && breakState.phase === "pausedWaiting" && (
        <Alert
          type="warning"
          showIcon
          data-testid="break-paused-banner"
          title={`⏸️ Phòng đang giữ dừng để chờ ${breakState.requesterDisplayName ?? "Viewer"}${breakState.note ? ` (${breakState.note})` : ""}`}
          description="Phòng giữ pause tới khi người nghỉ báo đã quay lại (chạy lại bằng lệnh hẹn giờ đếm ngược 3-2-1)."
          action={
            <Space wrap size="small">
              {isRequester && (
                <>
                  <Button
                    type="primary"
                    size="small"
                    onClick={() => void onReturn().catch(() => undefined)}
                    data-testid="break-return-btn"
                  >
                    Tôi quay lại rồi
                  </Button>
                  <Button
                    size="small"
                    onClick={() => void onStepAway().catch(() => undefined)}
                    data-testid="break-step-away-btn"
                  >
                    Đi luôn
                  </Button>
                </>
              )}
              <Tooltip title={controllerAccess.lockedReason ?? "Cho cả phòng chạy tiếp sớm"}>
                <Button
                  size="small"
                  disabled={!controllerAccess.allowed}
                  onClick={onRunEarly}
                  data-testid="break-run-early-btn"
                >
                  Chạy sớm
                </Button>
              </Tooltip>
              <Tooltip title={cancelAccess.lockedReason ?? "Huỷ Break Request"}>
                <Button
                  size="small"
                  disabled={!cancelAccess.allowed}
                  onClick={() => void onCancel().catch(() => undefined)}
                  data-testid="break-cancel-btn"
                >
                  Huỷ
                </Button>
              </Tooltip>
            </Space>
          }
        />
      )}

      {breakState.active && breakState.phase === "resuming" && (
        <Alert
          type="success"
          showIcon
          data-testid="break-resuming-banner"
          title={
            <span data-testid="break-countdown">
              ▶️ {breakState.requesterDisplayName ?? "Viewer"} đã quay lại · chạy lại sau{" "}
              <Typography.Text strong style={tabularNums}>
                {countdownSecondsLeft} s
              </Typography.Text>{" "}
              (3-2-1)
            </span>
          }
          description="Mọi người sẽ phát lại đồng thời khi đếm ngược về 0."
          action={
            <Space wrap size="small">
              <Tooltip title={controllerAccess.lockedReason ?? "Bắt đầu phát ngay lập tức"}>
                <Button
                  type="primary"
                  size="small"
                  disabled={!controllerAccess.allowed}
                  onClick={onRunEarly}
                  data-testid="break-run-early-btn"
                >
                  Chạy ngay
                </Button>
              </Tooltip>
              <Tooltip title={cancelAccess.lockedReason ?? "Huỷ đếm ngược và giữ tạm dừng"}>
                <Button
                  size="small"
                  disabled={!cancelAccess.allowed}
                  onClick={() => void onCancel().catch(() => undefined)}
                  data-testid="break-cancel-btn"
                >
                  Huỷ
                </Button>
              </Tooltip>
            </Space>
          }
        />
      )}
    </Flex>
  );
}
