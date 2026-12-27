import { MutedOutlined, SoundOutlined } from "@ant-design/icons";
import { Button, Flex, Slider } from "antd";

type VolumeControlProps = {
  volume: number;
  onChange: (volume: number) => void;
  onToggleMute: () => void;
};

// Viewer Setting: chỉ đổi âm lượng trên máy này, nên không khoá theo Playback Control.
export function VolumeControl({ volume, onChange, onToggleMute }: VolumeControlProps) {
  const label = volume > 0 ? "Tắt tiếng trên máy bạn" : "Bật lại tiếng";
  return (
    <Flex align="center" gap="small" data-testid="volume-control">
      <Button
        icon={volume > 0 ? <SoundOutlined /> : <MutedOutlined />}
        aria-label={label}
        title={label}
        onClick={onToggleMute}
        data-testid="mute-btn"
      />
      <Slider
        style={{ width: 96 }}
        min={0}
        max={100}
        value={Math.round(volume * 100)}
        ariaLabelForHandle="Âm lượng"
        tooltip={{ formatter: (percent) => `${percent}%` }}
        onChange={(percent) => onChange(percent / 100)}
      />
    </Flex>
  );
}
