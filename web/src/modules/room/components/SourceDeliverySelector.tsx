import { LockOutlined } from "@ant-design/icons";
import { Alert, Flex, Input, Radio, Select, Space, Tag, Typography } from "antd";

import type { DeliveryMode, PlayoutPriority, SourceKind } from "~/lib/contracts";
import type { LibraryEntry } from "~/modules/library/library.types";
import { SCENARIOS_CATALOG } from "~/lib/scenarios/catalog";
import type { ScenariosCatalog } from "~/lib/scenarios/scenarios";
import {
  DELIVERY_MODE_LABELS,
  PLAYOUT_PRIORITY_LABELS,
  SOURCE_LABELS,
  SOURCE_PRIORITY_ORDER,
  defaultSyncPolicyForSource,
  isLiveSourceKind,
  resolveDeliveryModeOptions,
  sourceLockedReason,
  usableDeliveryMode,
} from "~/lib/source/sourceRules";
import { ScenarioProsConsCard } from "~/modules/room/components/ScenarioProsConsCard";

export type SourceDeliveryDraft = {
  source: SourceKind;
  deliveryMode: DeliveryMode;
  playoutPriority: PlayoutPriority | null;
  target: string;
};

type SourceDeliverySelectorProps = {
  value: SourceDeliveryDraft;
  disabled?: boolean;
  lockedReason?: string | null;
  library?: readonly LibraryEntry[];
  roomForecast: string;
  prosConsOpen?: boolean;
  showPlayoutPriority?: boolean;
  catalog?: ScenariosCatalog;
  onChange: (next: SourceDeliveryDraft) => void;
};

