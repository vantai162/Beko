import type { LagCause } from "~/lib/sync/degradeController";

// Vì sao bị tạm hạ hay bị nhảy, nói cho người xem (quality.md mục 21).
export const LAG_CAUSE_TEXT: Record<LagCause, string> = {
  network: "Mạng của bạn không tải kịp video.",
  device: "Máy của bạn không phát kịp video.",
  server: "Server quá tải: mã hoá hình chậm hơn thời gian thực.",
};
