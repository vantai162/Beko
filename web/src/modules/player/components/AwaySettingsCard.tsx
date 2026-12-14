import { Card, Flex, Radio, Select, Space, Switch, Typography, theme } from "antd";

import {
  AWAY_DEBOUNCE_MS,
  AWAY_RETURN_CLIENT_SETTLE_MS,
  AWAY_RETURN_WEBRTC_SETTLE_MS,
  DRIFT_TICK_INTERVAL_MS,
  type AwayModeSetting,
  type AwayOptionAvailability,
  type AwayPreferences,
  type EffectiveAwayPlan,
} from "~/lib/away/away";
import type { DeliveryScenarioPreset, DeliveryScenarioPresetId } from "~/modules/player/player.types";
import { tabularNums } from "~/shared/theme/tokens";

type AwaySettingsCardProps = {
  presets: readonly DeliveryScenarioPreset[];
  activePreset: DeliveryScenarioPreset;
  preferences: AwayPreferences;
  options: readonly AwayOptionAvailability[];
  plan: EffectiveAwayPlan;
  onSelectPreset: (id: DeliveryScenarioPresetId) => void;
  onSelectMode: (mode: AwayModeSetting) => void;
  onToggleFeature: (enabled: boolean) => void;
  onToggleDontRemind: (dontRemind: boolean) => void;
};

export function AwaySettingsCard({
  presets,
  activePreset,
  preferences,
  options,
  plan,
  onSelectPreset,
  onSelectMode,
  onToggleFeature,
  onToggleDontRemind,
}: AwaySettingsCardProps) {
  const { token } = theme.useToken();

  return (
    <Card size="small" title="Viewer Settings · Khi ẩn tab (Away)">
      <Flex vertical gap="middle">
        <Flex vertical gap={4}>
          <Typography.Text strong>Delivery Mode &amp; tập Variant của Room</Typography.Text>
          <Select
            data-testid="delivery-preset-select"
            value={activePreset.id}
            onChange={(value) => onSelectPreset(value)}
            options={presets.map((p) => ({ value: p.id, label: p.label }))}
          />
          <Typography.Text type="secondary">{activePreset.description}</Typography.Text>
        </Flex>

        <Flex justify="space-between" align="center">
          <Space vertical size={0}>
            <Typography.Text strong>Tự tiết kiệm hình khi tab ẩn</Typography.Text>
            <Typography.Text type="secondary">
              Âm thanh luôn giữ nguyên; Picture-in-Picture luôn được miễn.
            </Typography.Text>
          </Space>
          <Switch checked={preferences.featureEnabled} onChange={onToggleFeature} data-testid="away-feature-switch" />
        </Flex>

        <Flex vertical gap="small">
          <Typography.Text strong>Mức hình khi ẩn tab</Typography.Text>
          <Radio.Group
            value={preferences.mode}
            disabled={!preferences.featureEnabled}
            onChange={(e) => onSelectMode(e.target.value as AwayModeSetting)}
            data-testid="away-mode-radio-group"
          >
            <Space vertical size="small">
              {options.map((opt) => (
                <Flex key={opt.mode} vertical gap={2}>
                  <Radio
                    value={opt.mode}
                    disabled={!preferences.featureEnabled || !opt.enabled}
                    data-testid={`away-mode-${opt.mode}`}
                  >
                    {opt.label}
                  </Radio>
                  {opt.lockedReason && (
                    <Typography.Text
                      type="secondary"
                      data-testid={`away-lock-reason-${opt.mode}`}
                      style={{ marginLeft: 24, fontSize: token.fontSizeSM }}
                    >
                      Bị khoá: {opt.lockedReason}
                    </Typography.Text>
                  )}
                </Flex>
              ))}
            </Space>
          </Radio.Group>
        </Flex>

        <Flex justify="space-between" align="center">
          <Typography.Text>Nhắc lại bằng breadcrumb mỗi lần quay về tab</Typography.Text>
          <Switch
            checked={!preferences.dontRemindOnReturn}
            onChange={(checked) => onToggleDontRemind(!checked)}
            data-testid="away-reminder-switch"
          />
        </Flex>

        {plan.browserNote && (
          <Typography.Text type="secondary" data-testid="away-browser-note">
            Cơ chế áp dụng: {plan.browserNote}
          </Typography.Text>
        )}

        <Typography.Text type="secondary" style={{ ...tabularNums, fontSize: token.fontSizeSM }}>
          Ngưỡng: debounce {AWAY_DEBOUNCE_MS} ms (lựa chọn UX) · Drift Worker {DRIFT_TICK_INTERVAL_MS} ms · ổn định quay
          lại {AWAY_RETURN_CLIENT_SETTLE_MS} ms (Client) / {AWAY_RETURN_WEBRTC_SETTLE_MS} ms (Server Stream).
        </Typography.Text>
      </Flex>
    </Card>
  );
}
