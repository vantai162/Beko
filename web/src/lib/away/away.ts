// Logic thuần phát hiện và điều phối trạng thái Away khi tab ẩn (docs/product/sync-policy.md §11-14,
// docs/product/quality.md §23, docs/research/hidden-tab-away.md từ issue #7).

export type DeliveryMode = "clientPlayback" | "serverStream";

export type AwayModeSetting = "audioOnly" | "lowestVariant" | "keepOriginal";

export type ViewerSyncStatus = "inSync" | "correcting" | "lagging" | "joining" | "away";

export type PlaybackVariant = {
  id: string;
  label: string;
  width: number;
  height: number;
  fps: number;
  isOriginal: boolean;
};

// Lựa chọn UX (sau #7): lớn hơn hẳn độ trễ native window occlusion trên Windows (~32-38 ms) và đủ lọc
// thao tác chuyển tab lướt nhanh < 1 s mà không gây nhấp nháy hạ/nâng Variant.
export const AWAY_DEBOUNCE_MS = 1_000;

// Nguồn đo #7 + biên an toàn: max recovery Client Playback đo được là 65.0 ms (720p GOP 4 s trên Edge).
export const AWAY_RETURN_CLIENT_SETTLE_MS = 200;

// Nguồn đo #7 + biên an toàn: max recovery full-res Server Stream loopback là 424.1 ms và pause/resume
// video là 407.5 ms; nhân biên cho RTT và PLI/FIR trên mạng thực.
export const AWAY_RETURN_WEBRTC_SETTLE_MS = 800;

// Lựa chọn UX (từ #7): nhịp giữ đồng bộ chạy trong Dedicated Worker để tránh main-thread throttling
// 1 Hz / 60 s của Chromium khi audio tắt hoặc tab im lặng.
export const DRIFT_TICK_INTERVAL_MS = 250;

// Nguồn Chromium third_party/blink/renderer/platform/media/web_media_player_impl.cc L3814-3816.
export const CHROMIUM_BG_DISABLE_VIDEO_DELAY_MS = 10_000;

// Nguồn Chromium third_party/blink/renderer/platform/media/web_media_player_impl.h L384.
export const CHROMIUM_MAX_KEYFRAME_DISTANCE_MS = 5_500;

// Mặc định theo sync-policy.md §13: âm thanh giữ nguyên, hình xuống mức thấp nhất Delivery Mode hỗ trợ.
export const DEFAULT_AWAY_MODE_SETTING: AwayModeSetting = "lowestVariant";

export const CLIENT_PLAYBACK_LOCKED_LOWEST_REASON = "chỉ có bản gốc; trình duyệt sẽ tự tiết kiệm khi tab ẩn";

export const SERVER_STREAM_SINGLE_VARIANT_LOCKED_REASON = "chỉ có một Variant; không có mức thấp hơn để hạ";

export const NO_AUDIO_TRACK_LOCKED_REASON = "file này không có track âm thanh";

export const EXTERNAL_URL_LOCKED_LOWEST_REASON =
  "External URL do bên thứ ba phát; Beko không đổi được chất lượng bên thứ ba";

export const EXTERNAL_URL_LOCKED_AUDIO_ONLY_REASON =
  "External URL do bên thứ ba phát; Beko không tách riêng luồng âm thanh";

export type VisibilitySignal = {
  visibilityState: DocumentVisibilityState;
  inPictureInPicture: boolean;
  // Chỉ dùng để chứng minh logic Away KHÔNG phụ thuộc vào mất focus (hasFocus=false vẫn là Đang xem).
  hasFocus?: boolean;
};

export type AwayPreferences = {
  mode: AwayModeSetting;
  featureEnabled: boolean;
  dontRemindOnReturn: boolean;
};

export type AwayOptionAvailability = {
  mode: AwayModeSetting;
  label: string;
  enabled: boolean;
  lockedReason: string | null;
};

export type EffectiveAwayPlan = {
  effectiveMode: AwayModeSetting;
  lowerVariant: PlaybackVariant | null;
  audioPreserved: true;
  transcodeForced: false;
  pictureReducedWhileAway: boolean;
  browserNote: string | null;
};

export type AwayPhase = "watching" | "pendingAway" | "away" | "returning";

