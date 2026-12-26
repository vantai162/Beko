import { createDefaultAwayPreferences, type AwayModeSetting, type AwayPreferences } from "~/lib/away/away";

export const AWAY_SETTINGS_STORAGE_KEY = "beko:viewer-settings:away:v1";

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

const VALID_MODES = new Set<AwayModeSetting>(["audioOnly", "lowestVariant", "keepOriginal"]);

export function loadAwayPreferences(storage: StorageLike | null = safeLocalStorage()): AwayPreferences {
  const defaults = createDefaultAwayPreferences();
  if (!storage) {
    return defaults;
  }
  try {
    const raw = storage.getItem(AWAY_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<AwayPreferences>;
    return {
      mode: parsed.mode && VALID_MODES.has(parsed.mode) ? parsed.mode : defaults.mode,
      featureEnabled: typeof parsed.featureEnabled === "boolean" ? parsed.featureEnabled : defaults.featureEnabled,
      dontRemindOnReturn:
        typeof parsed.dontRemindOnReturn === "boolean" ? parsed.dontRemindOnReturn : defaults.dontRemindOnReturn,
    };
  } catch {
    return defaults;
  }
}

export function saveAwayPreferences(
  preferences: AwayPreferences,
  storage: StorageLike | null = safeLocalStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(AWAY_SETTINGS_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Ignore storage quota or private-browsing write failures.
  }
}

export function safeLocalStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
