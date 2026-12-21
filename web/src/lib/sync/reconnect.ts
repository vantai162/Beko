// Chính sách thử kết nối lại SignalR (thay mặc định 4 lần / ~42 s của @microsoft/signalr để không bỏ cuộc quá sớm và
// kết hợp với onclose báo lỗi rõ khi hết lượt). Mọi mốc thời gian là lựa chọn UX.
export const RECONNECT_INITIAL_DELAYS_MS = [0, 2_000, 5_000, 10_000] as const;
export const RECONNECT_STEADY_DELAY_MS = 10_000;
// 4 lần đầu (17 s) + 26 lần × 10 s ≈ 4 phút 37 s trước khi dừng hẳn và nhường cho onclose báo người dùng.
export const RECONNECT_MAX_ATTEMPTS = 30;

export function nextReconnectDelayMs(previousRetryCount: number): number | null {
  if (previousRetryCount >= RECONNECT_MAX_ATTEMPTS) {
    return null;
  }
  return RECONNECT_INITIAL_DELAYS_MS[previousRetryCount] ?? RECONNECT_STEADY_DELAY_MS;
}
