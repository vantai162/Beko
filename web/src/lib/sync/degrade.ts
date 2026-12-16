// Quyết định của Degrade then Skip cho một Lagging Viewer (sync-policy.md mục 9): hạ chất lượng dần, ở mức thấp nhất
// mà vẫn Lagging thì nhảy tới vị trí Room, lên lại khi ổn định đủ lâu, có hysteresis. Ngưỡng lấy từ số đo của
// docs/research/sync-zones.md (#6). Mức 0 là mức Viewer tự chọn; Beko không bao giờ hạ quá mức Viewer cho phép.

import type { SyncZone } from "~/lib/sync/zones";

export type DegradeThresholds = {
  // Cửa sổ trượt để đếm đợt Lagging và tổng thời gian Lagging.
  windowMs: number;
  // Hạ (hoặc nhảy) khi trong cửa sổ có ngần này đợt Lagging...
  laggingEpisodes: number;
  // ...hoặc tổng thời gian Lagging đạt ngần này.
  laggingMs: number;
  // Sau mỗi lần hạ, nhảy hay lên: không xét tiếp trong khoảng này (mức mới còn đang nạp).
  settleAfterSwitchMs: number;
  // Không Lagging liên tục ngần này thì thử lên một mức.
  upgradeStableMs: number;
  // Lên xong mà phải hạ lại trong khoảng này thì lần sau chờ lâu gấp upgradeBackoff, tối đa maxUpgradeStableMs.
  upgradeProbationMs: number;
  upgradeBackoff: number;
  maxUpgradeStableMs: number;
};

export type DegradeAction = "none" | "degrade" | "skip" | "upgrade";

export type DegradeState = {
  level: number;
  lagging: { fromMs: number; toMs: number | null }[];
  lastSwitchAtMs: number;
  lastUpgradeAtMs: number | null;
  upgradeStableMs: number;
};

export function initialDegradeState(atMs: number, t: DegradeThresholds): DegradeState {
  return { level: 0, lagging: [], lastSwitchAtMs: atMs, lastUpgradeAtMs: null, upgradeStableMs: t.upgradeStableMs };
}

function trackLagging(state: DegradeState, atMs: number, zone: SyncZone, windowMs: number): DegradeState["lagging"] {
  const spans = state.lagging.filter((s) => s.toMs === null || s.toMs >= atMs - windowMs);
  const open = spans.length > 0 && spans[spans.length - 1].toMs === null;
  if (zone === "lagging" && !open) {
    return [...spans, { fromMs: atMs, toMs: null }];
  }
  if (zone !== "lagging" && open) {
    return [...spans.slice(0, -1), { ...spans[spans.length - 1], toMs: atMs }];
  }
  return spans;
}

function laggingMsInWindow(spans: DegradeState["lagging"], atMs: number, windowMs: number): number {
  const from = atMs - windowMs;
  return spans.reduce((sum, s) => sum + Math.max(0, (s.toMs ?? atMs) - Math.max(s.fromMs, from)), 0);
}

// levels: số mức Viewer cho phép (1 khi Viewer tắt "tạm hạ khi lag": nhảy thẳng).
export function nextDegrade(
  state: DegradeState,
  atMs: number,
  zone: SyncZone,
  levels: number,
  t: DegradeThresholds,
): { state: DegradeState; action: DegradeAction } {
  const lagging = trackLagging(state, atMs, zone, t.windowMs);
  const current = { ...state, lagging };
  if (atMs - current.lastSwitchAtMs < t.settleAfterSwitchMs) {
    return { state: current, action: "none" };
  }

  const recent = lagging.filter((s) => s.fromMs >= atMs - t.windowMs && s.fromMs >= current.lastSwitchAtMs);
  const trouble =
    recent.length >= t.laggingEpisodes ||
    laggingMsInWindow(
      lagging.filter((s) => s.fromMs >= current.lastSwitchAtMs),
      atMs,
      t.windowMs,
    ) >= t.laggingMs;
  if (trouble) {
    const failedUpgrade = current.lastUpgradeAtMs !== null && atMs - current.lastUpgradeAtMs <= t.upgradeProbationMs;
    const upgradeStableMs = failedUpgrade
      ? Math.min(t.maxUpgradeStableMs, current.upgradeStableMs * t.upgradeBackoff)
      : current.upgradeStableMs;
    const base = { ...current, lagging: [], lastSwitchAtMs: atMs, upgradeStableMs };
    return current.level < levels - 1
      ? { state: { ...base, level: current.level + 1 }, action: "degrade" }
      : { state: base, action: "skip" };
  }

  const lastLaggingEnd = lagging.reduce((latest, s) => Math.max(latest, s.toMs ?? atMs), current.lastSwitchAtMs);
  if (current.level > 0 && zone !== "lagging" && atMs - lastLaggingEnd >= current.upgradeStableMs) {
    return {
      state: { ...current, level: current.level - 1, lagging: [], lastSwitchAtMs: atMs, lastUpgradeAtMs: atMs },
      action: "upgrade",
    };
  }
  return { state: current, action: "none" };
}

// Client Playback: số đo lab `playout-lab.sh zones` (Viewer 650 kbps phát bản gốc ~900 kbps: lag mãn tính) và
// `zones-degraded` (cùng mạng, bản Transcode ~470 kbps: đã hạ), chạy lại bằng docs/research/scripts/zone-replay.mjs.
export const CLIENT_PLAYBACK_DEGRADE: DegradeThresholds = {
  // Lag mãn tính đo được: đứng hình cách nhau 1,5–9 s; cửa sổ 10 s bỏ sót, 20 và 30 s cho cùng kết quả.
  windowMs: 20_000,
  // 3 đợt: phát hiện lag mãn tính sau 7–12 s và không hạ nhầm ai trong 30 lượt Viewer. 2 đợt nhanh hơn ~5 s nhưng hai
  // lần đứng ngắn tình cờ trong 20 s đã đủ hạ (lựa chọn: ưu tiên chất lượng, sync-policy.md nguyên tắc thường trực).
  laggingEpisodes: 3,
  // Một lần đứng hình 3 s cho đợt Lagging 3,1–3,3 s; ngưỡng 3 s hạ nhầm cả 6 lượt, 5 s thì không.
  laggingMs: 5_000,
  // Bằng thời gian về In sync dài nhất sau một nhiễu đo được (4,9 s): xét sớm hơn thì tính cả nhiễu của chính lần đổi mức.
  settleAfterSwitchMs: 5_000,
  // Lựa chọn UX: 3 cửa sổ liền không có vấn đề mới thử lên; lên hỏng ngay thì chờ gấp đôi, tối đa 8 phút, để một máy
  // yếu không lên xuống liên tục.
  upgradeStableMs: 60_000,
  upgradeProbationMs: 30_000,
  upgradeBackoff: 2,
  maxUpgradeStableMs: 480_000,
};

// Server Stream: CHƯA ĐO ĐƯỢC (#70, #5). Tạm như Client Playback, trừ thời gian chờ sau khi đổi mức: đổi layer của
// Server Stream có frame đầy đủ đầu tiên sau 400–424 ms (hidden-tab-away.md, kết quả 3), không phải nạp lại file.
export const SERVER_STREAM_DEGRADE: DegradeThresholds = {
  ...CLIENT_PLAYBACK_DEGRADE,
  settleAfterSwitchMs: 1_000,
};
