import { PauseOutlined, CaretRightOutlined } from "@ant-design/icons";
import { Button, Flex, InputNumber, Space, Tooltip, Typography } from "antd";
import { useState } from "react";

type PlaybackControlsProps = {
  disabled: boolean;
  disabledReason: string | null;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (positionMs: number) => void;
};

export function PlaybackControls({ disabled, disabledReason, onPlay, onPause, onSeek }: PlaybackControlsProps) {
  const [seekSeconds, setSeekSeconds] = useState<number | null>(0);

  return (
    <Flex vertical gap={4}>
      <Tooltip title={disabled ? disabledReason : null}>
        <Space wrap title={disabledReason ?? undefined}>
          <Button icon={<CaretRightOutlined />} disabled={disabled} onClick={onPlay} data-testid="play">
            Play
          </Button>
          <Button icon={<PauseOutlined />} disabled={disabled} onClick={onPause} data-testid="pause">
            Pause
          </Button>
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
        </Space>
      </Tooltip>
      {disabled && disabledReason && (
        <Typography.Text type="secondary" data-testid="playback-controls-disabled-reason">
          {disabledReason}
        </Typography.Text>
      )}
    </Flex>
  );
}
