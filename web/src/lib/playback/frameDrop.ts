// Ngưỡng tỉ lệ rớt frame để Auto hạ hoặc đề xuất hạ (#68, quality.md "Máy đuối").
// Nguồn: Chromium `video_renderer_impl.cc` [S15] drop frame khi decode/render không kịp deadline;
// `playback-method.md` §2.3 (`decodingInfo` chỉ trả "có decoder", không trả "máy phát mượt");
// `sync-policy.md` nguyên tắc thường trực (ưu tiên chất lượng, không hạ nhầm máy tốt).
// Đo bằng `HTMLVideoElement.getVideoPlaybackQuality()` (totalVideoFrames / droppedVideoFrames).

export const FRAME_DROP_WINDOWS_MS = {
  // Cửa sổ đếm 5 s: đủ dài để không phản ứng với một cú giật khởi tạo, ngắn để máy yếu được hạ trong ~5–10 s.
  sampleWindowMs: 5_000,
  // Bỏ qua 1 s đầu sau đổi mức/seek/resume: buffer đang nạp lại, droppedVideoFrames tăng không đại diện năng lực giải mã.
  warmupAfterSwitchMs: 1_000,
  // Tối thiểu 60 frame trong cửa sổ để tỉ lệ có nghĩa (30 fps × 2 s); ít hơn là tín hiệu nạp/chuyển cảnh, không kết luận.
  minFramesInWindow: 60,
} as const;

export const FRAME_DROP_THRESHOLDS = {
  // Auto hạ (khi Viewer bật "Cho phép tạm hạ khi lag"): ≥ 5% frame rớt trong cửa sổ 5 s.
  // Lựa chọn UX có nguồn: [S15] Chrome drop frame có chủ đích để bám audio clock; 5% (~3 frame/60 fps mỗi giây)
  // là mức mắt dễ nhận đứng hình nhẹ, và cao hơn nhiễu đo vốn có trên máy dev (xem docs/research/frame-drop-threshold.md).
  autoDegradeRatio: 0.05,
  // Đề xuất hạ một lần (khi Viewer chọn cố định, không tự hạ): ≥ 10% frame rớt — máy đuối rõ rệt, không làm phiền
  // người đã chủ động chọn mức cao khi chỉ rớt lẻ tẻ.
  suggestDegradeRatio: 0.1,
  // Sau khi hạ/đề xuất: không xét lại trong 10 s để tránh hạ dây chuyền khi mức mới còn đang nạp.
  cooldownAfterActionMs: 10_000,
  // Hysteresis để lên lại: ≤ 1% rớt liên tục 30 s mới coi máy đã khỏe, tránh lên xuống liên tục.
  safeToUpgradeRatio: 0.01,
  safeToUpgradeStableMs: 30_000,
} as const;

export type FrameQualitySample = {
  atMs: number;
  totalVideoFrames: number;
  droppedVideoFrames: number;
};

export type FrameDropDecision = "none" | "autoDegrade" | "suggestDegrade" | "safeToUpgrade";

export type FrameDropTrackerState = {
  // Mẫu gần nhất trong cửa sổ; mỗi mẫu là giá trị tích luỹ của getVideoPlaybackQuality().
  samples: FrameQualitySample[];
  lastActionAtMs: number | null;
  lastSwitchAtMs: number;
  safeSinceMs: number | null;
};

export function initialFrameDropTracker(atMs: number): FrameDropTrackerState {
  return { samples: [], lastActionAtMs: null, lastSwitchAtMs: atMs, safeSinceMs: null };
}

// Báo hiệu vừa đổi mức/seek/resume: xoá cửa sổ, bắt đầu warmup.
export function notePlaybackSwitch(state: FrameDropTrackerState, atMs: number): FrameDropTrackerState {
  return { ...state, samples: [], lastSwitchAtMs: atMs, safeSinceMs: null };
}

function dropRatioInWindow(
  samples: readonly FrameQualitySample[],
  atMs: number,
): {
  ratio: number;
  frames: number;
} | null {
  const from = atMs - FRAME_DROP_WINDOWS_MS.sampleWindowMs;
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last || first.atMs > from || last.atMs < from + FRAME_DROP_WINDOWS_MS.sampleWindowMs / 2) {
    return null;
  }
  const frames = last.totalVideoFrames - first.totalVideoFrames;
  if (frames < FRAME_DROP_WINDOWS_MS.minFramesInWindow) {
    return null;
  }
  const dropped = Math.max(0, last.droppedVideoFrames - first.droppedVideoFrames);
  return { ratio: Math.min(1, dropped / frames), frames };
}

// Một mẫu mỗi ~500 ms (chu kỳ đã dùng trong hidden-tab-away.md). `allowAutoDegrade` phản ánh công tắc
// "Cho phép tạm hạ khi lag" của Viewer; tắt thì chỉ đề xuất một lần, không ép hạ.
export function evaluateFrameDrop(
  state: FrameDropTrackerState,
  sample: FrameQualitySample,
  allowAutoDegrade: boolean,
): { state: FrameDropTrackerState; decision: FrameDropDecision; ratio: number | null } {
  const from = sample.atMs - FRAME_DROP_WINDOWS_MS.sampleWindowMs;
  const samples = [...state.samples, sample].filter((s) => s.atMs >= from);
  const next = { ...state, samples };

  if (sample.atMs - next.lastSwitchAtMs < FRAME_DROP_WINDOWS_MS.warmupAfterSwitchMs) {
    return { state: next, decision: "none", ratio: null };
  }
  if (next.lastActionAtMs !== null && sample.atMs - next.lastActionAtMs < FRAME_DROP_THRESHOLDS.cooldownAfterActionMs) {
    return { state: next, decision: "none", ratio: null };
  }

  const window = dropRatioInWindow(samples, sample.atMs);
  if (!window) {
    return { state: next, decision: "none", ratio: null };
  }

  if (
    window.ratio >=
    (allowAutoDegrade ? FRAME_DROP_THRESHOLDS.autoDegradeRatio : FRAME_DROP_THRESHOLDS.suggestDegradeRatio)
  ) {
    return {
      state: { ...next, lastActionAtMs: sample.atMs, safeSinceMs: null },
      decision: allowAutoDegrade ? "autoDegrade" : "suggestDegrade",
      ratio: window.ratio,
    };
  }

  if (window.ratio <= FRAME_DROP_THRESHOLDS.safeToUpgradeRatio) {
    const safeSinceMs = next.safeSinceMs ?? sample.atMs;
    if (sample.atMs - safeSinceMs >= FRAME_DROP_THRESHOLDS.safeToUpgradeStableMs) {
      return {
        state: { ...next, lastActionAtMs: sample.atMs, safeSinceMs: null },
        decision: "safeToUpgrade",
        ratio: window.ratio,
      };
    }
    return { state: { ...next, safeSinceMs }, decision: "none", ratio: window.ratio };
  }
  return { state: { ...next, safeSinceMs: null }, decision: "none", ratio: window.ratio };
}

// Câu thông báo cho breadcrumb/đề xuất: nêu rõ tỉ lệ đo được và mức đang phát, không hứa "luôn mượt".
export function formatFrameDropReason(ratio: number, fromLabel: string, toLabel: string): string {
  const percent = (ratio * 100).toFixed(0);
  return `Máy bạn đang rớt ~${percent}% frame ở ${fromLabel}. Thử ${toLabel}?`;
}