export type AwayMachineState = {
  phase: AwayPhase;
  deliveryMode: DeliveryMode;
  visibilityState: DocumentVisibilityState;
  inPictureInPicture: boolean;
  hasFocus: boolean;
  pendingSinceMs: number | null;
  awaySinceMs: number | null;
  returningSinceMs: number | null;
  activeAwayMode: AwayModeSetting | null;
  activeVariantId: string | null;
  targetVariantId: string;
  targetWidth: number;
  targetHeight: number;
  showReturnReminder: boolean;
  recoveryStageNote: string | null;
};

export type AwayStateEvent =
  | {
      type: "visibility";
      nowMs: number;
      signal: VisibilitySignal;
      preferences: AwayPreferences;
      variants: readonly PlaybackVariant[];
      selectedVariant: PlaybackVariant;
      deliveryMode: DeliveryMode;
      hasAudio?: boolean;
      lowestLockedReasonOverride?: string | null;
      audioOnlyLockedReasonOverride?: string | null;
    }
  | {
      type: "tick";
      nowMs: number;
      preferences: AwayPreferences;
      variants: readonly PlaybackVariant[];
      selectedVariant: PlaybackVariant;
      deliveryMode: DeliveryMode;
      hasAudio?: boolean;
      lowestLockedReasonOverride?: string | null;
      audioOnlyLockedReasonOverride?: string | null;
    }
  | {
      type: "frameRendered";
      nowMs: number;
      width: number;
      height: number;
    }
  | {
      type: "dismissReminder";
    }
  | {
      type: "configChanged";
      nowMs: number;
      preferences: AwayPreferences;
      variants: readonly PlaybackVariant[];
      selectedVariant: PlaybackVariant;
      deliveryMode: DeliveryMode;
      hasAudio?: boolean;
      lowestLockedReasonOverride?: string | null;
      audioOnlyLockedReasonOverride?: string | null;
    };

export type ViewerAwayCoordination = {
  syncStatus: Exclude<ViewerSyncStatus, "lagging" | "joining">;
  isAway: boolean;
  // Phòng không bao giờ chờ Viewer Away (sync-policy.md §12).
  shouldRoomWaitForViewer: boolean;
  // Khi đang Away và trong giai đoạn quay lại: không tính là Lagging Viewer (sync-policy.md §14).
  isExemptFromLagging: boolean;
  recoveryStageNote: string | null;
  showReturnBreadcrumb: boolean;
};

export function createDefaultAwayPreferences(): AwayPreferences {
  return {
    mode: DEFAULT_AWAY_MODE_SETTING,
    featureEnabled: true,
    dontRemindOnReturn: false,
  };
}

export function createInitialAwayMachineState(
  deliveryMode: DeliveryMode,
  selectedVariant: PlaybackVariant,
): AwayMachineState {
  return {
    phase: "watching",
    deliveryMode,
    visibilityState: "visible",
    inPictureInPicture: false,
    hasFocus: true,
    pendingSinceMs: null,
    awaySinceMs: null,
    returningSinceMs: null,
    activeAwayMode: null,
    activeVariantId: selectedVariant.id,
    targetVariantId: selectedVariant.id,
    targetWidth: selectedVariant.width,
    targetHeight: selectedVariant.height,
    showReturnReminder: false,
    recoveryStageNote: null,
  };
}

// Away dò bằng tab bị ẩn (kể cả thu nhỏ / native occlusion), KHÔNG bằng mất focus; PiP được miễn.
export function isTabConsideredHidden(signal: VisibilitySignal): boolean {
  return signal.visibilityState === "hidden" && !signal.inPictureInPicture;
}

export function findLowestAvailableVariant(
  variants: readonly PlaybackVariant[],
  currentVariant?: PlaybackVariant,
): PlaybackVariant | null {
  const candidates = currentVariant
    ? variants.filter(
        (v) =>
          v.id !== currentVariant.id &&
          v.width * v.height * v.fps < currentVariant.width * currentVariant.height * currentVariant.fps,
      )
    : variants.filter((v) => !v.isOriginal);

  if (candidates.length === 0) {
    return null;
  }

  return [...candidates].sort((a, b) => {
    const scoreA = a.height * a.width * a.fps;
    const scoreB = b.height * b.width * b.fps;
    return scoreA - scoreB;
  })[0];
}

