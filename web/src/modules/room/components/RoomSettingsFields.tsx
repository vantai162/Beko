import {
  Alert,
  Button,
  Collapse,
  Divider,
  Flex,
  InputNumber,
  Radio,
  Select,
  Space,
  Typography,
  type RadioChangeEvent,
} from "antd";
import { useMemo, useState } from "react";

import { buildCeilingFpsOptions, buildCeilingHeightOptions } from "~/lib/adminAuth";
import type {
  PlaybackControl,
  PlayoutPriority,
  QualityCeilingSpec,
  RoomQualityCeiling,
  SourceKind,
  SyncPolicy,
} from "~/lib/contracts";
import {
  PLAYBACK_CONTROL_DESCRIPTIONS,
  PLAYBACK_CONTROL_LABELS,
  PLAYOUT_PRIORITY_DESCRIPTIONS,
  ROOM_SETTINGS_NON_HOST_REASON,
  SYNC_POLICY_DESCRIPTIONS,
  SYNC_POLICY_LABELS,
  WAIT_FOR_ALL_INTERACTIVE_LOCK_REASON,
  fallbackInstanceCeiling,
  formatQualityCeilingSummary,
  isWaitForAllLocked,
} from "~/lib/roomSettings";
import { PLAYOUT_PRIORITY_LABELS, isLiveSourceKind } from "~/lib/source/sourceRules";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";
import { WaitTimeoutInput } from "~/shared/components/WaitTimeoutInput";
import { tabularNums } from "~/shared/theme/tokens";

type QualityCeilingEditorProps = {
  ceiling: RoomQualityCeiling;
  instanceCeiling: QualityCeilingSpec;
  maxUploadInput: number;
  disabled: boolean;
  requiresApplyButton: boolean;
  applying?: boolean;
  onChangeImmediate?: (next: RoomQualityCeiling) => void;
  onApply?: (next: RoomQualityCeiling) => Promise<void>;
};

function QualityCeilingEditor({
  ceiling,
  instanceCeiling,
  maxUploadInput,
  disabled,
  requiresApplyButton,
  applying = false,
  onChangeImmediate,
  onApply,
}: QualityCeilingEditorProps) {
  const [draft, setDraft] = useState<RoomQualityCeiling>(ceiling);
  const effective = requiresApplyButton ? draft : ceiling;

  const heightOptions = useMemo(() => buildCeilingHeightOptions(instanceCeiling), [instanceCeiling]);
  const fpsOptions = useMemo(() => buildCeilingFpsOptions(instanceCeiling), [instanceCeiling]);

  const effectiveHeight = Math.min(effective.maxHeight, instanceCeiling.maxHeight);
  const effectiveFps = Math.min(effective.maxFps, instanceCeiling.maxFps);
  const dirty =
    requiresApplyButton &&
    (draft.maxHeight !== ceiling.maxHeight ||
      draft.maxFps !== ceiling.maxFps ||
      draft.reservedUploadMbps !== ceiling.reservedUploadMbps);

  const updateField = (patch: Partial<RoomQualityCeiling>) => {
    const next: RoomQualityCeiling = {
      maxHeight: Math.min(patch.maxHeight ?? effectiveHeight, instanceCeiling.maxHeight),
      maxFps: Math.min(patch.maxFps ?? effectiveFps, instanceCeiling.maxFps),
      reservedUploadMbps: patch.reservedUploadMbps ?? effective.reservedUploadMbps,
    };
    if (requiresApplyButton) {
      setDraft(next);
    } else {
      onChangeImmediate?.(next);
    }
  };

  return (
    <Flex vertical gap="small" data-testid="room-setting-quality-ceiling">
      <Space size="small" wrap>
        <Typography.Text strong>4. Quality Ceiling</Typography.Text>
        <Typography.Text type="secondary" style={tabularNums} data-testid="current-quality-ceiling-summary">
          {formatQualityCeilingSummary(ceiling)}
        </Typography.Text>
      </Space>

      <Flex gap="small" wrap>
        <Flex vertical gap={4} style={{ flex: 1, minWidth: 180 }}>
          <Typography.Text type="secondary">Trần độ phân giải Room</Typography.Text>
          <Select
            disabled={disabled}
            value={effectiveHeight}
            onChange={(maxHeight) => updateField({ maxHeight })}
            data-testid="room-ceiling-height-select"
            options={heightOptions.map((opt) => ({
              value: opt.value,
              disabled: !opt.enabled,
              label: opt.enabled ? opt.label : `${opt.label} (Khoá: ${opt.lockedReason})`,
            }))}
          />
        </Flex>

        <Flex vertical gap={4} style={{ flex: 1, minWidth: 160 }}>
          <Typography.Text type="secondary">Trần fps Room</Typography.Text>
          <Select
            disabled={disabled}
            value={effectiveFps}
            onChange={(maxFps) => updateField({ maxFps })}
            data-testid="room-ceiling-fps-select"
            options={fpsOptions.map((opt) => ({
              value: opt.value,
              disabled: !opt.enabled,
              label: opt.enabled ? opt.label : `${opt.label} (Khoá: ${opt.lockedReason})`,
            }))}
          />
        </Flex>

        <Flex vertical gap={4} style={{ flex: 1, minWidth: 200 }}>
          <Typography.Text type="secondary">{`Upload dự phòng (tối đa ${maxUploadInput.toFixed(1)} Mbit/s)`}</Typography.Text>
          <InputNumber
            disabled={disabled}
            min={0}
            max={maxUploadInput}
            step={5}
            value={effective.reservedUploadMbps}
            onChange={(val) => updateField({ reservedUploadMbps: typeof val === "number" ? val : 0 })}
            suffix="Mbit/s"
            style={{ width: "100%" }}
            data-testid="room-ceiling-upload-input"
          />
        </Flex>
      </Flex>

      <Flex justify="space-between" align="center" gap="small" wrap>
        <Typography.Text type="secondary" style={tabularNums}>
          {`Trần của instance: ${instanceCeiling.maxHeight}p · ${instanceCeiling.maxFps} fps · tổng upload ${instanceCeiling.totalUploadMbps.toFixed(1)} Mbit/s (Room không vượt instance).`}
        </Typography.Text>
        <Space size="small" wrap>
          {applying && <LoadingStageNote stage="qualityCeilingApplying" />}
          {requiresApplyButton && (
            <Button
              type="primary"
              size="small"
              disabled={disabled || !dirty}
              loading={applying}
              onClick={() => void onApply?.(draft)}
              data-testid="apply-quality-ceiling-btn"
            >
              Áp dụng Quality Ceiling
            </Button>
          )}
        </Space>
      </Flex>
    </Flex>
  );
}

