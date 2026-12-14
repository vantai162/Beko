import type { AdminSessionTicket, QualityCeilingSpec } from "~/lib/contracts";

export const ADMIN_SESSION_STORAGE_KEY = "beko:admin-session:v1";
export const VIEWER_TOKEN_STORAGE_KEY = "beko:viewer-token:v1";
export const VIEWER_DISPLAY_NAME_STORAGE_KEY = "beko:viewer-display-name:v1";

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

export type LockedOption<T extends number> = {
  value: T;
  label: string;
  enabled: boolean;
  lockedReason: string | null;
};

const RESOLUTION_PRESETS = [360, 480, 720, 1080, 1440, 2160] as const;
const FPS_PRESETS = [24, 30, 60, 120] as const;

export function loadRememberedAdminSession(
  nowMs: number,
  storage: StorageLike | null = safeLocalStorage(),
): AdminSessionTicket | null {
  if (!storage) {
    return null;
  }

  try {
    const raw = storage.getItem(ADMIN_SESSION_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<AdminSessionTicket>;
    if (
      typeof parsed.token !== "string" ||
      parsed.token.length === 0 ||
      typeof parsed.expiresAtMs !== "number" ||
      parsed.expiresAtMs <= nowMs
    ) {
      storage.removeItem(ADMIN_SESSION_STORAGE_KEY);
      return null;
    }
    return { token: parsed.token, expiresAtMs: parsed.expiresAtMs };
  } catch {
    storage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    return null;
  }
}

export function saveRememberedAdminSession(
  ticket: AdminSessionTicket,
  storage: StorageLike | null = safeLocalStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(ticket));
  } catch {
    // Ignore storage quota or private-browsing failures.
  }
}

export function clearRememberedAdminSession(storage: StorageLike | null = safeLocalStorage()): void {
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(ADMIN_SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

export function loadViewerIdentity(storage: StorageLike | null = safeLocalStorage()): {
  viewerToken: string | null;
  displayName: string;
} {
  if (!storage) {
    return { viewerToken: null, displayName: "Host" };
  }
  try {
    const viewerToken = storage.getItem(VIEWER_TOKEN_STORAGE_KEY);
    const displayName = storage.getItem(VIEWER_DISPLAY_NAME_STORAGE_KEY);
    return {
      viewerToken: viewerToken && viewerToken.length > 0 ? viewerToken : null,
      displayName: displayName && displayName.trim().length > 0 ? displayName.trim() : "Host",
    };
  } catch {
    return { viewerToken: null, displayName: "Host" };
  }
}

export function saveViewerIdentity(
  viewerToken: string,
  displayName: string,
  storage: StorageLike | null = safeLocalStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(VIEWER_TOKEN_STORAGE_KEY, viewerToken);
    if (displayName.trim().length > 0) {
      storage.setItem(VIEWER_DISPLAY_NAME_STORAGE_KEY, displayName.trim());
    }
  } catch {
    // Ignore storage failures.
  }
}

export function buildCeilingHeightOptions(instanceCeiling: QualityCeilingSpec): LockedOption<number>[] {
  const values = RESOLUTION_PRESETS.includes(instanceCeiling.maxHeight as (typeof RESOLUTION_PRESETS)[number])
    ? [...RESOLUTION_PRESETS]
    : [...RESOLUTION_PRESETS, instanceCeiling.maxHeight].sort((a, b) => a - b);

  return values.map((height) => {
    const enabled = height <= instanceCeiling.maxHeight;
    return {
      value: height,
      label: `${height}p`,
      enabled,
      lockedReason: enabled ? null : `Vượt Quality Ceiling của instance (${instanceCeiling.maxHeight}p)`,
    };
  });
}

export function buildCeilingFpsOptions(instanceCeiling: QualityCeilingSpec): LockedOption<number>[] {
  const values = FPS_PRESETS.includes(instanceCeiling.maxFps as (typeof FPS_PRESETS)[number])
    ? [...FPS_PRESETS]
    : [...FPS_PRESETS, instanceCeiling.maxFps].sort((a, b) => a - b);

  return values.map((fps) => {
    const enabled = fps <= instanceCeiling.maxFps;
    return {
      value: fps,
      label: `${fps} fps`,
      enabled,
      lockedReason: enabled ? null : `Vượt Quality Ceiling của instance (${instanceCeiling.maxFps} fps)`,
    };
  });
}

function safeLocalStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