export function resolveAwayOptionAvailability(params: {
  deliveryMode: DeliveryMode;
  variants: readonly PlaybackVariant[];
  currentVariant?: PlaybackVariant;
  hasAudio?: boolean;
  lowestLockedReasonOverride?: string | null;
  audioOnlyLockedReasonOverride?: string | null;
}): AwayOptionAvailability[] {
  const lowest = findLowestAvailableVariant(params.variants, params.currentVariant);
  const lowestLabel = lowest ? `Mức thấp nhất hiện có (${lowest.label})` : "Mức thấp nhất hiện có";
  const lowestLockedReason =
    params.lowestLockedReasonOverride ??
    (lowest !== null
      ? null
      : params.deliveryMode === "clientPlayback"
        ? CLIENT_PLAYBACK_LOCKED_LOWEST_REASON
        : SERVER_STREAM_SINGLE_VARIANT_LOCKED_REASON);
  const audioOnlyLockedReason =
    params.audioOnlyLockedReasonOverride ?? (params.hasAudio === false ? NO_AUDIO_TRACK_LOCKED_REASON : null);

  return [
    {
      mode: "audioOnly",
      label: "Chỉ âm thanh",
      enabled: audioOnlyLockedReason === null,
      lockedReason: audioOnlyLockedReason,
    },
    {
      mode: "lowestVariant",
      label: lowestLabel,
      enabled: lowest !== null && params.lowestLockedReasonOverride == null,
      lockedReason: lowestLockedReason,
    },
    {
      mode: "keepOriginal",
      label: "Giữ nguyên",
      enabled: true,
      lockedReason: null,
    },
  ];
}

export function resolveEffectiveAwayPlan(params: {
  deliveryMode: DeliveryMode;
  preferences: AwayPreferences;
  variants: readonly PlaybackVariant[];
  selectedVariant: PlaybackVariant;
  hasAudio?: boolean;
  lowestLockedReasonOverride?: string | null;
  audioOnlyLockedReasonOverride?: string | null;
  avgKeyframeDistanceMs?: number | null;
}): EffectiveAwayPlan {
  if (!params.preferences.featureEnabled || params.preferences.mode === "keepOriginal") {
    return {
      effectiveMode: "keepOriginal",
      lowerVariant: null,
      audioPreserved: true,
      transcodeForced: false,
      pictureReducedWhileAway: false,
      browserNote: null,
    };
  }

  if (params.preferences.mode === "audioOnly") {
    const audioLock =
      params.audioOnlyLockedReasonOverride ?? (params.hasAudio === false ? NO_AUDIO_TRACK_LOCKED_REASON : null);
    if (audioLock !== null) {
      return {
        effectiveMode: "keepOriginal",
        lowerVariant: null,
        audioPreserved: true,
        transcodeForced: false,
        pictureReducedWhileAway: false,
        browserNote: audioLock,
      };
    }
    return {
      effectiveMode: "audioOnly",
      lowerVariant: null,
      audioPreserved: true,
      transcodeForced: false,
      pictureReducedWhileAway: true,
      browserNote:
        params.deliveryMode === "clientPlayback"
          ? "Client Playback giữ âm thanh, tắt hiển thị hình và để trình duyệt tự tiết kiệm decode."
          : "Server Stream tạm dừng luồng hình video RTP và giữ nguyên âm thanh.",
    };
  }

  if (params.lowestLockedReasonOverride != null) {
    return {
      effectiveMode: "keepOriginal",
      lowerVariant: null,
      audioPreserved: true,
      transcodeForced: false,
      pictureReducedWhileAway: false,
      browserNote: params.lowestLockedReasonOverride,
    };
  }

  const lowerVariant = findLowestAvailableVariant(params.variants, params.selectedVariant);
  if (lowerVariant !== null) {
    return {
      effectiveMode: "lowestVariant",
      lowerVariant,
      audioPreserved: true,
      transcodeForced: false,
      pictureReducedWhileAway: true,
      browserNote:
        params.deliveryMode === "clientPlayback"
          ? `Chuyển sang Variant có sẵn ${lowerVariant.label}; không ép transcode.`
          : `SFU hạ xuống ${lowerVariant.label} trong lúc tab ẩn.`,
    };
  }

  const gopTooLongForChromium =
    typeof params.avgKeyframeDistanceMs === "number" &&
    params.avgKeyframeDistanceMs >= CHROMIUM_MAX_KEYFRAME_DISTANCE_MS;

  return {
    effectiveMode: "keepOriginal",
    lowerVariant: null,
    audioPreserved: true,
    transcodeForced: false,
    // Beko không hạ chất lượng hay ép transcode khi chỉ có bản gốc, nên không báo nhầm "đã giảm chất lượng" lúc quay về.
    pictureReducedWhileAway: false,
    browserNote:
      params.deliveryMode === "clientPlayback"
        ? gopTooLongForChromium
          ? "Không ép transcode; GOP > 5.5 s nên trình duyệt chỉ dừng render màn hình, vẫn giữ decode ngầm."
          : "Không ép transcode; trình duyệt dừng render ngay và tắt video track sau 10 s."
        : SERVER_STREAM_SINGLE_VARIANT_LOCKED_REASON,
  };
}

