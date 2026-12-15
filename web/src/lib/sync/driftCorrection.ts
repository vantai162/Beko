// Drift Correction cho Client Playback (docs/research/client-playback-sync.md). Mọi ngưỡng lấy từ số đo của tài liệu đó.

export type DriftCorrectionMethod = "off" | "seek" | "rate";

export type DriftCorrectionConfig = {
  method: DriftCorrectionMethod;
  deadZoneMs: number;
  seekThresholdMs: number;
  maxRateDelta: number;
  convergeMs: number;
  rateStep: number;
};

export type Correction = { kind: "rate"; rate: number } | { kind: "seek" };

export const DRIFT_DEAD_ZONE_MS = 15;
export const DRIFT_SEEK_THRESHOLD_MS = 250;
export const DRIFT_MAX_RATE_DELTA = 0.05;
export const DRIFT_CONVERGE_MS = 2000;
export const DRIFT_ERROR_WINDOW_MS = 500;
export const DRIFT_RATE_STEP = 0.005;

export const DEFAULT_DRIFT_CORRECTION: DriftCorrectionConfig = {
  method: "rate",
  deadZoneMs: DRIFT_DEAD_ZONE_MS,
  seekThresholdMs: DRIFT_SEEK_THRESHOLD_MS,
  maxRateDelta: DRIFT_MAX_RATE_DELTA,
  convergeMs: DRIFT_CONVERGE_MS,
  rateStep: DRIFT_RATE_STEP,
};

// errorMs dương: Viewer đi trước phòng, nên chậm lại.
export function decideCorrection(errorMs: number, config: DriftCorrectionConfig): Correction {
  const size = Math.abs(errorMs);
  if (config.method === "off" || size <= config.deadZoneMs) {
    return { kind: "rate", rate: 1 };
  }
  if (size >= config.seekThresholdMs) {
    return { kind: "seek" };
  }
  if (config.method === "seek") {
    return { kind: "rate", rate: 1 };
  }
  const delta = Math.max(-config.maxRateDelta, Math.min(config.maxRateDelta, errorMs / config.convergeMs));
  const stepped = Math.max(1, Math.round(Math.abs(delta) / config.rateStep)) * config.rateStep * Math.sign(delta);
  return { kind: "rate", rate: 1 - stepped };
}

// Seek xong video còn đứng nạp lại một lúc, nên seek tới vị trí phòng tại lúc dự kiến chạy lại (lead). Lead học từ lệch
// của cửa sổ đầu tiên sau mỗi seek (cách của MediaSync: overshoot học từ thống kê các lần seek).
export const SEEK_LEAD_GAIN = 0.7;
// Chrome 159 đứng 200–265 ms sau play() và seek (số đo của tài liệu trên).
export const INITIAL_SEEK_LEAD_MS = 200;
export const MAX_SEEK_LEAD_MS = 2000;

export function nextSeekLeadMs(leadMs: number, errorAfterSeekMs: number): number {
  return Math.max(0, Math.min(MAX_SEEK_LEAD_MS, leadMs - SEEK_LEAD_GAIN * errorAfterSeekMs));
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