type RoomSettingsFieldsProps = {
  source: SourceKind;
  syncPolicy: SyncPolicy;
  waitTimeoutMs: number;
  playbackControl: PlaybackControl;
  playoutPriority: PlayoutPriority | null;
  ceiling: RoomQualityCeiling;
  instanceCeiling: QualityCeilingSpec | null;
  maxUploadInput?: number;
  canEdit: boolean;
  requiresApplyCeiling?: boolean;
  applyingCeiling?: boolean;
  onSyncPolicyChange: (policy: SyncPolicy) => void;
  onWaitTimeoutChange: (ms: number) => void;
  onPlaybackControlChange: (control: PlaybackControl) => void;
  onPlayoutPriorityChange: (priority: PlayoutPriority) => void;
  onCeilingDraftChange?: (ceiling: RoomQualityCeiling) => void;
  onCeilingApply?: (ceiling: RoomQualityCeiling) => Promise<void>;
};

// Đủ 4 nhóm Room Settings theo CONTEXT.md (#37): Sync Policy (Free ở Nâng cao), Playback Control, Playout Priority
// (chỉ hiện cho Source live) và Quality Ceiling. Thao tác bị khoá hiện kèm lý do, không ẩn.
export function RoomSettingsFields({
  source,
  syncPolicy,
  waitTimeoutMs,
  playbackControl,
  playoutPriority,
  ceiling,
  instanceCeiling,
  maxUploadInput,
  canEdit,
  requiresApplyCeiling = false,
  applyingCeiling = false,
  onSyncPolicyChange,
  onWaitTimeoutChange,
  onPlaybackControlChange,
  onPlayoutPriorityChange,
  onCeilingDraftChange,
  onCeilingApply,
}: RoomSettingsFieldsProps) {
  const showPlayoutPriority = isLiveSourceKind(source);
  const waitForAllLocked = isWaitForAllLocked(source, playoutPriority);
  const effectiveInstanceCeiling = instanceCeiling ?? fallbackInstanceCeiling(ceiling);
  const uploadCap = maxUploadInput ?? effectiveInstanceCeiling.totalUploadMbps;

  const renderSyncPolicyOption = (policy: SyncPolicy) => {
    const locked = policy === "waitForAll" && waitForAllLocked;
    return (
      <Radio value={policy} disabled={!canEdit || locked} data-testid={`sync-policy-option-${policy}`}>
        <Flex vertical>
          <Typography.Text>{SYNC_POLICY_LABELS[policy]}</Typography.Text>
          <Typography.Text type="secondary">
            {locked ? WAIT_FOR_ALL_INTERACTIVE_LOCK_REASON : SYNC_POLICY_DESCRIPTIONS[policy]}
          </Typography.Text>
        </Flex>
      </Radio>
    );
  };

  return (
    <Flex vertical gap="middle" data-testid="room-settings-fields">
      {!canEdit && (
        <Alert type="info" showIcon title={ROOM_SETTINGS_NON_HOST_REASON} data-testid="room-settings-locked-reason" />
      )}

      <Flex vertical gap="small" data-testid="room-setting-sync-policy">
        <Typography.Text strong>1. Sync Policy</Typography.Text>
        <Radio.Group
          value={syncPolicy}
          disabled={!canEdit}
          onChange={(e: RadioChangeEvent) => onSyncPolicyChange(e.target.value as SyncPolicy)}
        >
          <Flex vertical gap="small">
            {renderSyncPolicyOption("waitForAll")}
            {renderSyncPolicyOption("degradeThenSkip")}
          </Flex>
        </Radio.Group>
        <Flex align="center" gap="small" wrap>
          <Typography.Text>Wait for All: chờ tối đa</Typography.Text>
          <WaitTimeoutInput valueMs={waitTimeoutMs} disabled={!canEdit} onChange={onWaitTimeoutChange} />
        </Flex>
        <Collapse
          size="small"
          defaultActiveKey={syncPolicy === "free" ? ["advanced"] : []}
          items={[
            {
              key: "advanced",
              label: "Nâng cao",
              children: (
                <Flex vertical gap="small" data-testid="sync-policy-advanced-free">
                  <Alert
                    type="warning"
                    showIcon
                    title="Free không chống spoil: chỉ dùng để đo đối chứng cho báo cáo."
                  />
                  <Radio.Group
                    value={syncPolicy}
                    disabled={!canEdit}
                    onChange={(e: RadioChangeEvent) => onSyncPolicyChange(e.target.value as SyncPolicy)}
                  >
                    {renderSyncPolicyOption("free")}
                  </Radio.Group>
                </Flex>
              ),
            },
          ]}
        />
      </Flex>

      <Divider style={{ margin: 0 }} />

      <Flex vertical gap="small" data-testid="room-setting-playback-control">
        <Typography.Text strong>2. Playback Control</Typography.Text>
        <Radio.Group
          value={playbackControl}
          disabled={!canEdit}
          onChange={(e: RadioChangeEvent) => onPlaybackControlChange(e.target.value as PlaybackControl)}
        >
          <Flex vertical gap="small">
            {(["everyone", "hostOnly"] as const).map((control) => (
              <Radio key={control} value={control} data-testid={`playback-control-option-${control}`}>
                <Flex vertical>
                  <Typography.Text>{PLAYBACK_CONTROL_LABELS[control]}</Typography.Text>
                  <Typography.Text type="secondary">{PLAYBACK_CONTROL_DESCRIPTIONS[control]}</Typography.Text>
                </Flex>
              </Radio>
            ))}
          </Flex>
        </Radio.Group>
      </Flex>

      {showPlayoutPriority && (
        <>
          <Divider style={{ margin: 0 }} />
          <Flex vertical gap="small" data-testid="room-setting-playout-priority">
            <Typography.Text strong>3. Playout Priority (Source live)</Typography.Text>
            <Radio.Group
              value={playoutPriority ?? "synchronized"}
              disabled={!canEdit}
              onChange={(e: RadioChangeEvent) => onPlayoutPriorityChange(e.target.value as PlayoutPriority)}
            >
              <Flex vertical gap="small">
                {(["synchronized", "interactive"] as const).map((priority) => (
                  <Radio key={priority} value={priority} data-testid={`room-playout-priority-option-${priority}`}>
                    <Flex vertical>
                      <Typography.Text>{PLAYOUT_PRIORITY_LABELS[priority]}</Typography.Text>
                      <Typography.Text type="secondary">{PLAYOUT_PRIORITY_DESCRIPTIONS[priority]}</Typography.Text>
                    </Flex>
                  </Radio>
                ))}
              </Flex>
            </Radio.Group>
          </Flex>
        </>
      )}

      <Divider style={{ margin: 0 }} />

      <QualityCeilingEditor
        key={`${ceiling.maxHeight}:${ceiling.maxFps}:${ceiling.reservedUploadMbps}:${effectiveInstanceCeiling.maxHeight}:${effectiveInstanceCeiling.maxFps}`}
        ceiling={ceiling}
        instanceCeiling={effectiveInstanceCeiling}
        maxUploadInput={uploadCap}
        disabled={!canEdit}
        requiresApplyButton={requiresApplyCeiling}
        applying={applyingCeiling}
        onChangeImmediate={onCeilingDraftChange}
        onApply={onCeilingApply}
      />
    </Flex>
  );
}
