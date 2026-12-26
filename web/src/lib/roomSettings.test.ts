import { describe, expect, it } from "vitest";

import {
  DEFAULT_PLAYBACK_CONTROL,
  JUMP_TO_LIVE_INTERACTIVE_REASON,
  JUMP_TO_LIVE_NON_HOST_REASON,
  JUMP_TO_LIVE_REQUIRES_WAIT_FOR_ALL_REASON,
  PLAYBACK_CONTROL_LABELS,
  ROOM_SETTINGS_NON_HOST_REASON,
  WAIT_FOR_ALL_INTERACTIVE_LOCK_REASON,
  formatQualityCeilingSummary,
  isWaitForAllLocked,
  jumpToLiveAccess,
  resolveSyncPolicyForSourceChange,
} from "~/lib/roomSettings";
import { defaultSyncPolicyForSource, isLiveSourceKind } from "~/lib/source/sourceRules";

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

    expect(defaultSyncPolicyForSource("mediaFile")).toBe("waitForAll");
    expect(defaultSyncPolicyForSource("externalUrl")).toBe("waitForAll");
    expect(defaultSyncPolicyForSource("virtualBrowser")).toBe("degradeThenSkip");
    expect(defaultSyncPolicyForSource("hostScreen")).toBe("degradeThenSkip");
  });

  it("exposes JumpToLive only on live Wait for All rooms for the Host and locks with explicit reasons", () => {
    expect(
      jumpToLiveAccess({
        source: "mediaFile",
        syncPolicy: "waitForAll",
        playoutPriority: null,
        isHost: true,
        joined: true,
      }).visible,
    ).toBe(false);

    expect(
      jumpToLiveAccess({
        source: "virtualBrowser",
        syncPolicy: "waitForAll",
        playoutPriority: "synchronized",
        isHost: false,
        joined: true,
      }),
    ).toEqual({ visible: true, enabled: false, disabledReason: JUMP_TO_LIVE_NON_HOST_REASON });

    expect(
      jumpToLiveAccess({
        source: "virtualBrowser",
        syncPolicy: "degradeThenSkip",
        playoutPriority: "interactive",
        isHost: true,
        joined: true,
      }),
    ).toEqual({ visible: true, enabled: false, disabledReason: JUMP_TO_LIVE_INTERACTIVE_REASON });

    expect(
      jumpToLiveAccess({
        source: "hostScreen",
        syncPolicy: "degradeThenSkip",
        playoutPriority: "synchronized",
        isHost: true,
        joined: true,
      }),
    ).toEqual({ visible: true, enabled: false, disabledReason: JUMP_TO_LIVE_REQUIRES_WAIT_FOR_ALL_REASON });

    expect(
      jumpToLiveAccess({
        source: "hostScreen",
        syncPolicy: "waitForAll",
        playoutPriority: "synchronized",
        isHost: true,
        joined: true,
      }),
    ).toEqual({ visible: true, enabled: true, disabledReason: null });
  });
});
