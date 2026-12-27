import { App } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  createInitialAwayMachineState,
  deriveViewerAwayCoordination,
  resolveAwayOptionAvailability,
  resolveEffectiveAwayPlan,
  transitionAwayState,
  type AwayMachineState,
  type AwayModeSetting,
  type AwayPreferences,
  type AwayStateEvent,
  type DeliveryMode,
  type PlaybackVariant,
} from "~/lib/away/away";
import { loadAwayPreferences, saveAwayPreferences } from "~/lib/away/awaySettings";
import { startDriftTicker } from "~/lib/away/driftTicker";
import {
  decidePlaybackMethod,
  isDirectPlay,
  needsRemux,
  playbackMethodLabel,
  type FileCapability,
  type HdrDecision,
  type PlaybackMethod,
  type TrackCapability,
  type TrackProbe,
} from "~/lib/playback/capability";
import { createSessionCache, trackKey } from "~/lib/playback/capabilityCache";
import {
  browserCapabilitySource,
  detectDisplayHdr,
  probeTrack,
  trackMime,
  type CapabilitySource,
} from "~/lib/playback/probe";
import {
  clampManualOffset,
  estimatePerceivedSkewMs,
  perceivedAudioSnapshot,
  readOutputLatencyMs,
  type PerceivedAudioDevice,
} from "~/lib/skew/perceived";
import { loadPerceivedSettings, savePerceivedSettings } from "~/lib/skew/perceivedSettings";
import type { PerceivedSkewViewModel, RoomAwayController } from "~/modules/player/player.types";

const defaultPerfNow = () => performance.timeOrigin + performance.now();

type RoomAwayControllerParams = {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  settingsSectionRef: React.RefObject<HTMLDivElement | null>;
  deliveryMode: DeliveryMode;
  variants: readonly PlaybackVariant[];
  selectedVariant: PlaybackVariant;
  hasAudio: boolean;
  audioOnlyLockedReasonOverride?: string | null;
  lowestLockedReasonOverride?: string | null;
  now?: () => number;
};

