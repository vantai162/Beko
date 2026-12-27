import type {
  AwayMachineState,
  AwayModeSetting,
  AwayOptionAvailability,
  AwayPreferences,
  EffectiveAwayPlan,
  ViewerAwayCoordination,
} from "~/lib/away/away";
import type { PerceivedAudioSnapshot } from "~/lib/skew/perceived";

export type RoomAwayController = {
  preferences: AwayPreferences;
  machine: AwayMachineState;
  coordination: ViewerAwayCoordination;
  options: readonly AwayOptionAvailability[];
  plan: EffectiveAwayPlan;
  selectAwayMode: (mode: AwayModeSetting) => void;
  setFeatureEnabled: (enabled: boolean) => void;
  setDontRemindOnReturn: (dontRemind: boolean) => void;
  openSettingsFromBreadcrumb: () => void;
};

export type PerceivedSkewViewModel = {
  snapshot: PerceivedAudioSnapshot;
  // Mẫu Perceived Skew gần nhất để log/báo cáo (#17); không phải mục tiêu Skew render.
  lastSample: { renderSkewMs: number; perceivedSkewMs: number } | null;
};