export function getAwayReturnSettleMs(deliveryMode: DeliveryMode): number {
  return deliveryMode === "serverStream" ? AWAY_RETURN_WEBRTC_SETTLE_MS : AWAY_RETURN_CLIENT_SETTLE_MS;
}

function resolveRecoveryStageNote(deliveryMode: DeliveryMode, mode: AwayModeSetting | null): string {
  if (deliveryMode === "serverStream" && mode === "audioOnly") {
    return "Đang mở lại luồng hình và chờ keyframe đồng bộ...";
  }
  if (deliveryMode === "serverStream" && mode === "lowestVariant") {
    return "Đang nâng lại Variant gốc và đồng bộ khung hình...";
  }
  return "Đang hiện lại khung hình đồng bộ...";
}

function enterAwayOrReturn(
  state: AwayMachineState,
  nowMs: number,
  hiddenNow: boolean,
  preferences: AwayPreferences,
  selectedVariant: PlaybackVariant,
  deliveryMode: DeliveryMode,
): AwayMachineState {
  // Tắt giảm hình khi Away KHÔNG tắt trạng thái Away: tab ẩn vẫn là Away để Wait for All không chờ (sync-policy.md §12).
  if (hiddenNow) {
    if (state.phase === "away") {
      return state;
    }
    if (state.phase === "watching" || state.phase === "returning") {
      return {
        ...state,
        phase: "pendingAway",
        pendingSinceMs: nowMs,
        returningSinceMs: null,
        recoveryStageNote: null,
      };
    }
    return state;
  }

  // Tab đã hiện lại hoặc vừa bật PiP.
  if (state.phase === "pendingAway") {
    return {
      ...state,
      phase: "watching",
      pendingSinceMs: null,
    };
  }

  if (state.phase === "away") {
    const hadVisualReduction = state.activeAwayMode === "audioOnly" || state.activeAwayMode === "lowestVariant";
    // Client Playback vẫn dừng render khi tab ẩn nên luôn mở cửa sổ ổn định ngắn tránh gắn nhầm Lagging Viewer.
    const needsReturnSettle = hadVisualReduction || deliveryMode === "clientPlayback";
    if (!needsReturnSettle) {
      return {
        ...state,
        phase: "watching",
        awaySinceMs: null,
        returningSinceMs: null,
        activeAwayMode: null,
        activeVariantId: selectedVariant.id,
        targetVariantId: selectedVariant.id,
        targetWidth: selectedVariant.width,
        targetHeight: selectedVariant.height,
        showReturnReminder: false,
        recoveryStageNote: null,
      };
    }
    return {
      ...state,
      phase: "returning",
      pendingSinceMs: null,
      awaySinceMs: null,
      returningSinceMs: nowMs,
      activeVariantId: selectedVariant.id,
      targetVariantId: selectedVariant.id,
      targetWidth: selectedVariant.width,
      targetHeight: selectedVariant.height,
      showReturnReminder: hadVisualReduction && !preferences.dontRemindOnReturn,
      recoveryStageNote: resolveRecoveryStageNote(deliveryMode, state.activeAwayMode),
    };
  }

  return state;
}