// Nối logic Away thuần (away.ts) + Worker ticker + visibilitychange + PiP vào Room thật (/rooms/:inviteCode).
export function useRoomAwayController({
  videoRef,
  settingsSectionRef,
  deliveryMode,
  variants,
  selectedVariant,
  hasAudio,
  audioOnlyLockedReasonOverride = null,
  lowestLockedReasonOverride = null,
  now = defaultPerfNow,
}: RoomAwayControllerParams): RoomAwayController {
  const { message } = App.useApp();
  const [preferences, setPreferences] = useState<AwayPreferences>(() => loadAwayPreferences());
  const [machine, setMachine] = useState<AwayMachineState>(() =>
    createInitialAwayMachineState(deliveryMode, selectedVariant),
  );

  const preferencesRef = useRef(preferences);
  const nowRef = useRef(now);
  const machineRef = useRef(machine);
  const configRef = useRef({
    deliveryMode,
    variants,
    selectedVariant,
    hasAudio,
    audioOnlyLockedReasonOverride,
    lowestLockedReasonOverride,
  });

  useEffect(() => {
    nowRef.current = now;
    preferencesRef.current = preferences;
    machineRef.current = machine;
    configRef.current = {
      deliveryMode,
      variants,
      selectedVariant,
      hasAudio,
      audioOnlyLockedReasonOverride,
      lowestLockedReasonOverride,
    };
  }, [
    audioOnlyLockedReasonOverride,
    deliveryMode,
    hasAudio,
    lowestLockedReasonOverride,
    machine,
    now,
    preferences,
    selectedVariant,
    variants,
  ]);

  const dispatchMachine = useCallback((event: AwayStateEvent) => {
    setMachine((prev) => {
      const next = transitionAwayState(prev, event);
      machineRef.current = next;
      return next;
    });
  }, []);

  const updatePreferences = useCallback((updater: (prev: AwayPreferences) => AwayPreferences) => {
    setPreferences((prev) => {
      const next = updater(prev);
      preferencesRef.current = next;
      saveAwayPreferences(next);
      return next;
    });
  }, []);

  const emitVisibilityEvent = useCallback(() => {
    const cfg = configRef.current;
    const pipActive =
      typeof document !== "undefined" &&
      document.pictureInPictureElement !== null &&
      document.pictureInPictureElement === videoRef.current;
    dispatchMachine({
      type: "visibility",
      nowMs: nowRef.current(),
      signal: {
        visibilityState: typeof document !== "undefined" ? document.visibilityState : "visible",
        inPictureInPicture: pipActive,
        hasFocus: typeof document !== "undefined" ? document.hasFocus() : true,
      },
      preferences: preferencesRef.current,
      variants: cfg.variants,
      selectedVariant: cfg.selectedVariant,
      deliveryMode: cfg.deliveryMode,
      hasAudio: cfg.hasAudio,
      audioOnlyLockedReasonOverride: cfg.audioOnlyLockedReasonOverride,
      lowestLockedReasonOverride: cfg.lowestLockedReasonOverride,
    });
  }, [dispatchMachine, videoRef]);

  const emitConfigEvent = useCallback(
    (nextPrefs: AwayPreferences) => {
      const cfg = configRef.current;
      dispatchMachine({
        type: "configChanged",
        nowMs: nowRef.current(),
        preferences: nextPrefs,
        variants: cfg.variants,
        selectedVariant: cfg.selectedVariant,
        deliveryMode: cfg.deliveryMode,
        hasAudio: cfg.hasAudio,
        audioOnlyLockedReasonOverride: cfg.audioOnlyLockedReasonOverride,
        lowestLockedReasonOverride: cfg.lowestLockedReasonOverride,
      });
    },
    [dispatchMachine],
  );

  // Worker ticker giữ nhịp ổn định kể cả khi tab ẩn không audio (> 60 s không rơi về 1/phút).
  useEffect(() => {
    const handle = startDriftTicker(
      (tickNowMs) => {
        const cfg = configRef.current;
        dispatchMachine({
          type: "tick",
          nowMs: tickNowMs,
          preferences: preferencesRef.current,
          variants: cfg.variants,
          selectedVariant: cfg.selectedVariant,
          deliveryMode: cfg.deliveryMode,
          hasAudio: cfg.hasAudio,
          audioOnlyLockedReasonOverride: cfg.audioOnlyLockedReasonOverride,
          lowestLockedReasonOverride: cfg.lowestLockedReasonOverride,
        });
      },
      { now: () => nowRef.current() },
    );
    return () => {
      handle.stop();
    };
  }, [dispatchMachine]);

  // Capture-phase trên document bắt enter/leave PiP ngay cả khi <video> đổi key khi đổi Variant.
  useEffect(() => {
    document.addEventListener("visibilitychange", emitVisibilityEvent);
    window.addEventListener("focus", emitVisibilityEvent);
    window.addEventListener("blur", emitVisibilityEvent);
    document.addEventListener("enterpictureinpicture", emitVisibilityEvent, true);
    document.addEventListener("leavepictureinpicture", emitVisibilityEvent, true);
    return () => {
      document.removeEventListener("visibilitychange", emitVisibilityEvent);
      window.removeEventListener("focus", emitVisibilityEvent);
      window.removeEventListener("blur", emitVisibilityEvent);
      document.removeEventListener("enterpictureinpicture", emitVisibilityEvent, true);
      document.removeEventListener("leavepictureinpicture", emitVisibilityEvent, true);
    };
  }, [emitVisibilityEvent]);

  const variantKey = useMemo(
    () => variants.map((v) => `${v.id}:${v.width}x${v.height}@${v.fps}`).join("|"),
    [variants],
  );
  const configKey = `${deliveryMode}|${variantKey}|${selectedVariant.id}|${hasAudio}|${audioOnlyLockedReasonOverride ?? ""}|${lowestLockedReasonOverride ?? ""}`;
  const lastConfigKeyRef = useRef(configKey);
  useEffect(() => {
    if (lastConfigKeyRef.current === configKey) {
      return;
    }
    lastConfigKeyRef.current = configKey;
    emitConfigEvent(preferencesRef.current);
  }, [configKey, emitConfigEvent]);

  // Kết thúc giai đoạn quay lại sớm ngay khi rVFC vẽ xong frame đạt độ phân giải đích.
  useEffect(() => {
    if (machine.phase !== "returning") {
      return;
    }
    const videoEl = videoRef.current;
    if (!videoEl || typeof videoEl.requestVideoFrameCallback !== "function") {
      return;
    }
    let cancelled = false;
    let rvfcId = 0;
    const onFrame: VideoFrameRequestCallback = () => {
      if (cancelled) {
        return;
      }
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        dispatchMachine({
          type: "frameRendered",
          nowMs: nowRef.current(),
          width: videoEl.videoWidth,
          height: videoEl.videoHeight,
        });
      }
      if (machineRef.current.phase === "returning") {
        rvfcId = videoEl.requestVideoFrameCallback(onFrame);
      }
    };
    rvfcId = videoEl.requestVideoFrameCallback(onFrame);
    return () => {
      cancelled = true;
      if (rvfcId) {
        videoEl.cancelVideoFrameCallback(rvfcId);
      }
    };
  }, [dispatchMachine, machine.phase, videoRef]);

  const selectAwayMode = useCallback(
    (mode: AwayModeSetting) => {
      const nextPrefs = { ...preferencesRef.current, mode };
      updatePreferences(() => nextPrefs);
      emitConfigEvent(nextPrefs);
    },
    [emitConfigEvent, updatePreferences],
  );

  const setFeatureEnabled = useCallback(
    (enabled: boolean) => {
      const nextPrefs = { ...preferencesRef.current, featureEnabled: enabled };
      updatePreferences(() => nextPrefs);
      emitConfigEvent(nextPrefs);
      if (!enabled) {
        dispatchMachine({ type: "dismissReminder" });
        message.info("Đã tắt tự động giảm chất lượng hình khi ẩn tab (trạng thái Away vẫn giữ để phòng không chờ).");
      }
    },
    [dispatchMachine, emitConfigEvent, message, updatePreferences],
  );

  const setDontRemindOnReturn = useCallback(
    (dontRemind: boolean) => {
      const nextPrefs = { ...preferencesRef.current, dontRemindOnReturn: dontRemind };
      updatePreferences(() => nextPrefs);
      emitConfigEvent(nextPrefs);
      if (dontRemind) {
        dispatchMachine({ type: "dismissReminder" });
      }
    },
    [dispatchMachine, emitConfigEvent, updatePreferences],
  );

  const openSettingsFromBreadcrumb = useCallback(() => {
    settingsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [settingsSectionRef]);

  const options = useMemo(
    () =>
      resolveAwayOptionAvailability({
        deliveryMode,
        variants,
        currentVariant: selectedVariant,
        hasAudio,
        audioOnlyLockedReasonOverride,
        lowestLockedReasonOverride,
      }),
    [audioOnlyLockedReasonOverride, deliveryMode, hasAudio, lowestLockedReasonOverride, selectedVariant, variants],
  );

  const plan = useMemo(
    () =>
      resolveEffectiveAwayPlan({
        deliveryMode,
        preferences,
        variants,
        selectedVariant,
        hasAudio,
        audioOnlyLockedReasonOverride,
        lowestLockedReasonOverride,
      }),
    [
      audioOnlyLockedReasonOverride,
      deliveryMode,
      hasAudio,
      lowestLockedReasonOverride,
      preferences,
      selectedVariant,
      variants,
    ],
  );

  const coordination = useMemo(() => deriveViewerAwayCoordination(machine, preferences), [machine, preferences]);

  return {
    preferences,
    machine,
    coordination,
    options,
    plan,
    selectAwayMode,
    setFeatureEnabled,
    setDontRemindOnReturn,
    openSettingsFromBreadcrumb,
  };
}

