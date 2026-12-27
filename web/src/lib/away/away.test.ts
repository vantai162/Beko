import { describe, expect, it } from "vitest";

import {
  AWAY_DEBOUNCE_MS,
  AWAY_RETURN_CLIENT_SETTLE_MS,
  AWAY_RETURN_WEBRTC_SETTLE_MS,
  CLIENT_PLAYBACK_LOCKED_LOWEST_REASON,
  EXTERNAL_URL_LOCKED_AUDIO_ONLY_REASON,
  EXTERNAL_URL_LOCKED_LOWEST_REASON,
  NO_AUDIO_TRACK_LOCKED_REASON,
  createDefaultAwayPreferences,
  createInitialAwayMachineState,
  deriveViewerAwayCoordination,
  isTabConsideredHidden,
  resolveAwayOptionAvailability,
  resolveEffectiveAwayPlan,
  transitionAwayState,
  type PlaybackVariant,
} from "~/lib/away/away";
import { loadAwayPreferences, saveAwayPreferences, type StorageLike } from "~/lib/away/awaySettings";

const ORIGINAL_720P: PlaybackVariant = {
  id: "v-720p",
  label: "720p · 24 fps",
  width: 1280,
  height: 720,
  fps: 24,
  isOriginal: true,
};

const LOW_360P: PlaybackVariant = {
  id: "v-360p",
  label: "360p · 24 fps",
  width: 640,
  height: 360,
  fps: 24,
  isOriginal: false,
};

describe("away detection & PiP exemption", () => {
  it("ignores focus loss and stays watching when tab is visible", () => {
    const prefs = createDefaultAwayPreferences();
    let state = createInitialAwayMachineState("serverStream", ORIGINAL_720P);

    expect(isTabConsideredHidden({ visibilityState: "visible", inPictureInPicture: false, hasFocus: false })).toBe(
      false,
    );

    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 1_000,
      signal: { visibilityState: "visible", inPictureInPicture: false, hasFocus: false },
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });

    state = transitionAwayState(state, {
      type: "tick",
      nowMs: 1_000 + AWAY_DEBOUNCE_MS * 3,
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });

    const coord = deriveViewerAwayCoordination(state, prefs);
    expect(state.phase).toBe("watching");
    expect(coord.isAway).toBe(false);
    expect(coord.shouldRoomWaitForViewer).toBe(true);
    expect(coord.isExemptFromLagging).toBe(false);
  });

  it("exempts Picture-in-Picture even when tab visibility is hidden and enters Away if PiP closes while hidden", () => {
    const prefs = createDefaultAwayPreferences();
    let state = createInitialAwayMachineState("serverStream", ORIGINAL_720P);

    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 1_000,
      signal: { visibilityState: "hidden", inPictureInPicture: true, hasFocus: false },
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });

    state = transitionAwayState(state, {
      type: "tick",
      nowMs: 1_000 + AWAY_DEBOUNCE_MS + 500,
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });

    expect(state.phase).toBe("watching");
    expect(deriveViewerAwayCoordination(state, prefs).isAway).toBe(false);

    // Thoát PiP trong lúc tab vẫn ẩn -> tính Away sau debounce.
    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 3_000,
      signal: { visibilityState: "hidden", inPictureInPicture: false, hasFocus: false },
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    expect(state.phase).toBe("pendingAway");

    state = transitionAwayState(state, {
      type: "tick",
      nowMs: 3_000 + AWAY_DEBOUNCE_MS,
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });

    const coord = deriveViewerAwayCoordination(state, prefs);
    expect(state.phase).toBe("away");
    expect(state.activeAwayMode).toBe("lowestVariant");
    expect(state.activeVariantId).toBe(LOW_360P.id);
    expect(coord.isAway).toBe(true);
    expect(coord.shouldRoomWaitForViewer).toBe(false);
    expect(coord.isExemptFromLagging).toBe(true);
  });
});

