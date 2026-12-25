import { describe, expect, it } from "vitest";

import {
  DEFAULT_PLAYBACK_CONTROL,
  PLAYBACK_CONTROL_LABELS,
  ROOM_SETTINGS_NON_HOST_REASON,
  WAIT_FOR_ALL_INTERACTIVE_LOCK_REASON,
  formatQualityCeilingSummary,
  isWaitForAllLocked,
  resolveSyncPolicyForSourceChange,
} from "~/lib/roomSettings";
import { isLiveSourceKind } from "~/lib/source/sourceRules";

describe("roomSettings rules", () => {
  it("keeps Playback Control default as Everyone per user-journey.md", () => {
    expect(DEFAULT_PLAYBACK_CONTROL).toBe("everyone");
    expect(PLAYBACK_CONTROL_LABELS.everyone).toContain("Everyone");
    expect(PLAYBACK_CONTROL_LABELS.hostOnly).toBe("Host Only");
  });

  it("shows Playout Priority only for live sources and locks Wait for All under Interactive", () => {
    expect(isLiveSourceKind("mediaFile")).toBe(false);
    expect(isLiveSourceKind("externalUrl")).toBe(false);
    expect(isLiveSourceKind("virtualBrowser")).toBe(true);
    expect(isLiveSourceKind("hostScreen")).toBe(true);

    expect(isWaitForAllLocked("mediaFile", null)).toBe(false);
    expect(isWaitForAllLocked("virtualBrowser", "synchronized")).toBe(false);
    expect(isWaitForAllLocked("virtualBrowser", "interactive")).toBe(true);
    expect(isWaitForAllLocked("hostScreen", "interactive")).toBe(true);

    expect(resolveSyncPolicyForSourceChange("hostScreen", "interactive", "waitForAll")).toBe("degradeThenSkip");
    expect(resolveSyncPolicyForSourceChange("hostScreen", "interactive", "free")).toBe("free");
    expect(WAIT_FOR_ALL_INTERACTIVE_LOCK_REASON).toContain("Interactive");
    expect(ROOM_SETTINGS_NON_HOST_REASON).toContain("Chỉ Host");
    expect(formatQualityCeilingSummary({ maxHeight: 720, maxFps: 30, reservedUploadMbps: 25 })).toBe(
      "720p · 30 fps · giữ chỗ 25 Mbit/s",
    );
  });
});
