import { describe, expect, it } from "vitest";

import {
  ADMIN_SESSION_STORAGE_KEY,
  buildCeilingFpsOptions,
  buildCeilingHeightOptions,
  buildInviteUrl,
  clearRememberedAdminSession,
  extractInviteCodeFromInput,
  isThisMachineOnlyUrl,
  loadRememberedAdminSession,
  loadSavedViewerIdentity,
  loadViewerIdentity,
  saveRememberedAdminSession,
  saveViewerIdentity,
  type StorageLike,
} from "~/lib/adminAuth";
import type { QualityCeilingSpec } from "~/lib/contracts";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("admin session storage & Quality Ceiling options", () => {
  it("remembers admin session token, clears expired sessions, and lets user forget saved access", () => {
    const storage = createMemoryStorage();
    const nowMs = 1_765_000_000_000;

    saveRememberedAdminSession({ token: "signed-token-abc", expiresAtMs: nowMs + 60_000 }, storage);
    expect(loadRememberedAdminSession(nowMs + 1_000, storage)).toEqual({
      token: "signed-token-abc",
      expiresAtMs: nowMs + 60_000,
    });

    // Hết hạn -> tự xoá và trả null.
    expect(loadRememberedAdminSession(nowMs + 60_000, storage)).toBeNull();
    expect(storage.getItem(ADMIN_SESSION_STORAGE_KEY)).toBeNull();

    // Lưu lại rồi xoá chủ động bằng nút quên quyền admin.
    saveRememberedAdminSession({ token: "signed-token-xyz", expiresAtMs: nowMs + 120_000 }, storage);
    clearRememberedAdminSession(storage);
    expect(loadRememberedAdminSession(nowMs, storage)).toBeNull();
  });

  it("keeps options above instance Quality Ceiling visible and locked with explicit reason", () => {
    const ceiling: QualityCeilingSpec = {
      maxHeight: 1080,
      maxFps: 60,
      maxConcurrentEncodeSlots: 4,
      totalUploadMbps: 100,
      allowPreEncode: true,
    };

    const heights = buildCeilingHeightOptions(ceiling);
    const opt1080 = heights.find((o) => o.value === 1080);
    const opt2160 = heights.find((o) => o.value === 2160);
    expect(opt1080?.enabled).toBe(true);
    expect(opt1080?.lockedReason).toBeNull();
    expect(opt2160?.enabled).toBe(false);
    expect(opt2160?.lockedReason).toContain("1080p");

    const fpsList = buildCeilingFpsOptions(ceiling);
    const opt120 = fpsList.find((o) => o.value === 120);
    expect(opt120?.enabled).toBe(false);
    expect(opt120?.lockedReason).toContain("60 fps");
  });

  it("remembers viewer name and token across visits and parses invite links", () => {
    const storage = createMemoryStorage();
    expect(loadSavedViewerIdentity(storage)).toEqual({ viewerToken: null, displayName: null });
    expect(loadViewerIdentity(storage)).toEqual({ viewerToken: null, displayName: "Host" });

    saveViewerIdentity("token-viewer-1234567890", "  Lan  ", storage);
    expect(loadSavedViewerIdentity(storage)).toEqual({
      viewerToken: "token-viewer-1234567890",
      displayName: "Lan",
    });

    expect(buildInviteUrl("abcXYZ_123", null, "http://localhost:5173/")).toBe("http://localhost:5173/rooms/abcXYZ_123");
    expect(buildInviteUrl("abcXYZ_123", "https://beko.example.org", "http://localhost:5173")).toBe(
      "https://beko.example.org/rooms/abcXYZ_123",
    );
    expect(extractInviteCodeFromInput("http://localhost:5173/rooms/abcXYZ_123")).toBe("abcXYZ_123");
    expect(extractInviteCodeFromInput("  abcXYZ_123  ")).toBe("abcXYZ_123");
  });

  it("detects invite links that only open on this machine", () => {
    for (const url of ["http://localhost:5173/rooms/a", "http://127.0.0.1:5173/rooms/a", "http://[::1]:5173/rooms/a"]) {
      expect(isThisMachineOnlyUrl(url)).toBe(true);
    }
    for (const url of ["http://192.168.1.10:5173/rooms/a", "https://beko.example.org/rooms/a", "/rooms/a"]) {
      expect(isThisMachineOnlyUrl(url)).toBe(false);
    }
  });
});