describe("Delivery Mode quality options & locked reasons", () => {
  it("locks lowestVariant with explicit reason on Client Playback when only Original exists", () => {
    const options = resolveAwayOptionAvailability({
      deliveryMode: "clientPlayback",
      variants: [ORIGINAL_720P],
      currentVariant: ORIGINAL_720P,
    });

    const lowest = options.find((o) => o.mode === "lowestVariant");
    expect(lowest?.enabled).toBe(false);
    expect(lowest?.lockedReason).toBe(CLIENT_PLAYBACK_LOCKED_LOWEST_REASON);
    expect(options.find((o) => o.mode === "audioOnly")?.enabled).toBe(true);
    expect(options.find((o) => o.mode === "keepOriginal")?.enabled).toBe(true);

    const plan = resolveEffectiveAwayPlan({
      deliveryMode: "clientPlayback",
      preferences: createDefaultAwayPreferences(),
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
    });
    expect(plan.transcodeForced).toBe(false);
    expect(plan.audioPreserved).toBe(true);
    expect(plan.lowerVariant).toBeNull();
  });

  it("picks the lowest pre-existing Variant when multiple Variants exist", () => {
    const mid480: PlaybackVariant = {
      id: "v-480p",
      label: "480p · 24 fps",
      width: 854,
      height: 480,
      fps: 24,
      isOriginal: false,
    };
    const plan = resolveEffectiveAwayPlan({
      deliveryMode: "serverStream",
      preferences: createDefaultAwayPreferences(),
      variants: [ORIGINAL_720P, mid480, LOW_360P],
      selectedVariant: ORIGINAL_720P,
    });

    expect(plan.effectiveMode).toBe("lowestVariant");
    expect(plan.lowerVariant?.id).toBe(LOW_360P.id);
    expect(plan.audioPreserved).toBe(true);
  });

  it("locks audioOnly when file has no audio track and locks both reduction modes on External URL", () => {
    const noAudioOpts = resolveAwayOptionAvailability({
      deliveryMode: "clientPlayback",
      variants: [ORIGINAL_720P],
      currentVariant: ORIGINAL_720P,
      hasAudio: false,
    });
    expect(noAudioOpts.find((o) => o.mode === "audioOnly")).toMatchObject({
      enabled: false,
      lockedReason: NO_AUDIO_TRACK_LOCKED_REASON,
    });

    const noAudioPlan = resolveEffectiveAwayPlan({
      deliveryMode: "clientPlayback",
      preferences: { ...createDefaultAwayPreferences(), mode: "audioOnly" },
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      hasAudio: false,
    });
    expect(noAudioPlan.effectiveMode).toBe("keepOriginal");
    expect(noAudioPlan.pictureReducedWhileAway).toBe(false);

    const extOpts = resolveAwayOptionAvailability({
      deliveryMode: "clientPlayback",
      variants: [ORIGINAL_720P],
      currentVariant: ORIGINAL_720P,
      hasAudio: false,
      audioOnlyLockedReasonOverride: EXTERNAL_URL_LOCKED_AUDIO_ONLY_REASON,
      lowestLockedReasonOverride: EXTERNAL_URL_LOCKED_LOWEST_REASON,
    });
    expect(extOpts.find((o) => o.mode === "audioOnly")?.lockedReason).toBe(EXTERNAL_URL_LOCKED_AUDIO_ONLY_REASON);
    expect(extOpts.find((o) => o.mode === "lowestVariant")?.lockedReason).toBe(EXTERNAL_URL_LOCKED_LOWEST_REASON);
    expect(extOpts.find((o) => o.mode === "keepOriginal")?.enabled).toBe(true);

    const extPlan = resolveEffectiveAwayPlan({
      deliveryMode: "clientPlayback",
      preferences: { ...createDefaultAwayPreferences(), mode: "audioOnly" },
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      hasAudio: false,
      audioOnlyLockedReasonOverride: EXTERNAL_URL_LOCKED_AUDIO_ONLY_REASON,
      lowestLockedReasonOverride: EXTERNAL_URL_LOCKED_LOWEST_REASON,
    });
    expect(extPlan.effectiveMode).toBe("keepOriginal");
    expect(extPlan.pictureReducedWhileAway).toBe(false);
    expect(extPlan.browserNote).toBe(EXTERNAL_URL_LOCKED_AUDIO_ONLY_REASON);
  });
});