export function SourceDeliverySelector({
  value,
  disabled = false,
  lockedReason = null,
  library = [],
  roomForecast,
  prosConsOpen = false,
  showPlayoutPriority = true,
  catalog = SCENARIOS_CATALOG,
  onChange,
}: SourceDeliverySelectorProps) {
  const modeResolution = resolveDeliveryModeOptions(value.source, value.deliveryMode, catalog);
  const live = isLiveSourceKind(value.source);
  const defaultPolicy = defaultSyncPolicyForSource(value.source);

  const handleSourceChange = (nextSource: SourceKind) => {
    const resolvedMode = usableDeliveryMode(nextSource, value.deliveryMode, catalog);
    const nextPriority: PlayoutPriority | null = isLiveSourceKind(nextSource)
      ? (value.playoutPriority ?? "synchronized")
      : null;
    onChange({
      source: nextSource,
      deliveryMode: resolvedMode,
      playoutPriority: nextPriority,
      target: nextSource === value.source ? value.target : "",
    });
  };

  const handleDeliveryModeChange = (nextMode: DeliveryMode) => {
    const resolved = resolveDeliveryModeOptions(value.source, nextMode, catalog);
    onChange({
      ...value,
      deliveryMode: resolved.effectiveMode,
    });
  };

  return (
    <Flex vertical gap="middle" data-testid="source-delivery-selector">
      {disabled && lockedReason && (
        <Alert type="warning" showIcon title={lockedReason} data-testid="source-selector-locked-reason" />
      )}

      <Flex vertical gap={6}>
        <Typography.Text strong>Source (theo thứ tự ưu tiên)</Typography.Text>
        <Radio.Group
          value={value.source}
          disabled={disabled}
          onChange={(e) => handleSourceChange(e.target.value as SourceKind)}
          data-testid="source-kind-group"
        >
          <Space wrap>
            {SOURCE_PRIORITY_ORDER.map((kind, index) => (
              <Radio.Button
                key={kind}
                value={kind}
                disabled={disabled || sourceLockedReason(kind) !== null}
                data-testid={`source-option-${kind}`}
              >
                {`${index + 1}. ${SOURCE_LABELS[kind]}`}
              </Radio.Button>
            ))}
          </Space>
        </Radio.Group>
        {SOURCE_PRIORITY_ORDER.map((kind) => {
          const reason = sourceLockedReason(kind);
          return (
            reason && (
              <Typography.Text key={kind} type="secondary" data-testid={`source-locked-${kind}`}>
                <LockOutlined /> {reason}
              </Typography.Text>
            )
          );
        })}
      </Flex>

      <Flex vertical gap={6}>
        <Space size="small" wrap>
          <Typography.Text strong>Delivery Mode</Typography.Text>
          {modeResolution.fixed && (
            <Tag color="blue" data-testid="delivery-mode-fixed-tag">
              {`Cố định: ${DELIVERY_MODE_LABELS[modeResolution.effectiveMode]}`}
            </Tag>
          )}
        </Space>
        <Radio.Group
          value={modeResolution.effectiveMode}
          disabled={disabled}
          onChange={(e) => handleDeliveryModeChange(e.target.value as DeliveryMode)}
          data-testid="delivery-mode-group"
        >
          <Space wrap>
            {modeResolution.options.map((opt) => (
              <Radio.Button
                key={opt.value}
                value={opt.value}
                disabled={disabled || !opt.enabled}
                data-testid={`delivery-mode-option-${opt.value}`}
              >
                {opt.label}
              </Radio.Button>
            ))}
          </Space>
        </Radio.Group>
        {!modeResolution.fixed &&
          modeResolution.options.map(
            (opt) =>
              opt.lockedReason && (
                <Typography.Text key={opt.value} type="secondary" data-testid={`delivery-mode-locked-${opt.value}`}>
                  <LockOutlined /> {opt.lockedReason}
                </Typography.Text>
              ),
          )}
        {modeResolution.fixed && modeResolution.fixedReason && (
          <Alert
            type="info"
            showIcon
            data-testid="delivery-mode-fixed-reason"
            title={`Chỉ Media File cho chọn Delivery Mode (${DELIVERY_MODE_LABELS[modeResolution.effectiveMode]} cố định)`}
            description={modeResolution.fixedReason}
          />
        )}
      </Flex>

      {live && showPlayoutPriority && (
        <Flex vertical gap={6} data-testid="source-playout-priority-section">
          <Typography.Text strong>Playout Priority (Source live)</Typography.Text>
          <Radio.Group
            value={value.playoutPriority ?? "synchronized"}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, playoutPriority: e.target.value as PlayoutPriority })}
            data-testid="playout-priority-group"
          >
            <Space wrap>
              {(["synchronized", "interactive"] as const).map((priority) => (
                <Radio.Button key={priority} value={priority} data-testid={`playout-priority-${priority}`}>
                  {PLAYOUT_PRIORITY_LABELS[priority]}
                </Radio.Button>
              ))}
            </Space>
          </Radio.Group>
          <Typography.Text type="secondary">
            {value.playoutPriority === "interactive"
              ? "Chế độ Interactive: ưu tiên độ trễ tương tác, khoá Wait for All (Sync Policy mặc định: Degrade then Skip)."
              : `Chế độ Synchronized: ưu tiên Skew thấp trước, mở khoá Wait for All (mặc định Room: ${defaultPolicy === "degradeThenSkip" ? "Degrade then Skip" : "Wait for All"}).`}
          </Typography.Text>
        </Flex>
      )}

      {value.source === "mediaFile" && (
        <Flex vertical gap="small">
          <Typography.Text strong>Media File (tuỳ chọn từ Library hoặc đường dẫn)</Typography.Text>
          {library.length > 0 && (
            <Select
              allowClear
              showSearch={{ optionFilterProp: "label" }}
              disabled={disabled}
              placeholder="Chọn file trong Library…"
              value={library.some((f) => f.path === value.target) ? value.target : undefined}
              onChange={(next) => onChange({ ...value, target: next ?? "" })}
              data-testid="library-file-select"
              options={library.map(({ path, name, analysis }) => ({
                value: path,
                label: analysis
                  ? `${name} (${analysis.fps.trueFps.toFixed(3)} fps · ${analysis.video ? `${analysis.video.width}×${analysis.video.height} ${analysis.video.hdr}` : "không có hình"})`
                  : `${name} (sẽ phân tích khi chọn)`,
              }))}
            />
          )}
          <Input
            disabled={disabled}
            value={value.target}
            onChange={(e) => onChange({ ...value, target: e.target.value })}
            placeholder="Ví dụ: phim/ten-phim.mkv (file trong thư mục media của server)"
            data-testid="source-target-input"
          />
        </Flex>
      )}

      {value.source === "externalUrl" && (
        <Flex vertical gap="small">
          <Typography.Text strong>Đường dẫn External URL</Typography.Text>
          <Input
            disabled={disabled}
            value={value.target}
            onChange={(e) => onChange({ ...value, target: e.target.value })}
            placeholder="https://www.youtube.com/watch?v=..."
            data-testid="source-target-input"
          />
        </Flex>
      )}

      {value.source === "virtualBrowser" && (
        <Flex vertical gap="small">
          <Typography.Text strong>Trang mở trên Virtual Browser (tuỳ chọn)</Typography.Text>
          <Input
            disabled={disabled}
            value={value.target}
            onChange={(e) => onChange({ ...value, target: e.target.value })}
            placeholder="https://..."
            data-testid="source-target-input"
          />
        </Flex>
      )}

      {value.source === "hostScreen" && (
        <Alert
          type="warning"
          showIcon
          data-testid="host-screen-warning"
          title="Host Screen là ưu tiên cuối (Host luôn thấy trực tiếp nguồn)"
          description="Khi phát màn hình từ máy Host, mỗi bậc chất lượng simulcast thêm sẽ tốn CPU/GPU và upload trên chính máy của Host."
        />
      )}

      <ScenarioProsConsCard
        catalog={catalog}
        source={value.source}
        deliveryMode={modeResolution.effectiveMode}
        playoutPriority={live ? (value.playoutPriority ?? "synchronized") : null}
        roomForecast={roomForecast}
        defaultOpen={prosConsOpen}
      />
    </Flex>
  );
}
