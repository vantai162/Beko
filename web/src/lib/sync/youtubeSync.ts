// Ngưỡng và logic thuần đồng bộ cho External URL · YouTube IFrame API (docs/research/youtube-iframe-api.md, #81).

export type YouTubeSyncMode = "free" | "seek" | "rateSeek" | "coarseRateSeek";

export type YouTubeRateCorrection = { kind: "rate"; rate: number } | { kind: "seek" };

export type YouTubeSyncConfig = {
  mode: YouTubeSyncMode;
  deadZoneMs: number;
  rateEnterMs: number;
  seekThresholdMs: number;
  rateDelta: number;
  activeRate: number;
};

export type YouTubeErrorCategory =
  "embedBlocked" | "missingReferer" | "notFoundOrRemoved" | "invalidParam" | "html5PlayerError" | "unknown";

// Ràng buộc viewport và Referer từ YouTube API Services RMF / Reference ([S1], [S2], test Error 153 ở [R0]).
export const YOUTUBE_MIN_VIEWPORT_WIDTH_PX = 200;
export const YOUTUBE_MIN_VIEWPORT_HEIGHT_PX = 200;
export const YOUTUBE_RECOMMENDED_WIDTH_PX = 480;
export const YOUTUBE_RECOMMENDED_HEIGHT_PX = 270;
export const YOUTUBE_REFERRER_POLICY = "strict-origin-when-cross-origin";

// Chu kỳ postMessage gốc (infoDelivery.currentTime) và độ trôi nội suy getCurrentTime() đo trên Chrome/Edge ([R0]).
export const YOUTUBE_RAW_INFODELIVERY_INTERVAL_MS = 270;
export const YOUTUBE_GET_CURRENT_TIME_RESIDUAL_P99_MS = 2;

// Bước tốc độ: getAvailablePlaybackRates() trả 0.25 nhưng setPlaybackRate() thực tế chạy bước 0.05 ([R0]).
export const YOUTUBE_RATE_FINE_STEP = 0.05;
export const YOUTUBE_RATE_LEGACY_STEP = 0.25;
export const YOUTUBE_DEFAULT_RATE_DELTA = 0.05;
export const YOUTUBE_COARSE_RATE_DELTA = 0.25;

// Tham số Drift Correction đã kiểm chứng trên lab 5 & 2 cửa sổ Chrome/Edge ([R0] + #4).
export const YOUTUBE_SAMPLE_INTERVAL_MS = 100;
export const YOUTUBE_ERROR_WINDOW_MS = 500;
export const YOUTUBE_DEAD_ZONE_MS = 15;
export const YOUTUBE_RATE_ENTER_MS = 35;
export const YOUTUBE_SEEK_THRESHOLD_MS = 250;
// Lựa chọn UX: slightly above max measured seekTo latency (~455 ms in [R0]) so seekTo resolves reliably for commands/Joining.
export const YOUTUBE_SEEK_RESOLVE_TIMEOUT_MS = 700;
// Lựa chọn UX: đủ sau playVideo() để nhận biết Chromium chặn autoplay có tiếng và chuyển tạm mute nếu cần.
export const YOUTUBE_AUTOPLAY_CHECK_MS = 450;
// Lựa chọn: chặn bão seek khi seekTo mất 300–455 ms tải lại.
export const YOUTUBE_SEEK_COOLDOWN_MS = 3_500;
export const YOUTUBE_INITIAL_SEEK_LEAD_MS = 110;
export const YOUTUBE_MIN_SEEK_LEAD_MS = 40;
export const YOUTUBE_MAX_SEEK_LEAD_MS = 260;
export const YOUTUBE_SEEK_LEAD_GAIN = 0.6;
export const YOUTUBE_POST_SEEK_SETTLE_MS = 1_400;

// Mục tiêu Skew đo thô bằng getCurrentTime() cho YouTube không quảng cáo; không bảo đảm <= 100 ms ở mức render rVFC.
export const YOUTUBE_TARGET_SKEW_P50_MS = 40;
export const YOUTUBE_TARGET_SKEW_P99_MS = 100;

export const DEFAULT_YOUTUBE_SYNC_CONFIG: YouTubeSyncConfig = {
  mode: "rateSeek",
  deadZoneMs: YOUTUBE_DEAD_ZONE_MS,
  rateEnterMs: YOUTUBE_RATE_ENTER_MS,
  seekThresholdMs: YOUTUBE_SEEK_THRESHOLD_MS,
  rateDelta: YOUTUBE_DEFAULT_RATE_DELTA,
  activeRate: 1,
};

