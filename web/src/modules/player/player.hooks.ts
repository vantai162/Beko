import { App } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  CHROMIUM_MAX_KEYFRAME_DISTANCE_MS,
  createInitialAwayMachineState,
  deriveViewerAwayCoordination,
  resolveAwayOptionAvailability,
  resolveEffectiveAwayPlan,
  transitionAwayState,
  type AwayMachineState,
  type AwayModeSetting,
  type AwayPreferences,
  type AwayStateEvent,
  type PlaybackVariant,
} from "~/lib/away/away";
import { loadAwayPreferences, saveAwayPreferences } from "~/lib/away/awaySettings";
import { startDriftTicker, type DriftTickerMode } from "~/lib/away/driftTicker";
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
import type {
  AwaySessionViewModel,
  AwayTelemetrySnapshot,
  DeliveryScenarioPreset,
  DeliveryScenarioPresetId,
  PerceivedSkewViewModel,
} from "~/modules/player/player.types";
import { fonts, palette } from "~/shared/theme/tokens";

const VARIANT_720P_24: PlaybackVariant = {
  id: "v-720p-24",
  label: "720p · 24 fps · Original",
  width: 1280,
  height: 720,
  fps: 24,
  isOriginal: true,
};

const VARIANT_360P_24: PlaybackVariant = {
  id: "v-360p-24",
  label: "360p · 24 fps",
  width: 640,
  height: 360,
  fps: 24,
  isOriginal: false,
};

const VARIANT_180P_10: PlaybackVariant = {
  id: "v-180p-10",
  label: "180p · 10 fps",
  width: 320,
  height: 180,
  fps: 10,
  isOriginal: false,
};

const DELIVERY_PRESETS: readonly DeliveryScenarioPreset[] = [
  {
    id: "serverStreamWithLow",
    label: "Server Stream (có Variant thấp)",
    description: "SFU hỗ trợ chuyển xuống 180p · 10 fps hoặc tạm dừng video RTP khi Viewer Away.",
    deliveryMode: "serverStream",
    variants: [VARIANT_720P_24, VARIANT_360P_24, VARIANT_180P_10],
    selectedVariant: VARIANT_720P_24,
  },
  {
    id: "clientPlaybackOriginalOnly",
    label: "Client Playback (chỉ có bản gốc)",
    description: "Không ép transcode khi Away; Mức thấp nhất hiện có bị khoá kèm lý do.",
    deliveryMode: "clientPlayback",
    variants: [VARIANT_720P_24],
    selectedVariant: VARIANT_720P_24,
  },
  {
    id: "clientPlaybackWithLow",
    label: "Client Playback (đã có Variant thấp)",
    description: "Đã có sẵn bản 360p nên có thể chọn Mức thấp nhất hiện có mà không ép transcode.",
    deliveryMode: "clientPlayback",
    variants: [VARIANT_720P_24, VARIANT_360P_24],
    selectedVariant: VARIANT_720P_24,
  },
];

const TELEMETRY_PUSH_INTERVAL_MS = 250;

const defaultPerfNow = () => performance.timeOrigin + performance.now();

