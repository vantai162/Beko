import { safeLocalStorage, type StorageLike } from "~/lib/away/awaySettings";

export const VOLUME_STORAGE_KEY = "beko:viewer-settings:volume:v1";

// Âm lượng (0–1) của riêng Viewer này, nhớ theo trình duyệt như mọi Viewer Settings. Tắt tiếng là âm lượng 0, không đụng
// `muted`: cờ đó dành cho lúc trình duyệt chặn tự phát có tiếng (autoplay.ts).
export function loadVolume(storage: StorageLike | null = safeLocalStorage()): number {
  try {
    const raw = storage?.getItem(VOLUME_STORAGE_KEY);
    const value = raw ? Number(raw) : 1;
    return value >= 0 && value <= 1 ? value : 1;
  } catch {
    return 1;
  }
}

export function saveVolume(volume: number, storage: StorageLike | null = safeLocalStorage()): void {
  try {
    storage?.setItem(VOLUME_STORAGE_KEY, String(volume));
  } catch {
    // Hết quota hay cửa sổ ẩn danh: âm lượng chỉ giữ trong lượt này.
  }
}
