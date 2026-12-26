import { safeLocalStorage, type StorageLike } from "~/lib/away/awaySettings";

export const ALLOW_DEGRADE_STORAGE_KEY = "beko:viewer-settings:allow-degrade:v1";

// Viewer có cho tạm hạ khi lag không; mặc định cho (quality.md mục 19).
export function loadAllowDegrade(storage: StorageLike | null = safeLocalStorage()): boolean {
  try {
    return storage?.getItem(ALLOW_DEGRADE_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function saveAllowDegrade(allow: boolean, storage: StorageLike | null = safeLocalStorage()): void {
  try {
    storage?.setItem(ALLOW_DEGRADE_STORAGE_KEY, String(allow));
  } catch {
    // Hết quota hay cửa sổ ẩn danh: lựa chọn chỉ giữ trong lượt này.
  }
}