// Một track của Source đang mở, đủ dữ liệu để dò (Media Analysis lấy từ file, xem #55).
export type ViewerTrack = {
  id: string;
  label: string;
  probe: TrackProbe;
};

export type ViewerTrackDecision = {
  id: string;
  label: string;
  mime: string;
  method: PlaybackMethod;
  methodLabel: string;
  reason: string;
  hdr: HdrDecision;
  // true khi không Direct Play: UI phải hiện lý do (khoá kèm lý do, không ẩn).
  degraded: boolean;
};

export type ViewerCapabilitiesViewModel = {
  tracks: readonly ViewerTrackDecision[];
  // Track đang bị khoá kèm lý do, để UI hiện chứ không ẩn.
  pending: boolean;
  error: string | null;
};

// Dò khả năng phát cho các track của Source đang mở, cache theo phiên (#105, #128, quality.md mục 10: từng Viewer,
// từng track, không theo tên trình duyệt). Mọi track được dò song song; kết quả đã dò trong phiên không dò lại.
export function useViewerCapabilities(
  tracks: readonly ViewerTrack[],
  options: {
    needsMse?: boolean;
    allowLosslessAudio?: boolean;
    lowBandwidth?: boolean;
    preferServerToneMap?: boolean;
    serverHasGpu?: boolean;
    hasPreEncodedSdr?: boolean;
    source?: CapabilitySource;
  } = {},
): ViewerCapabilitiesViewModel {
  const source = useMemo(() => options.source ?? browserCapabilitySource(), [options.source]);
  const cacheRef = useRef(createSessionCache<TrackDecisionCacheValue>());
  const [decisions, setDecisions] = useState<ViewerTrackDecision[]>([]);
  const [pending, setPending] = useState(tracks.length > 0);
  const [error, setError] = useState<string | null>(null);
  const needsMse = options.needsMse ?? false;
  const allowLosslessAudio = options.allowLosslessAudio ?? true;
  const lowBandwidth = options.lowBandwidth ?? false;
  const preferServerToneMap = options.preferServerToneMap ?? false;
  const serverHasGpu = options.serverHasGpu ?? false;
  const hasPreEncodedSdr = options.hasPreEncodedSdr ?? false;

  // Khoá theo nội dung chứ không theo mảng: mảng track dựng lại mỗi render vẫn không dò lại.
  const tracksKey = tracks.map((t) => `${t.id}:${trackKey(t.probe)}`).join(",");
  const tracksRef = useRef(tracks);
  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    let cancelled = false;
    const current = tracksRef.current;
    if (current.length === 0) {
      setDecisions([]);
      setPending(false);
      return;
    }
    setPending(true);
    setError(null);
    const displayHdr = detectDisplayHdr(source);
    void Promise.all(
      current.map(async (track) => {
        const decodingType = needsRemux(track.probe.container) || needsMse ? "media-source" : "file";
        const key = `${decodingType}:${trackKey(track.probe)}`;
        const cached = cacheRef.current.get(key);
        const capability = cached ?? (await probeTrack(track.probe, source, { decodingType }));
        if (!cached) {
          cacheRef.current.put(key, capability);
        }
        const file: FileCapability = {
          container: track.probe.container,
          video: track.probe.kind === "video" ? capability : { probe: track.probe, verdict: { kind: "unavailable" } },
          audio: track.probe.kind === "audio" ? capability : null,
          mseSupported: source.isTypeSupported
            ? source.isTypeSupported(trackMime({ ...track.probe, container: "mp4" }))
            : null,
          needsMse,
          displayHdr,
        };
        const decision = decidePlaybackMethod(file, {
          allowLosslessAudio,
          lowBandwidth,
          preferServerToneMap,
          serverHasGpu,
          hasPreEncodedSdr,
        });
        return {
          id: track.id,
          label: track.label,
          mime: trackMime(track.probe),
          method: decision.method,
          methodLabel: playbackMethodLabel(decision.method),
          reason: decision.reason,
          hdr: decision.hdr,
          degraded: !isDirectPlay(decision.method),
        };
      }),
    )
      .then((result) => {
        if (!cancelled) {
          setDecisions(result);
          setPending(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setPending(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    tracksKey,
    source,
    needsMse,
    allowLosslessAudio,
    lowBandwidth,
    preferServerToneMap,
    serverHasGpu,
    hasPreEncodedSdr,
  ]);

  return { tracks: decisions, pending, error };
}

type TrackDecisionCacheValue = TrackCapability;

// Đọc outputLatency thường xuyên vì trình duyệt có thể đổi thiết bị âm thanh khi đang phát (skew-budget.md mục 4.2).
export function usePerceivedSkew(
  audioContext: { outputLatency?: number } | null,
  device: PerceivedAudioDevice | null,
  renderSkewMs: number | null,
  onSampleProp: (sample: { atMs: number; renderSkewMs: number; perceivedSkewMs: number }) => void = () => {},
  nowProp: () => number = () => Date.now(),
): {
  model: PerceivedSkewViewModel;
  setManualOffsetMs: (ms: number) => void;
} {
  const [manualOffsetMs, setManualOffset] = useState(() => loadPerceivedSettings().manualOffsetMs);
  const [outputLatencyMs, setOutputLatencyMs] = useState<number | null>(() => readOutputLatencyMs(audioContext));
  useEffect(() => {
    if (!audioContext) {
      return;
    }
    const handle = window.setInterval(() => {
      setOutputLatencyMs(readOutputLatencyMs(audioContext));
    }, 1000);
    return () => window.clearInterval(handle);
  }, [audioContext]);

  const setManualOffsetMs = useCallback((ms: number) => {
    const clamped = clampManualOffset(ms);
    setManualOffset(clamped);
    savePerceivedSettings({ manualOffsetMs: clamped });
  }, []);

  const snapshot = perceivedAudioSnapshot({
    outputLatencyMs,
    manualOffsetMs,
    device,
    outputLatencyAvailable: audioContext !== null,
  });

  const lastSample =
    renderSkewMs === null
      ? null
      : {
          renderSkewMs,
          perceivedSkewMs: estimatePerceivedSkewMs({ renderSkewMs, snapshot }),
        };

  useEffect(() => {
    if (renderSkewMs === null) {
      return;
    }
    const handle = window.setInterval(() => {
      onSampleProp({
        atMs: nowProp(),
        renderSkewMs,
        perceivedSkewMs: estimatePerceivedSkewMs({
          renderSkewMs,
          snapshot: perceivedAudioSnapshot({
            outputLatencyMs: readOutputLatencyMs(audioContext),
            manualOffsetMs,
            device,
            outputLatencyAvailable: audioContext !== null,
          }),
        }),
      });
    }, 1000);
    return () => window.clearInterval(handle);
  }, [audioContext, device, manualOffsetMs, nowProp, onSampleProp, renderSkewMs]);

  return { model: { snapshot, lastSample }, setManualOffsetMs };
}
