import type { FrameTiming } from "~/lib/contracts";

// 10 mẫu/s mỗi Viewer: sai số trung bình ≤ 3,7 ms so với khớp từng frame (docs/research/skew-measurement.md).
export const SKEW_SAMPLE_INTERVAL_MS = 100;
// Lựa chọn: gom mẫu gửi mỗi giây (5 Viewer → 5 bản tin/s mỗi Room thay vì 50).
export const FRAME_TIMING_BATCH_MS = 1000;

// Như sampleEvery() nhưng chạy dần theo từng frame: giữ frame đầu tiên của mỗi khoảng intervalMs.
export function createFrameTimingBatcher(intervalMs = SKEW_SAMPLE_INTERVAL_MS) {
  let nextAtMs = -Infinity;
  let batch: FrameTiming[] = [];
  return {
    offer(sample: FrameTiming) {
      // Seek lùi hay đồng hồ chỉnh lại: bắt đầu nhịp mới thay vì bỏ mẫu tới khi đuổi kịp mốc cũ.
      if (sample.presentedAtMs < nextAtMs - intervalMs) {
        nextAtMs = -Infinity;
      }
      if (sample.presentedAtMs >= nextAtMs) {
        batch.push(sample);
        nextAtMs = sample.presentedAtMs + intervalMs;
      }
    },
    take(): FrameTiming[] {
      const taken = batch;
      batch = [];
      return taken;
    },
  };
}