export function transitionAwayState(state: AwayMachineState, event: AwayStateEvent): AwayMachineState {
  if (event.type === "dismissReminder") {
    return {
      ...state,
      showReturnReminder: false,
    };
  }

  if (event.type === "frameRendered") {
    if (state.phase !== "returning") {
      return state;
    }
    const resolutionMatched =
      state.deliveryMode === "clientPlayback" ||
      (event.width >= state.targetWidth && event.height >= state.targetHeight);
    if (!resolutionMatched) {
      return state;
    }
    return {
      ...state,
      phase: "watching",
      returningSinceMs: null,
      activeAwayMode: null,
      recoveryStageNote: null,
    };
  }

  if (event.type === "visibility") {
    const hiddenNow = isTabConsideredHidden(event.signal);
    const updated: AwayMachineState = {
      ...state,
      deliveryMode: event.deliveryMode,
      visibilityState: event.signal.visibilityState,
      inPictureInPicture: event.signal.inPictureInPicture,
      hasFocus: event.signal.hasFocus ?? state.hasFocus,
      targetVariantId: event.selectedVariant.id,
      targetWidth: event.selectedVariant.width,
      targetHeight: event.selectedVariant.height,
    };
    return enterAwayOrReturn(
      updated,
      event.nowMs,
      hiddenNow,
      event.preferences,
      event.selectedVariant,
      event.deliveryMode,
    );
  }

  if (event.type === "configChanged") {
    const hiddenNow = isTabConsideredHidden({
      visibilityState: state.visibilityState,
      inPictureInPicture: state.inPictureInPicture,
      hasFocus: state.hasFocus,
    });
    const updated: AwayMachineState = {
      ...state,
      deliveryMode: event.deliveryMode,
      targetVariantId: event.selectedVariant.id,
      targetWidth: event.selectedVariant.width,
      targetHeight: event.selectedVariant.height,
      showReturnReminder: event.preferences.dontRemindOnReturn ? false : state.showReturnReminder,
    };
    if (hiddenNow && updated.phase === "away") {
      const plan = resolveEffectiveAwayPlan({
        deliveryMode: event.deliveryMode,
        preferences: event.preferences,
        variants: event.variants,
        selectedVariant: event.selectedVariant,
        hasAudio: event.hasAudio,
        lowestLockedReasonOverride: event.lowestLockedReasonOverride,
        audioOnlyLockedReasonOverride: event.audioOnlyLockedReasonOverride,
      });
      return {
        ...updated,
        activeAwayMode: plan.effectiveMode,
        activeVariantId:
          plan.effectiveMode === "lowestVariant" && plan.lowerVariant
            ? plan.lowerVariant.id
            : plan.effectiveMode === "audioOnly"
              ? null
              : event.selectedVariant.id,
      };
    }
    return enterAwayOrReturn(
      updated,
      event.nowMs,
      hiddenNow,
      event.preferences,
      event.selectedVariant,
      event.deliveryMode,
    );
  }

  // event.type === "tick"
  if (
    state.phase === "pendingAway" &&
    state.pendingSinceMs !== null &&
    event.nowMs - state.pendingSinceMs >= AWAY_DEBOUNCE_MS
  ) {
    const plan = resolveEffectiveAwayPlan({
      deliveryMode: event.deliveryMode,
      preferences: event.preferences,
      variants: event.variants,
      selectedVariant: event.selectedVariant,
      hasAudio: event.hasAudio,
      lowestLockedReasonOverride: event.lowestLockedReasonOverride,
      audioOnlyLockedReasonOverride: event.audioOnlyLockedReasonOverride,
    });
    return {
      ...state,
      phase: "away",
      pendingSinceMs: null,
      awaySinceMs: event.nowMs,
      activeAwayMode: plan.effectiveMode,
      activeVariantId:
        plan.effectiveMode === "lowestVariant" && plan.lowerVariant
          ? plan.lowerVariant.id
          : plan.effectiveMode === "audioOnly"
            ? null
            : event.selectedVariant.id,
      showReturnReminder: false,
      recoveryStageNote: null,
    };
  }

  if (
    state.phase === "returning" &&
    state.returningSinceMs !== null &&
    event.nowMs - state.returningSinceMs >= getAwayReturnSettleMs(event.deliveryMode)
  ) {
    return {
      ...state,
      phase: "watching",
      returningSinceMs: null,
      activeAwayMode: null,
      recoveryStageNote: null,
    };
  }

  return state;
}

export function deriveViewerAwayCoordination(
  state: AwayMachineState,
  preferences: AwayPreferences,
): ViewerAwayCoordination {
  const isAway = state.phase === "away";
  const isReturning = state.phase === "returning";
  return {
    syncStatus: isAway ? "away" : isReturning ? "correcting" : "inSync",
    isAway,
    shouldRoomWaitForViewer: !isAway,
    isExemptFromLagging: isAway || isReturning,
    recoveryStageNote: isReturning ? state.recoveryStageNote : null,
    showReturnBreadcrumb: state.showReturnReminder && preferences.featureEnabled && !preferences.dontRemindOnReturn,
  };
}
