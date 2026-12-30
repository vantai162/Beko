import { Flex, Slider, Typography } from "antd";

import { formatMediaPosition } from "~/lib/roomNotices";
import { useSeekBar } from "~/modules/playback/playback.hooks";
import { tabularNums } from "~/shared/theme/tokens";

type SeekBarProps = {
  durationMs: number | null;
  roomPositionMs: () => number;
  disabled: boolean;
  onSeek: (positionMs: number) => void;
};

export function SeekBar({ durationMs, roomPositionMs, disabled, onSeek }: SeekBarProps) {
  const { shownMs, preview, commit } = useSeekBar(roomPositionMs, durationMs ?? Infinity, onSeek);
  const durationSec = durationMs === null ? 0 : Math.floor(durationMs / 1000);

  return (
    <Flex align="center" gap="middle" data-testid="seek-bar">
      <Slider
        style={{ flex: 1 }}
        min={0}
        max={durationSec}
        value={Math.floor(shownMs / 1000)}
        disabled={disabled || durationMs === null}
        tooltip={{ formatter: (seconds) => formatMediaPosition((seconds ?? 0) * 1000) }}
        ariaLabelForHandle="Vị trí của phòng"
        ariaValueTextFormatterForHandle={(seconds) => formatMediaPosition(seconds * 1000)}
        onChange={(seconds) => preview(seconds * 1000)}
        onChangeComplete={(seconds) => commit(seconds * 1000)}
      />
      <Typography.Text style={tabularNums} data-testid="seek-bar-time">
        {`${formatMediaPosition(shownMs)} / ${durationMs === null ? "--:--" : formatMediaPosition(durationMs)}`}
      </Typography.Text>
    </Flex>
  );
}