describe("Return recovery stage, lagging exemption, and return breadcrumb", () => {
  it("keeps Viewer exempt from Lagging until target resolution frame renders or settle timeout expires", () => {
    const prefs = createDefaultAwayPreferences();
    let state = createInitialAwayMachineState("serverStream", ORIGINAL_720P);

    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 1_000,
      signal: { visibilityState: "hidden", inPictureInPicture: false },
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    state = transitionAwayState(state, {
      type: "tick",
      nowMs: 1_000 + AWAY_DEBOUNCE_MS,
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    expect(state.phase).toBe("away");

    // Quay về tab: mở cửa sổ phục hồi có ghi chú giai đoạn, miễn Lagging, hiện breadcrumb nhắc.
    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 5_000,
      signal: { visibilityState: "visible", inPictureInPicture: false, hasFocus: true },
      preferences: prefs,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });

    const returningCoord = deriveViewerAwayCoordination(state, prefs);
    expect(state.phase).toBe("returning");
    expect(returningCoord.syncStatus).toBe("correcting");
    expect(returningCoord.isExemptFromLagging).toBe(true);
    expect(returningCoord.recoveryStageNote).not.toBeNull();
    expect(returningCoord.showReturnBreadcrumb).toBe(true);

    // Frame độ phân giải thấp 360p khi vừa về vẫn chưa kết thúc phục hồi ở Server Stream.
    state = transitionAwayState(state, {
      type: "frameRendered",
      nowMs: 5_100,
      width: 640,
      height: 360,
    });
    expect(state.phase).toBe("returning");

    // Nhận được frame 720p đích -> hoàn tất phục hồi ngay trước timeout, giữ breadcrumb tới khi người dùng bấm.
    state = transitionAwayState(state, {
      type: "frameRendered",
      nowMs: 5_420,
      width: 1280,
      height: 720,
    });
    expect(state.phase).toBe("watching");
    expect(deriveViewerAwayCoordination(state, prefs).showReturnBreadcrumb).toBe(true);
    expect(deriveViewerAwayCoordination(state, prefs).isExemptFromLagging).toBe(false);

    // Người dùng bấm "Đừng nhắc lại" (tắt breadcrumb).
    state = transitionAwayState(state, { type: "dismissReminder" });
    expect(deriveViewerAwayCoordination(state, prefs).showReturnBreadcrumb).toBe(false);
  });

  it("finishes Client Playback and Server Stream return automatically after settle timeout", () => {
    const prefs = createDefaultAwayPreferences();
    let clientState = createInitialAwayMachineState("clientPlayback", ORIGINAL_720P);
    clientState = transitionAwayState(clientState, {
      type: "visibility",
      nowMs: 1_000,
      signal: { visibilityState: "hidden", inPictureInPicture: false },
      preferences: prefs,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    clientState = transitionAwayState(clientState, {
      type: "tick",
      nowMs: 1_000 + AWAY_DEBOUNCE_MS,
      preferences: prefs,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    clientState = transitionAwayState(clientState, {
      type: "visibility",
      nowMs: 4_000,
      signal: { visibilityState: "visible", inPictureInPicture: false },
      preferences: prefs,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    expect(clientState.phase).toBe("returning");

    clientState = transitionAwayState(clientState, {
      type: "tick",
      nowMs: 4_000 + AWAY_RETURN_CLIENT_SETTLE_MS,
      preferences: prefs,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    expect(clientState.phase).toBe("watching");
    expect(AWAY_RETURN_WEBRTC_SETTLE_MS).toBeGreaterThan(AWAY_RETURN_CLIENT_SETTLE_MS);
  });

  it("keeps Viewer in Away state when featureEnabled=false or mode=keepOriginal so Wait for All never waits", () => {
    const disabled = { ...createDefaultAwayPreferences(), featureEnabled: false };
    let state = createInitialAwayMachineState("serverStream", ORIGINAL_720P);
    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 1_000,
      signal: { visibilityState: "hidden", inPictureInPicture: false },
      preferences: disabled,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    expect(state.phase).toBe("pendingAway");
    state = transitionAwayState(state, {
      type: "tick",
      nowMs: 1_000 + AWAY_DEBOUNCE_MS,
      preferences: disabled,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    const awayCoord = deriveViewerAwayCoordination(state, disabled);
    expect(state.phase).toBe("away");
    expect(state.activeAwayMode).toBe("keepOriginal");
    expect(state.activeVariantId).toBe(ORIGINAL_720P.id);
    expect(awayCoord.isAway).toBe(true);
    expect(awayCoord.shouldRoomWaitForViewer).toBe(false);
    expect(awayCoord.isExemptFromLagging).toBe(true);
    expect(awayCoord.showReturnBreadcrumb).toBe(false);

    // Quay về tab khi tắt giảm hình: không báo nhầm đã giảm chất lượng.
    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 5_000,
      signal: { visibilityState: "visible", inPictureInPicture: false },
      preferences: disabled,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    expect(state.phase).toBe("watching");
    expect(deriveViewerAwayCoordination(state, disabled).showReturnBreadcrumb).toBe(false);

    // Tắt giảm hình trong lúc đang Away (đang hạ 360p): giữ nguyên trạng thái Away, khôi phục Variant gốc.
    const enabled = createDefaultAwayPreferences();
    let loweredWhileAway = createInitialAwayMachineState("serverStream", ORIGINAL_720P);
    loweredWhileAway = transitionAwayState(loweredWhileAway, {
      type: "visibility",
      nowMs: 1_000,
      signal: { visibilityState: "hidden", inPictureInPicture: false },
      preferences: enabled,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    loweredWhileAway = transitionAwayState(loweredWhileAway, {
      type: "tick",
      nowMs: 1_000 + AWAY_DEBOUNCE_MS,
      preferences: enabled,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    expect(loweredWhileAway.activeVariantId).toBe(LOW_360P.id);

    loweredWhileAway = transitionAwayState(loweredWhileAway, {
      type: "configChanged",
      nowMs: 3_000,
      preferences: disabled,
      variants: [ORIGINAL_720P, LOW_360P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "serverStream",
    });
    expect(loweredWhileAway.phase).toBe("away");
    expect(loweredWhileAway.activeAwayMode).toBe("keepOriginal");
    expect(loweredWhileAway.activeVariantId).toBe(ORIGINAL_720P.id);
    expect(deriveViewerAwayCoordination(loweredWhileAway, disabled).shouldRoomWaitForViewer).toBe(false);

    // Chọn Giữ nguyên: vẫn vào Away và không báo nhầm breadcrumb khi quay lại.
    const keepOriginal = { ...createDefaultAwayPreferences(), mode: "keepOriginal" as const };
    let keepState = createInitialAwayMachineState("clientPlayback", ORIGINAL_720P);
    keepState = transitionAwayState(keepState, {
      type: "visibility",
      nowMs: 1_000,
      signal: { visibilityState: "hidden", inPictureInPicture: false },
      preferences: keepOriginal,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    keepState = transitionAwayState(keepState, {
      type: "tick",
      nowMs: 1_000 + AWAY_DEBOUNCE_MS,
      preferences: keepOriginal,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    expect(keepState.phase).toBe("away");
    expect(keepState.activeAwayMode).toBe("keepOriginal");
    expect(deriveViewerAwayCoordination(keepState, keepOriginal).shouldRoomWaitForViewer).toBe(false);
    keepState = transitionAwayState(keepState, {
      type: "visibility",
      nowMs: 4_000,
      signal: { visibilityState: "visible", inPictureInPicture: false },
      preferences: keepOriginal,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    expect(deriveViewerAwayCoordination(keepState, keepOriginal).showReturnBreadcrumb).toBe(false);
  });

  it("does not show return breadcrumb claiming reduced quality on Client Playback with only Original", () => {
    const prefs = createDefaultAwayPreferences();
    const plan = resolveEffectiveAwayPlan({
      deliveryMode: "clientPlayback",
      preferences: prefs,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
    });
    expect(plan.effectiveMode).toBe("keepOriginal");
    expect(plan.pictureReducedWhileAway).toBe(false);
    expect(plan.transcodeForced).toBe(false);

    let state = createInitialAwayMachineState("clientPlayback", ORIGINAL_720P);
    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 1_000,
      signal: { visibilityState: "hidden", inPictureInPicture: false },
      preferences: prefs,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    state = transitionAwayState(state, {
      type: "tick",
      nowMs: 1_000 + AWAY_DEBOUNCE_MS,
      preferences: prefs,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    expect(state.phase).toBe("away");
    expect(state.activeAwayMode).toBe("keepOriginal");

    state = transitionAwayState(state, {
      type: "visibility",
      nowMs: 5_000,
      signal: { visibilityState: "visible", inPictureInPicture: false },
      preferences: prefs,
      variants: [ORIGINAL_720P],
      selectedVariant: ORIGINAL_720P,
      deliveryMode: "clientPlayback",
    });
    const backCoord = deriveViewerAwayCoordination(state, prefs);
    expect(state.phase).toBe("returning");
    expect(backCoord.isExemptFromLagging).toBe(true);
    expect(backCoord.showReturnBreadcrumb).toBe(false);
  });
});

describe("awaySettings storage", () => {
  it("persists and restores Viewer Settings safely", () => {
    const backing = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        backing.set(k, v);
      },
    };

    expect(loadAwayPreferences(storage)).toEqual(createDefaultAwayPreferences());

    const custom = { mode: "audioOnly" as const, featureEnabled: true, dontRemindOnReturn: true };
    saveAwayPreferences(custom, storage);
    expect(loadAwayPreferences(storage)).toEqual(custom);
  });
});
