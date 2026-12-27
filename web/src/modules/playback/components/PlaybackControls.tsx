import {
  CaretRightOutlined,
  FastForwardOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  PauseOutlined,
} from "@ant-design/icons";
import { Button, Flex, InputNumber, Space, Tag, Tooltip, Typography } from "antd";
import { useState } from "react";

import { SeekBar } from "~/modules/playback/components/SeekBar";
import { VolumeControl } from "~/modules/playback/components/VolumeControl";
import { tabularNums } from "~/shared/theme/tokens";

type LiveControlsProps = {
  liveDelaySeconds: number;
  jumpDisabled: boolean;
  jumpDisabledReason: string | null;
  onJumpToLive: () => void;
};

// Chỉ khi Beko tự vẽ thẻ video; trình phát của YouTube có sẵn âm lượng và toàn màn hình.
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
  // null: không biết phim dài bao nhiêu (YouTube, Source live) nên chỉ có ô nhập giây.
  timeline?: { durationMs: number; roomPositionMs: () => number } | null;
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
  timeline = null,
  liveControls = null,
  screenControls = null,
  onPlay,
  onPause,
  onSeek,
}: PlaybackControlsProps) {
  const [seekSeconds, setSeekSeconds] = useState<number | null>(0);

  return (
    <Flex vertical gap={4} data-testid="playback-controls">
      {timeline && allowSeek && <SeekBar {...timeline} disabled={disabled} onSeek={onSeek} />}
      <Space wrap align="center">
        <Tooltip title={disabled ? disabledReason : null}>
          <Space wrap title={disabledReason ?? undefined}>
            <Button icon={<CaretRightOutlined />} disabled={disabled} onClick={onPlay} data-testid="play">
              Play
            </Button>
            <Button icon={<PauseOutlined />} disabled={disabled} onClick={onPause} data-testid="pause">
              Pause
            </Button>
            {allowSeek && (
              <Space.Compact>
                <InputNumber
                  min={0}
                  value={seekSeconds}
                  onChange={setSeekSeconds}
                  suffix="s"
                  disabled={disabled}
                  aria-label="Vị trí seek (giây)"
                />
                <Button disabled={disabled || seekSeconds === null} onClick={() => onSeek((seekSeconds ?? 0) * 1000)}>
                  Seek
                </Button>
              </Space.Compact>
            )}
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
