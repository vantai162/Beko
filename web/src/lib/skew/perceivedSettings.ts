export const PERCEIVED_STORAGE_KEY = "beko:viewer-settings:perceived-skew:v1";

export type StoredPerceivedSettings = {
  manualOffsetMs: number;
};

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

export function loadPerceivedSettings(storage: StorageLike | null = safeLocalStorage()): StoredPerceivedSettings {
  if (!storage) {
    return { manualOffsetMs: 0 };
  }
  try {
    const raw = storage.getItem(PERCEIVED_STORAGE_KEY);
    if (!raw) {
      return { manualOffsetMs: 0 };
    }
    const parsed = JSON.parse(raw) as Partial<StoredPerceivedSettings>;
    return {
      manualOffsetMs:
        typeof parsed.manualOffsetMs === "number" && Number.isFinite(parsed.manualOffsetMs) ? parsed.manualOffsetMs : 0,
    };
  } catch {
    return { manualOffsetMs: 0 };
  }
}

export function savePerceivedSettings(
  settings: StoredPerceivedSettings,
  storage: StorageLike | null = safeLocalStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(PERCEIVED_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Bỏ qua lỗi ghi khi trình duyệt chặn localStorage.
  }
}

function safeLocalStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
