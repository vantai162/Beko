import type {
  AwayMachineState,
  AwayOptionAvailability,
  AwayPreferences,
  DeliveryMode,
  EffectiveAwayPlan,
  PlaybackVariant,
  ViewerAwayCoordination,
} from "~/lib/away/away";
import type { DriftTickerMode } from "~/lib/away/driftTicker";

export type DeliveryScenarioPresetId = "serverStreamWithLow" | "clientPlaybackOriginalOnly" | "clientPlaybackWithLow";

export type DeliveryScenarioPreset = {
  id: DeliveryScenarioPresetId;
  label: string;
  description: string;
  deliveryMode: DeliveryMode;
  variants: readonly PlaybackVariant[];
  selectedVariant: PlaybackVariant;
};

export type AwayTelemetrySnapshot = {
  workerMode: DriftTickerMode;
  workerTickCount: number;
  lastWorkerTickAtMs: number | null;
  lastRecoveryMs: number | null;
  activeWidth: number;
  activeHeight: number;
};

export type AwaySessionViewModel = {
  presets: readonly DeliveryScenarioPreset[];
  activePreset: DeliveryScenarioPreset;
  preferences: AwayPreferences;
  machine: AwayMachineState;
  coordination: ViewerAwayCoordination;
  options: readonly AwayOptionAvailability[];
  plan: EffectiveAwayPlan;
  telemetry: AwayTelemetrySnapshot;
  isPlaying: boolean;
  isLocallyMuted: boolean;
  pipSupported: boolean;
  playbackError: string | null;
};