export function useAwayViewerSession(now: () => number = defaultPerfNow): {
  model: AwaySessionViewModel;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  settingsSectionRef: React.RefObject<HTMLDivElement | null>;
  selectPreset: (id: DeliveryScenarioPresetId) => void;
  selectAwayMode: (mode: AwayModeSetting) => void;
  setFeatureEnabled: (enabled: boolean) => void;
  setDontRemindOnReturn: (dontRemind: boolean) => void;
  openSettingsFromBreadcrumb: () => void;
  startPlayback: () => Promise<void>;
  toggleLocalMute: () => void;
  togglePictureInPicture: () => Promise<void>;
} {
  const { message } = App.useApp();
  const [presetId, setPresetId] = useState<DeliveryScenarioPresetId>("serverStreamWithLow");
  const [preferences, setPreferences] = useState<AwayPreferences>(() => loadAwayPreferences());
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLocallyMuted, setIsLocallyMuted] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  const activePreset = useMemo(
    () => DELIVERY_PRESETS.find((p) => p.id === presetId) ?? DELIVERY_PRESETS[0],
    [presetId],
  );

  const [machine, setMachine] = useState<AwayMachineState>(() =>
    createInitialAwayMachineState(activePreset.deliveryMode, activePreset.selectedVariant),
  );

  const [telemetry, setTelemetry] = useState<AwayTelemetrySnapshot>({
    workerMode: "worker",
    workerTickCount: 0,
    lastWorkerTickAtMs: null,
    lastRecoveryMs: null,
    activeWidth: activePreset.selectedVariant.width,
    activeHeight: activePreset.selectedVariant.height,
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const settingsSectionRef = useRef<HTMLDivElement | null>(null);
  const preferencesRef = useRef(preferences);
  const presetRef = useRef(activePreset);
  const machineRef = useRef(machine);
  const nowRef = useRef(now);

  const telemetryRef = useRef<AwayTelemetrySnapshot>(telemetry);
  const lastTelemetryUiPushRef = useRef<number>(0);

  // Tài nguyên media tổng hợp phục vụ test trực quan và PiP thật trong trình duyệt không cần server ngoài.
  const mediaResourcesRef = useRef<{
    canvas: HTMLCanvasElement;
    audioCtx: AudioContext;
    gainNode: GainNode;
    stream: MediaStream;
    drawTimer: number | null;
    frameSeq: number;
  } | null>(null);

  useEffect(() => {
    nowRef.current = now;
    preferencesRef.current = preferences;
    presetRef.current = activePreset;
    machineRef.current = machine;
  }, [activePreset, machine, now, preferences]);

  const dispatchMachine = useCallback((event: AwayStateEvent) => {
    setMachine((prev) => {
      const next = transitionAwayState(prev, event);
      machineRef.current = next;
      if (prev.phase === "returning" && next.phase === "watching" && prev.returningSinceMs !== null) {
        const elapsedMs = Math.max(0, Number((nowRef.current() - prev.returningSinceMs).toFixed(1)));
        telemetryRef.current = { ...telemetryRef.current, lastRecoveryMs: elapsedMs };
        setTelemetry((t) => ({ ...t, lastRecoveryMs: elapsedMs }));
      }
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

  const currentSignal = useCallback(() => {
    const pipActive =
      typeof document !== "undefined" &&
      document.pictureInPictureElement !== null &&
      document.pictureInPictureElement === videoRef.current;
    return {
      visibilityState: typeof document !== "undefined" ? document.visibilityState : ("visible" as const),
      inPictureInPicture: pipActive,
      hasFocus: typeof document !== "undefined" ? document.hasFocus() : true,
    };
  }, []);

  const emitVisibilityEvent = useCallback(() => {
    const p = presetRef.current;
    dispatchMachine({
      type: "visibility",
      nowMs: nowRef.current(),
      signal: currentSignal(),
      preferences: preferencesRef.current,
      variants: p.variants,
      selectedVariant: p.selectedVariant,
      deliveryMode: p.deliveryMode,
    });
  }, [currentSignal, dispatchMachine]);

  const emitConfigEvent = useCallback(
    (nextPrefs: AwayPreferences, nextPreset: DeliveryScenarioPreset) => {
      dispatchMachine({
        type: "configChanged",
        nowMs: nowRef.current(),
        preferences: nextPrefs,
        variants: nextPreset.variants,
        selectedVariant: nextPreset.selectedVariant,
        deliveryMode: nextPreset.deliveryMode,
      });
    },
    [dispatchMachine],
  );

  // Worker ticker giữ nhịp ổn định kể cả khi tab bị ẩn không có audio (>60 s không bị Chrome/Edge 1/phút).
  useEffect(() => {
    let workerMode: DriftTickerMode = "worker";
    const handle = startDriftTicker(
      (tickNowMs) => {
        const nextCount = telemetryRef.current.workerTickCount + 1;
        telemetryRef.current = {
          ...telemetryRef.current,
          workerMode,
          workerTickCount: nextCount,
          lastWorkerTickAtMs: tickNowMs,
        };

        const p = presetRef.current;
        dispatchMachine({
          type: "tick",
          nowMs: tickNowMs,
          preferences: preferencesRef.current,
          variants: p.variants,
          selectedVariant: p.selectedVariant,
          deliveryMode: p.deliveryMode,
        });

        if (tickNowMs - lastTelemetryUiPushRef.current >= TELEMETRY_PUSH_INTERVAL_MS) {
          lastTelemetryUiPushRef.current = tickNowMs;
          setTelemetry({ ...telemetryRef.current });
        }
      },
      { now: () => nowRef.current() },
    );
    workerMode = handle.mode;
    telemetryRef.current = { ...telemetryRef.current, workerMode: handle.mode };
    setTelemetry((t) => ({ ...t, workerMode: handle.mode }));

    return () => {
      handle.stop();
    };
  }, [dispatchMachine]);

  // Theo dõi visibilitychange, focus/blur (để hiển thị đối chứng) và Picture-in-Picture trên <video>.
  useEffect(() => {
    const onVisibilityOrFocus = () => {
      emitVisibilityEvent();
    };
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);
    window.addEventListener("blur", onVisibilityOrFocus);

    const videoEl = videoRef.current;
    const onPipChange = () => {
      emitVisibilityEvent();
    };
    videoEl?.addEventListener("enterpictureinpicture", onPipChange);
    videoEl?.addEventListener("leavepictureinpicture", onPipChange);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
      window.removeEventListener("blur", onVisibilityOrFocus);
      videoEl?.removeEventListener("enterpictureinpicture", onPipChange);
      videoEl?.removeEventListener("leavepictureinpicture", onPipChange);
    };
  }, [emitVisibilityEvent]);

  // Lắng nghe rVFC để đo thời điểm frame đích hiện lại khi quay về tab.
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !isPlaying || typeof videoEl.requestVideoFrameCallback !== "function") {
      return;
    }

    let cancelled = false;
    let rvfcId = 0;

    const onFrame: VideoFrameRequestCallback = () => {
      if (cancelled) {
        return;
      }
      const w = videoEl.videoWidth;
      const h = videoEl.videoHeight;
      if (w !== telemetryRef.current.activeWidth || h !== telemetryRef.current.activeHeight) {
        telemetryRef.current = { ...telemetryRef.current, activeWidth: w, activeHeight: h };
      }
      if (machineRef.current.phase === "returning" && w > 0 && h > 0) {
        dispatchMachine({
          type: "frameRendered",
          nowMs: nowRef.current(),
          width: w,
          height: h,
        });
      }
      rvfcId = videoEl.requestVideoFrameCallback(onFrame);
    };

    rvfcId = videoEl.requestVideoFrameCallback(onFrame);
    return () => {
      cancelled = true;
      if (rvfcId) {
        videoEl.cancelVideoFrameCallback(rvfcId);
      }
    };
  }, [dispatchMachine, isPlaying]);

  // Áp dụng độ phân giải Variant hoặc chế độ Chỉ âm thanh lên luồng video xem thử.
  useEffect(() => {
    const res = mediaResourcesRef.current;
    if (!res) {
      return;
    }
    const videoTrack = res.stream.getVideoTracks()[0];
    if (!videoTrack) {
      return;
    }

    const isAwayAudioOnly = machine.phase === "away" && machine.activeAwayMode === "audioOnly";
    videoTrack.enabled = !isAwayAudioOnly;

    const activeVariant =
      activePreset.variants.find((v) => v.id === machine.activeVariantId) ?? activePreset.selectedVariant;
    if (res.canvas.width !== activeVariant.width || res.canvas.height !== activeVariant.height) {
      res.canvas.width = activeVariant.width;
      res.canvas.height = activeVariant.height;
    }
  }, [activePreset, machine.activeAwayMode, machine.activeVariantId, machine.phase]);

  // Giải phóng media stream khi unmount.
  useEffect(() => {
    return () => {
      const res = mediaResourcesRef.current;
      if (!res) {
        return;
      }
      if (res.drawTimer !== null) {
        window.clearInterval(res.drawTimer);
      }
      for (const t of res.stream.getTracks()) {
        t.stop();
      }
      void res.audioCtx.close().catch(() => {});
      mediaResourcesRef.current = null;
    };
  }, []);

  const startPlayback = useCallback(async () => {
    const videoEl = videoRef.current;
    if (!videoEl) {
      return;
    }
    try {
      setPlaybackError(null);
      if (!mediaResourcesRef.current) {
        const canvas = document.createElement("canvas");
        canvas.width = activePreset.selectedVariant.width;
        canvas.height = activePreset.selectedVariant.height;
        const ctx = canvas.getContext("2d");

        const audioCtx = new AudioContext();
        const oscillator = audioCtx.createOscillator();
        oscillator.frequency.value = 220;
        const gainNode = audioCtx.createGain();
        // Âm lượng rất nhỏ để giữ audio pipeline unmuted (tránh Chrome auto-pause khi tab ẩn) mà không ồn.
        gainNode.gain.value = isLocallyMuted ? 0 : 0.002;
        const audioDest = audioCtx.createMediaStreamDestination();
        oscillator.connect(gainNode);
        gainNode.connect(audioDest);
        oscillator.start();

        const videoStream = canvas.captureStream(24);
        const combined = new MediaStream([...videoStream.getVideoTracks(), ...audioDest.stream.getAudioTracks()]);

        const state = {
          canvas,
          audioCtx,
          gainNode,
          stream: combined,
          drawTimer: null as number | null,
          frameSeq: 0,
        };

        const renderFrame = () => {
          if (!ctx) {
            return;
          }
          const m = machineRef.current;
          if (m.phase === "away" && m.activeAwayMode === "audioOnly") {
            return;
          }
          state.frameSeq += 1;
          ctx.fillStyle = palette.background;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = palette.accent;
          const barX = (state.frameSeq * 12) % Math.max(120, canvas.width - 120);
          ctx.fillRect(barX, Math.round(canvas.height * 0.72), 120, 14);
          ctx.fillStyle = palette.text;
          ctx.font = `600 ${Math.max(14, Math.round(canvas.height / 14))}px ${fonts.mono}`;
          ctx.fillText(
            `Beko ${canvas.width}x${canvas.height} · ${m.phase} · #${state.frameSeq}`,
            24,
            Math.round(canvas.height * 0.42),
          );
          ctx.fillStyle = palette.textMuted;
          ctx.font = `400 ${Math.max(12, Math.round(canvas.height / 20))}px ${fonts.sans}`;
          ctx.fillText(`t = ${((performance.now() / 1000) % 1000).toFixed(2)}s`, 24, Math.round(canvas.height * 0.56));
        };

        renderFrame();
        state.drawTimer = window.setInterval(renderFrame, 42);
        mediaResourcesRef.current = state;
      } else {
        await mediaResourcesRef.current.audioCtx.resume();
      }

      // Tuyệt đối không set video.muted = true từ đầu để tránh Chromium WasAlwaysMuted() auto-pause khi ẩn.
      videoEl.muted = false;
      videoEl.srcObject = mediaResourcesRef.current.stream;
      await videoEl.play();
      setIsPlaying(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPlaybackError(msg);
    }
  }, [activePreset.selectedVariant.height, activePreset.selectedVariant.width, isLocallyMuted]);

  const toggleLocalMute = useCallback(() => {
    setIsLocallyMuted((prev) => {
      const next = !prev;
      if (mediaResourcesRef.current) {
        mediaResourcesRef.current.gainNode.gain.value = next ? 0 : 0.002;
      }
      return next;
    });
  }, []);

  const togglePictureInPicture = useCallback(async () => {
    const videoEl = videoRef.current;
    if (!videoEl || !document.pictureInPictureEnabled) {
      return;
    }
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        if (!isPlaying) {
          await startPlayback();
        }
        await videoEl.requestPictureInPicture();
      }
    } catch (err) {
      message.warning(`Không mở được Picture-in-Picture: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [isPlaying, message, startPlayback]);

  const selectPreset = useCallback(
    (id: DeliveryScenarioPresetId) => {
      const nextPreset = DELIVERY_PRESETS.find((p) => p.id === id) ?? DELIVERY_PRESETS[0];
      setPresetId(nextPreset.id);
      presetRef.current = nextPreset;
      emitConfigEvent(preferencesRef.current, nextPreset);
    },
    [emitConfigEvent],
  );

  const selectAwayMode = useCallback(
    (mode: AwayModeSetting) => {
      const nextPrefs = { ...preferencesRef.current, mode };
      updatePreferences(() => nextPrefs);
      emitConfigEvent(nextPrefs, presetRef.current);
    },
    [emitConfigEvent, updatePreferences],
  );

  const setFeatureEnabled = useCallback(
    (enabled: boolean) => {
      const nextPrefs = { ...preferencesRef.current, featureEnabled: enabled };
      updatePreferences(() => nextPrefs);
      emitConfigEvent(nextPrefs, presetRef.current);
      if (!enabled) {
        dispatchMachine({ type: "dismissReminder" });
        message.info("Đã tắt tự động giảm chất lượng hình khi ẩn tab.");
      }
    },
    [dispatchMachine, emitConfigEvent, message, updatePreferences],
  );

  const setDontRemindOnReturn = useCallback(
    (dontRemind: boolean) => {
      const nextPrefs = { ...preferencesRef.current, dontRemindOnReturn: dontRemind };
      updatePreferences(() => nextPrefs);
      emitConfigEvent(nextPrefs, presetRef.current);
      if (dontRemind) {
        dispatchMachine({ type: "dismissReminder" });
      }
    },
    [dispatchMachine, emitConfigEvent, updatePreferences],
  );

  const openSettingsFromBreadcrumb = useCallback(() => {
    settingsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);

  const options = useMemo(
    () =>
      resolveAwayOptionAvailability({
        deliveryMode: activePreset.deliveryMode,
        variants: activePreset.variants,
        currentVariant: activePreset.selectedVariant,
      }),
    [activePreset],
  );

  const plan = useMemo(
    () =>
      resolveEffectiveAwayPlan({
        deliveryMode: activePreset.deliveryMode,
        preferences,
        variants: activePreset.variants,
        selectedVariant: activePreset.selectedVariant,
        avgKeyframeDistanceMs: CHROMIUM_MAX_KEYFRAME_DISTANCE_MS - 1_500,
      }),
    [activePreset, preferences],
  );

  const coordination = useMemo(() => deriveViewerAwayCoordination(machine, preferences), [machine, preferences]);

  const pipSupported = typeof document !== "undefined" && Boolean(document.pictureInPictureEnabled);

  return {
    model: {
      presets: DELIVERY_PRESETS,
      activePreset,
      preferences,
      machine,
      coordination,
      options,
      plan,
      telemetry,
      isPlaying,
      isLocallyMuted,
      pipSupported,
      playbackError,
    },
    videoRef,
    settingsSectionRef,
    selectPreset,
    selectAwayMode,
    setFeatureEnabled,
    setDontRemindOnReturn,
    openSettingsFromBreadcrumb,
    startPlayback,
    toggleLocalMute,
    togglePictureInPicture,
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
