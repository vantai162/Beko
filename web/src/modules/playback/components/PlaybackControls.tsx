import {
  CaretRightOutlined,
  FastForwardOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  PauseOutlined,
} from "@ant-design/icons";
import { Button, Flex, Space, Tag, Tooltip, Typography } from "antd";

import { SeekBar } from "~/modules/playback/components/SeekBar";
import { VolumeControl } from "~/modules/playback/components/VolumeControl";
import { tabularNums } from "~/shared/theme/tokens";

type LiveControlsProps = {
  liveDelaySeconds: number;
  jumpDisabled: boolean;
  jumpDisabledReason: string | null;
  onJumpToLive: () => void;
};

type ScreenControlsProps = {
  volume: number;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
};

type PlaybackControlsProps = {
  disabled: boolean;
  disabledReason: string | null;
  allowSeek?: boolean;
  // durationMs null: chưa biết phim dài bao nhiêu (video chưa nạp xong).
  timeline: { durationMs: number | null; roomPositionMs: () => number };
  liveControls?: LiveControlsProps | null;
  screenControls?: ScreenControlsProps | null;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (positionMs: number) => void;
};

export function PlaybackControls({
  disabled,
  disabledReason,
  allowSeek = true,
  timeline,
  liveControls = null,
  screenControls = null,
  onPlay,
  onPause,
  onSeek,
}: PlaybackControlsProps) {
  return (
    <Flex vertical gap={4} data-testid="playback-controls">
      {allowSeek && <SeekBar {...timeline} disabled={disabled} onSeek={onSeek} />}
      <Space wrap align="center">
        <Tooltip title={disabled ? disabledReason : null}>
          <Space wrap title={disabledReason ?? undefined}>
            <Button icon={<CaretRightOutlined />} disabled={disabled} onClick={onPlay} data-testid="play">
              Play
            </Button>
            <Button icon={<PauseOutlined />} disabled={disabled} onClick={onPause} data-testid="pause">
              Pause
            </Button>
          </Space>
        </Tooltip>

        {liveControls && (
          <Space size="small" wrap data-testid="live-controls">
            <Tag
              color={liveControls.liveDelaySeconds > 0 ? "orange" : "green"}
              style={tabularNums}
              data-testid="live-delay-indicator"
            >
              {liveControls.liveDelaySeconds > 0
                ? `Trễ live ~${liveControls.liveDelaySeconds}s (do đã chờ)`
                : "Đang sát live"}
            </Tag>
            <Tooltip title={liveControls.jumpDisabled ? liveControls.jumpDisabledReason : null}>
              <Button
                icon={<FastForwardOutlined />}
                disabled={liveControls.jumpDisabled}
                onClick={liveControls.onJumpToLive}
                data-testid="jump-to-live-btn"
              >
                Về gần live
              </Button>
            </Tooltip>
          </Space>
        )}

        {screenControls && (
          <>
            <VolumeControl
              volume={screenControls.volume}
              onChange={screenControls.onVolumeChange}
              onToggleMute={screenControls.onToggleMute}
            />
            <Button
              icon={screenControls.fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
              onClick={screenControls.onToggleFullscreen}
              data-testid="fullscreen-btn"
            >
              {screenControls.fullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"}
            </Button>
          </>
        )}
      </Space>
      {disabled && disabledReason && (
        <Typography.Text type="secondary" data-testid="playback-controls-disabled-reason">
          {disabledReason}
        </Typography.Text>
      )}
      {liveControls?.jumpDisabled && liveControls.jumpDisabledReason && (
        <Typography.Text type="secondary" data-testid="jump-to-live-disabled-reason">
          {liveControls.jumpDisabledReason}
        </Typography.Text>
      )}
    </Flex>
  );
}
