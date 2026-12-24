import type { DeliveryMode, PlayoutPriority, SourceKind } from "~/lib/contracts";
import {
  sourceFixedDeliveryReason,
  type ScenarioDeliveryMode,
  type ScenarioSource,
  type ScenariosCatalog,
} from "~/lib/scenarios/scenarios";

// Thứ tự Source đúng theo docs/product/overview.md (Media File -> External URL -> Virtual Browser -> Host Screen).
export const SOURCE_PRIORITY_ORDER: readonly SourceKind[] = [
  "mediaFile",
  "externalUrl",
  "virtualBrowser",
  "hostScreen",
];

export const SOURCE_LABELS: Record<SourceKind, string> = {
  mediaFile: "Media File",
  externalUrl: "External URL",
  virtualBrowser: "Virtual Browser",
  hostScreen: "Host Screen",
};

export const DELIVERY_MODE_LABELS: Record<DeliveryMode, string> = {
  clientPlayback: "Client Playback",
  serverStream: "Server Stream",
};

export const PLAYOUT_PRIORITY_LABELS: Record<PlayoutPriority, string> = {
  synchronized: "Synchronized",
  interactive: "Interactive",
};

const SOURCE_TO_SCENARIO: Record<SourceKind, ScenarioSource> = {
  mediaFile: "Media File",
  externalUrl: "External URL",
  virtualBrowser: "Virtual Browser",
  hostScreen: "Host Screen",
};

const MODE_TO_SCENARIO: Record<DeliveryMode, ScenarioDeliveryMode> = {
  clientPlayback: "Client Playback",
  serverStream: "Server Stream",
};

const SCENARIO_TO_MODE: Record<ScenarioDeliveryMode, DeliveryMode> = {
  "Client Playback": "clientPlayback",
  "Server Stream": "serverStream",
};

export function toScenarioSource(source: SourceKind): ScenarioSource {
  return SOURCE_TO_SCENARIO[source];
}

export function toScenarioDeliveryMode(mode: DeliveryMode): ScenarioDeliveryMode {
  return MODE_TO_SCENARIO[mode];
}

export function toScenarioPlayoutPriority(
  priority: PlayoutPriority | null,
): "Synchronized" | "Interactive" | undefined {
  if (priority === "synchronized") return "Synchronized";
  if (priority === "interactive") return "Interactive";
  return undefined;
}

export function isLiveSourceKind(source: SourceKind): boolean {
  return source === "virtualBrowser" || source === "hostScreen";
}

export type DeliveryModeOption = {
  value: DeliveryMode;
  label: string;
  enabled: boolean;
  lockedReason: string | null;
};

export type DeliveryModeResolution = {
  effectiveMode: DeliveryMode;
  fixed: boolean;
  fixedReason: string | null;
  options: readonly DeliveryModeOption[];
};

// Chỉ Media File cho chọn Delivery Mode; các Source khác cố định kèm lý do đọc từ docs/scenarios.md.
export function resolveDeliveryModeOptions(
  source: SourceKind,
  requestedMode: DeliveryMode,
  catalog: ScenariosCatalog,
): DeliveryModeResolution {
  const scenarioSource = toScenarioSource(source);
  const fixedFromDoc = sourceFixedDeliveryReason(catalog, scenarioSource);

  if (!fixedFromDoc) {
    return {
      effectiveMode: requestedMode,
      fixed: false,
      fixedReason: null,
      options: [
        { value: "clientPlayback", label: DELIVERY_MODE_LABELS.clientPlayback, enabled: true, lockedReason: null },
        { value: "serverStream", label: DELIVERY_MODE_LABELS.serverStream, enabled: true, lockedReason: null },
      ],
    };
  }

  const fixedMode = SCENARIO_TO_MODE[fixedFromDoc.fixedMode];
  const fixedReason = fixedFromDoc.reason;

  return {
    effectiveMode: fixedMode,
    fixed: true,
    fixedReason,
    options: (["clientPlayback", "serverStream"] as const).map((mode) => ({
      value: mode,
      label: DELIVERY_MODE_LABELS[mode],
      enabled: mode === fixedMode,
      lockedReason: mode === fixedMode ? null : fixedReason,
    })),
  };
}

export function defaultSyncPolicyForSource(source: SourceKind): "waitForAll" | "degradeThenSkip" {
  return isLiveSourceKind(source) ? "degradeThenSkip" : "waitForAll";
}

// Lựa chọn UX: thời gian tối thiểu mỗi giai đoạn Joining khi đổi sang Source không cần tải file cục bộ
// (External URL / Virtual Browser / Host Screen), để mọi Viewer thấy rõ giai đoạn Joining (user-journey.md mục 3, 8).
export const SOURCE_JOIN_LOAD_STEP_MS = 120;
export const SOURCE_JOIN_MERGE_STEP_MS = 80;
