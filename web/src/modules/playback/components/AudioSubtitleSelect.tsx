import { Flex, Select, Typography } from "antd";

import { chooseTrackIndexByLanguage, formatLanguagePriority } from "~/lib/playback/viewerPreferences";
import type { ViewerPreferences } from "~/lib/playback/viewerPreferences";
import type { AudioTrackInfo, SubtitleTrackInfo } from "~/modules/library/library.types";

type AudioSubtitleSelectProps = {
  audioTracks: readonly AudioTrackInfo[];
  subtitleTracks: readonly SubtitleTrackInfo[];
  preferences: ViewerPreferences;
  onChange: (next: ViewerPreferences) => void;
};

// Chọn track âm thanh / phụ đề của riêng Viewer (#61, #67): thay đổi không ảnh hưởng Skew của Room,
// không chờ Host hay Room. Mỗi selector bị khoá đều hiện lý do, không ẩn.
export function AudioSubtitleSelect({ audioTracks, subtitleTracks, preferences, onChange }: AudioSubtitleSelectProps) {
  if (audioTracks.length === 0 && subtitleTracks.length === 0) {
    return null;
  }

  const selectedAudio = chooseTrackIndexByLanguage(audioTracks, preferences.audioLanguages);
  const selectedSubtitle = preferences.subtitleEnabled
    ? chooseTrackIndexByLanguage(subtitleTracks, preferences.subtitleLanguages)
    : -1;

  const audioOptions = audioTracks.map((track, index) => ({
    value: String(index),
    label: `${track.language.toUpperCase()} · ${track.codec} ${track.channels === 2 ? "stereo" : `${track.channels} kênh`}`,
  }));
  const subtitleOptions = [
    { value: "off", label: "Tắt phụ đề" },
    ...subtitleTracks.map((track, index) => ({
      value: String(index),
      label: `${track.language.toUpperCase()} · ${track.codec}`,
    })),
  ];

  const lockedAudioReason =
    audioTracks.length <= 1 ? "File này chỉ có một track âm thanh; không thể chọn track khác." : null;
  const lockedSubtitleReason =
    subtitleTracks.length === 0
      ? "File này không có phụ đề text."
      : !preferences.subtitleEnabled
        ? "Phụ đề đang tắt; bật để chọn track."
        : null;

  return (
    <Flex vertical gap={8} data-testid="audio-subtitle-select">
      {audioTracks.length > 0 && (
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">Âm thanh của riêng bạn</Typography.Text>
          <Select
            aria-label="Âm thanh của riêng bạn"
            data-testid="audio-track-select"
            style={{ width: "100%", maxWidth: 420 }}
            value={String(Math.max(0, selectedAudio))}
            disabled={lockedAudioReason !== null}
            options={audioOptions}
            onChange={(value: string) => {
              const index = Number(value);
              const language = audioTracks[index]?.language;
              if (language) {
                onChange({
                  ...preferences,
                  audioLanguages: [
                    language.toLowerCase(),
                    ...preferences.audioLanguages.filter((l) => l !== language.toLowerCase()),
                  ],
                });
              }
            }}
          />
          {lockedAudioReason && <Typography.Text type="secondary">{lockedAudioReason}</Typography.Text>}
        </Flex>
      )}

      {subtitleTracks.length > 0 && (
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">Phụ đề của riêng bạn</Typography.Text>
          <Flex gap="small" wrap>
            <Select
              aria-label="Phụ đề của riêng bạn"
              data-testid="subtitle-track-select"
              style={{ width: "100%", maxWidth: 420 }}
              value={selectedSubtitle < 0 ? "off" : String(selectedSubtitle)}
              options={subtitleOptions}
              onChange={(value: string) => {
                if (value === "off") {
                  onChange({ ...preferences, subtitleEnabled: false });
                  return;
                }
                const language = subtitleTracks[Number(value)]?.language;
                if (language) {
                  const code = language.toLowerCase();
                  onChange({
                    ...preferences,
                    subtitleEnabled: true,
                    subtitleLanguages: [code, ...preferences.subtitleLanguages.filter((l) => l !== code)],
                  });
                }
              }}
            />
          </Flex>
          {lockedSubtitleReason && <Typography.Text type="secondary">{lockedSubtitleReason}</Typography.Text>}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {`Ưu tiên đã nhớ: ${formatLanguagePriority(preferences.subtitleLanguages)}`}
          </Typography.Text>
        </Flex>
      )}
    </Flex>
  );
}
