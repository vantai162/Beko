// #17: ba cách giảm Perceived Skew rẻ (docs/product/skew-targets.md, docs/research/skew-budget.md mục 4.2).
// Không đặt mục tiêu cho Perceived Skew; mọi giá trị ở đây là bù/cảnh báo, không đổi Skew render.

export const PERCEIVED_AUDIO_LATENCY_SOURCE = {
  outputLatency: "outputLatency",
  manual: "manual",
  none: "none",
} as const;

export type PerceivedAudioLatencySource =
  (typeof PERCEIVED_AUDIO_LATENCY_SOURCE)[keyof typeof PERCEIVED_AUDIO_LATENCY_SOURCE];

export type PerceivedAudioDevice = {
  label: string;
  // Bluetooth A2DP SBC thường 150–300 ms [S26] skew-budget.md; chỉ cảnh báo, không khẳng định độ trễ đo được.
  bluetooth: boolean;
};

// Nhãn thiết bị do trình duyệt cung cấp có thể bị ẩn hoặc sai; đây là tín hiệu để cảnh báo, không phải phép đo.
export function detectAudioDevice(devices: readonly { kind: string; label: string }[]): PerceivedAudioDevice | null {
  const output = devices.find((d) => d.kind === "audiooutput" && d.label);
  if (!output) {
    return null;
  }
  return { label: output.label, bluetooth: /bluetooth|airpods|buds|headset/i.test(output.label) };
}

export type PerceivedAudioSnapshot = {
  source: PerceivedAudioLatencySource;
  outputLatencyMs: number | null;
  manualOffsetMs: number;
  // Tổng số ms cần trễ thêm cho hình (hoặc trừ vào lịch âm) để khớp giác quan.
  compensationMs: number;
  device: PerceivedAudioDevice | null;
  warning: string | null;
};

// Lựa chọn UX: giới hạn thanh chỉnh ±500 ms, đủ bù Bluetooth SBC (150–250 ms [S26]) mà không cho phép lệch vô hạn.
export const MANUAL_OFFSET_MIN_MS = -500;
export const MANUAL_OFFSET_MAX_MS = 500;

export function clampManualOffset(ms: number): number {
  if (!Number.isFinite(ms)) {
    return 0;
  }
  return Math.min(MANUAL_OFFSET_MAX_MS, Math.max(MANUAL_OFFSET_MIN_MS, ms));
}

// AudioContext.outputLatency có thể là 0 (chưa có thiết bị) hoặc vô hạn theo API; cả hai đều không dùng để bù.
export function readOutputLatencyMs(audioContext: { outputLatency?: number } | null): number | null {
  const raw = audioContext?.outputLatency;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw * 1000 : null;
}

export function perceivedAudioSnapshot(input: {
  outputLatencyMs: number | null;
  manualOffsetMs: number;
  device: PerceivedAudioDevice | null;
  outputLatencyAvailable: boolean;
}): PerceivedAudioSnapshot {
  const manual = clampManualOffset(input.manualOffsetMs);
  const auto = input.outputLatencyMs;
  const hasAuto = auto !== null;
  const source: PerceivedAudioLatencySource = hasAuto
    ? PERCEIVED_AUDIO_LATENCY_SOURCE.outputLatency
    : manual !== 0
      ? PERCEIVED_AUDIO_LATENCY_SOURCE.manual
      : PERCEIVED_AUDIO_LATENCY_SOURCE.none;
  const compensationMs = hasAuto ? auto + manual : manual;

  let warning: string | null = null;
  if (input.device?.bluetooth) {
    warning = hasAuto
      ? "Tai nghe Bluetooth có độ trễ lớn; Beko đang bù theo outputLatency. Nếu vẫn nghe muộn, chỉnh thêm bằng thanh lệch."
      : "Tai nghe Bluetooth có thể nghe muộn hơn hình; trình duyệt không báo outputLatency, hãy chỉnh lệch thủ công.";
  } else if (input.outputLatencyAvailable && !hasAuto) {
    warning = "Trình duyệt chưa báo outputLatency; dùng thanh lệch thủ công nếu bạn nghe muộn hơn hình.";
  }

  return {
    source,
    outputLatencyMs: input.outputLatencyMs,
    manualOffsetMs: manual,
    compensationMs,
    device: input.device,
    warning,
  };
}

export type PerceivedSkewSample = {
  // Giá trị app đang log cho Skew render (ms), đã có offset đồng hồ.
  renderSkewMs: number;
  snapshot: PerceivedAudioSnapshot;
};

// Perceived Skew là Skew render cộng chênh lệch bồi đắp giữa hai Viewer. Không có mục tiêu, chỉ để log/báo cáo.
export function estimatePerceivedSkewMs(sample: PerceivedSkewSample): number {
  return sample.renderSkewMs + sample.snapshot.compensationMs;
}
