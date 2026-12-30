import { Card, Flex, Select, Typography } from "antd";

import { formatLanguagePriority } from "~/lib/playback/viewerPreferences";
import type { ViewerPreferences } from "~/lib/playback/viewerPreferences";
import { tabularNums } from "~/shared/theme/tokens";

type ViewerPreferencesCardProps = {
  preferences: ViewerPreferences;
  audioLanguages: readonly string[];
  onChange: (next: ViewerPreferences) => void;
};

// Viewer Settings nhớ theo trình duyệt (#66, quality.md mục 28): ngôn ngữ ưu tiên của riêng Viewer,
// không lưu server và Host không ghi đè được.
export function ViewerPreferencesCard({ preferences, audioLanguages, onChange }: ViewerPreferencesCardProps) {
  const options = audioLanguages.map((language) => ({ value: language, label: language.toUpperCase() }));
  const preferred = preferences.audioLanguages[0] ?? null;

  return (
    <Card size="small" title="Viewer Settings (chỉ trên trình duyệt này)" data-testid="viewer-preferences-card">
      <Flex vertical gap="small">
        <Flex align="center" gap="small" wrap>
          <Typography.Text type="secondary">Ưu tiên ngôn ngữ âm thanh</Typography.Text>
          <Select
            aria-label="Ưu tiên ngôn ngữ âm thanh"
            data-testid="viewer-audio-language-select"
            allowClear
            placeholder="Mặc định của file"
            style={{ minWidth: 180 }}
            value={preferred}
            options={options}
            onChange={(value?: string) =>
              onChange({
                ...preferences,
                audioLanguages: value ? [value, ...preferences.audioLanguages.filter((l) => l !== value)] : [],
              })
            }
          />
        </Flex>
        <Typography.Text type="secondary" style={tabularNums}>
          {`Đang nhớ: ${formatLanguagePriority(preferences.audioLanguages)} · chất lượng: ${
            preferences.quality
              ? preferences.quality.kind === "auto"
                ? "Tự động"
                : preferences.quality.kind
              : "Tự động"
          }`}
        </Typography.Text>
      </Flex>
    </Card>
  );
}
