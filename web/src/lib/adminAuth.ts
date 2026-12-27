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

export function loadSavedViewerIdentity(storage: StorageLike | null = safeLocalStorage()): {
  viewerToken: string | null;
  displayName: string | null;
} {
  if (!storage) {
    return { viewerToken: null, displayName: null };
  }
  try {
    const viewerToken = storage.getItem(VIEWER_TOKEN_STORAGE_KEY);
    const displayName = storage.getItem(VIEWER_DISPLAY_NAME_STORAGE_KEY);
    return {
      viewerToken: viewerToken && viewerToken.length > 0 ? viewerToken : null,
      displayName: displayName && displayName.trim().length > 0 ? displayName.trim() : null,
    };
  } catch {
    return { viewerToken: null, displayName: null };
  }
}

export function loadViewerIdentity(storage: StorageLike | null = safeLocalStorage()): {
  viewerToken: string | null;
  displayName: string;
} {
  const saved = loadSavedViewerIdentity(storage);
  return {
    viewerToken: saved.viewerToken,
    displayName: saved.displayName ?? "Host",
  };
}

export function saveViewerIdentity(
  viewerToken: string | null,
  displayName: string,
  storage: StorageLike | null = safeLocalStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    if (viewerToken && viewerToken.length > 0) {
      storage.setItem(VIEWER_TOKEN_STORAGE_KEY, viewerToken);
    }
    if (displayName.trim().length > 0) {
      storage.setItem(VIEWER_DISPLAY_NAME_STORAGE_KEY, displayName.trim());
    }
  } catch {
    // Ignore storage failures.
  }
}

export function buildInviteUrl(
  inviteCode: string,
  publicUrl: string | null = null,
  origin: string = typeof window !== "undefined" ? window.location.origin : "",
): string {
  const path = `/rooms/${encodeURIComponent(inviteCode)}`;
  return `${(publicUrl ?? origin).replace(/\/$/, "")}${path}`;
}

// Link trỏ về chính máy đang mở: gửi cho bạn bè thì họ không vào được.
export function isThisMachineOnlyUrl(url: string): boolean {
  if (!URL.canParse(url)) {
    return false;
  }
  const host = new URL(url).hostname;
  return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || host.startsWith("127.");
}

export function extractInviteCodeFromInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return "";
  }
  const match = trimmed.match(/\/rooms\/([^/?#]+)/);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  return trimmed.split(/[/?#]/)[0] ?? "";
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
