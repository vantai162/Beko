import { FastForwardOutlined, PauseOutlined, CaretRightOutlined } from "@ant-design/icons";
import { Button, Flex, InputNumber, Space, Tag, Tooltip, Typography } from "antd";
import { useState } from "react";

import { tabularNums } from "~/shared/theme/tokens";

type LiveControlsProps = {
  liveDelaySeconds: number;
  jumpDisabled: boolean;
  jumpDisabledReason: string | null;
  onJumpToLive: () => void;
};

type PlaybackControlsProps = {
  disabled: boolean;
  disabledReason: string | null;
  allowSeek?: boolean;
  liveControls?: LiveControlsProps | null;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (positionMs: number) => void;
};

export function PlaybackControls({
  disabled,
  disabledReason,
  allowSeek = true,
  liveControls = null,
  onPlay,
  onPause,
  onSeek,
}: PlaybackControlsProps) {
  const [seekSeconds, setSeekSeconds] = useState<number | null>(0);

  return (
    <Flex vertical gap={4}>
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
