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

// Phần chưa làm: hiện nhưng khoá kèm lý do (user-journey.md mục 5). Gỡ khỏi đây khi Source hoặc Delivery Mode đó phát được.
const SOURCE_NOT_BUILT: Partial<Record<SourceKind, string>> = {
  virtualBrowser: "Virtual Browser chưa có trong bản này, nên Room sẽ không có hình.",
  hostScreen: "Host Screen chưa có trong bản này, nên Room sẽ không có hình.",
};
const MEDIA_FILE_SERVER_STREAM_NOT_BUILT =
  "Server Stream cho Media File chưa có trong bản này; hãy dùng Client Playback.";

export function sourceLockedReason(source: SourceKind): string | null {
  return SOURCE_NOT_BUILT[source] ?? null;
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
        {
          value: "serverStream",
          label: DELIVERY_MODE_LABELS.serverStream,
          enabled: false,
          lockedReason: MEDIA_FILE_SERVER_STREAM_NOT_BUILT,
        },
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

// Delivery Mode khi đổi sang Source khác: giữ lựa chọn đang có nếu dùng được, không thì lấy cái dùng được đầu tiên.
export function usableDeliveryMode(
  source: SourceKind,
  requestedMode: DeliveryMode,
  catalog: ScenariosCatalog,
): DeliveryMode {
  const { effectiveMode, options } = resolveDeliveryModeOptions(source, requestedMode, catalog);
  const usable = options.filter((opt) => opt.enabled);
  return (usable.find((opt) => opt.value === effectiveMode) ?? usable[0])?.value ?? effectiveMode;
}

export function defaultSyncPolicyForSource(source: SourceKind): "waitForAll" | "degradeThenSkip" {
  return isLiveSourceKind(source) ? "degradeThenSkip" : "waitForAll";
}

// Lựa chọn UX: thời gian tối thiểu mỗi giai đoạn Joining khi đổi sang Source không cần tải file cục bộ
// (External URL / Virtual Browser / Host Screen), để mọi Viewer thấy rõ giai đoạn Joining (user-journey.md mục 3, 8).
export const SOURCE_JOIN_LOAD_STEP_MS = 120;
export const SOURCE_JOIN_MERGE_STEP_MS = 80;