// Chọn bước tốc độ thực tế mà player sẽ áp dụng (mặc định bước mịn 0.05 từ UI slider YouTube; fallback về mảng API nếu cần).
export function snapYouTubeRate(
  requestedRate: number,
  fineStepSupported = true,
  availableRates?: readonly number[],
): number {
  if (fineStepSupported) {
    const clamped = Math.max(0.25, Math.min(2, requestedRate));
    // Làm tròn xuống theo bội 0.05 khớp [R0] (1.04 -> 1.00, 1.05 -> 1.05, 1.09 -> 1.05, 0.99 -> 0.95).
    const snapped = Math.floor(clamped * 20 + 1e-6) / 20;
    return Number(snapped.toFixed(2));
  }
  const rates =
    availableRates && availableRates.length > 0
      ? [...availableRates].sort((a, b) => a - b)
      : [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  if (requestedRate >= 1) {
    const below = rates.filter((r) => r >= 1 && r <= requestedRate + 1e-6);
    return below.length > 0 ? below[below.length - 1] : 1;
  }
  const above = rates.filter((r) => r <= 1 && r >= requestedRate - 1e-6);
  return above.length > 0 ? above[0] : 1;
}

// Quyết định chỉnh lệch cho YouTube với giữ trễ một chiều (tránh đảo chiều qua 0 khi bước tốc độ tối thiểu là ±5%).
// errorMs dương: Viewer đi trước Room, nên chậm lại.
export function decideYouTubeCorrection(errorMs: number, config: YouTubeSyncConfig): YouTubeRateCorrection {
  if (config.mode === "free") {
    return { kind: "rate", rate: 1 };
  }
  const absErr = Math.abs(errorMs);
  if (absErr >= config.seekThresholdMs) {
    return { kind: "seek" };
  }
  if (config.mode === "seek") {
    return { kind: "rate", rate: 1 };
  }
  const delta = config.mode === "coarseRateSeek" ? YOUTUBE_COARSE_RATE_DELTA : config.rateDelta;
  const downRate = Number((1 - delta).toFixed(2));
  const upRate = Number((1 + delta).toFixed(2));

  if (absErr >= config.rateEnterMs) {
    return { kind: "rate", rate: errorMs > 0 ? downRate : upRate };
  }
  if (config.activeRate < 1 && errorMs <= config.deadZoneMs) {
    return { kind: "rate", rate: 1 };
  }
  if (config.activeRate > 1 && errorMs >= -config.deadZoneMs) {
    return { kind: "rate", rate: 1 };
  }
  if (absErr <= config.deadZoneMs) {
    return { kind: "rate", rate: 1 };
  }
  return { kind: "rate", rate: config.activeRate };
}

// Chỉ học lead sau khi seek hoặc resume từ buffer; bỏ qua lần khởi động nguội từ trạng thái CUED.
export function nextYouTubeSeekLeadMs(
  currentLeadMs: number,
  errorAfterSeekMs: number,
  fromColdCuedStartup: boolean,
): number {
  if (fromColdCuedStartup) {
    return currentLeadMs;
  }
  return Math.max(
    YOUTUBE_MIN_SEEK_LEAD_MS,
    Math.min(YOUTUBE_MAX_SEEK_LEAD_MS, currentLeadMs - YOUTUBE_SEEK_LEAD_GAIN * errorAfterSeekMs),
  );
}

export function classifyYouTubeError(code: number): { category: YouTubeErrorCategory; userMessage: string } {
  switch (code) {
    case 101:
    case 150:
      return {
        category: "embedBlocked",
        userMessage:
          "Chủ video YouTube đã tắt quyền nhúng (lỗi 101/150). Host hãy chuyển sang Virtual Browser để cả phòng cùng xem.",
      };
    case 153:
      return {
        category: "missingReferer",
        userMessage:
          "YouTube từ chối phát vì thiếu header Referer (lỗi 153). Kiểm tra chính sách Referrer-Policy của trang.",
      };
    case 100:
      return {
        category: "notFoundOrRemoved",
        userMessage: "Không tìm thấy video YouTube hoặc video đang đặt riêng tư (lỗi 100).",
      };
    case 2:
      return { category: "invalidParam", userMessage: "Tham số video YouTube không hợp lệ (lỗi 2)." };
    case 5:
      return { category: "html5PlayerError", userMessage: "Trình phát HTML5 của YouTube gặp sự cố nội bộ (lỗi 5)." };
    default:
      return { category: "unknown", userMessage: `Trình phát YouTube báo lỗi mã ${code}.` };
  }
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  let candidate: string | null = null;
  if (host === "youtu.be") {
    candidate = url.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/watch") {
      candidate = url.searchParams.get("v");
    } else if (parts.length >= 2 && (parts[0] === "embed" || parts[0] === "shorts" || parts[0] === "live")) {
      candidate = parts[1];
    }
  }
  return candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
}
