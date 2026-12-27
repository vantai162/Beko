import { CLOCK_FILTER_SIZE, clockSample, filteredClockSample, nextPingDelayMs, type ClockSample } from "~/lib/clock";
import type { Anchor, ClockPong, PlaybackCommand } from "~/lib/contracts";
import { playheadErrorMs, positionAtMs } from "~/lib/sync/anchor";
import { median } from "~/lib/sync/driftCorrection";
import {
  YOUTUBE_DEAD_ZONE_MS,
  YOUTUBE_DEFAULT_RATE_DELTA,
  YOUTUBE_ERROR_WINDOW_MS,
  YOUTUBE_INITIAL_SEEK_LEAD_MS,
  YOUTUBE_POST_SEEK_SETTLE_MS,
  YOUTUBE_RATE_ENTER_MS,
  YOUTUBE_SEEK_COOLDOWN_MS,
  YOUTUBE_SEEK_THRESHOLD_MS,
  decideYouTubeCorrection,
  nextYouTubeSeekLeadMs,
  type YouTubeSyncMode,
} from "~/lib/sync/youtubeSync";

type YtLoadOptions =
  | string
  | {
      videoId: string;
      startSeconds?: number;
      suggestedQuality?: string;
    };

type YtPlayer = {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getPlaybackRate: () => number;
  setPlaybackRate: (suggestedRate: number) => void;
  getAvailablePlaybackRates: () => number[];
  getVideoLoadedFraction: () => number;
  getVolume: () => number;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  loadVideoById: (arg: YtLoadOptions) => void;
  cueVideoById: (arg: YtLoadOptions) => void;
  destroy: () => void;
  getIframe: () => HTMLIFrameElement;
  setPlaybackQuality?: (quality: string) => void;
  getPlaybackQuality?: () => string;
  getAvailableQualityLevels?: () => string[];
};

type YtPlayerEvent<T = unknown> = {
  target: YtPlayer;
  data: T;
};

type YtPlayerConstructor = new (
  elementId: string | HTMLElement,
  options: {
    width?: number | string;
    height?: number | string;
    videoId?: string;
    playerVars?: Record<string, string | number>;
    events?: {
      onReady?: (ev: YtPlayerEvent<void>) => void;
      onStateChange?: (ev: YtPlayerEvent<number>) => void;
      onPlaybackQualityChange?: (ev: YtPlayerEvent<string>) => void;
      onPlaybackRateChange?: (ev: YtPlayerEvent<number>) => void;
      onError?: (ev: YtPlayerEvent<number>) => void;
    };
  },
) => YtPlayer;

type YtNamespace = {
  Player: YtPlayerConstructor;
  PlayerState: {
    UNSTARTED: -1;
    ENDED: 0;
    PLAYING: 1;
    PAUSED: 2;
    BUFFERING: 3;
    CUED: 5;
  };
};

type YtWindowGlobals = {
  YT?: YtNamespace;
  onYouTubeIframeAPIReady?: () => void;
};

const ytWindow = window as unknown as YtWindowGlobals;

export type YtPolicyMode = "free" | "seek" | "rate_seek" | "coarse_rate_seek";

type RpcMessage = {
  id?: string;
  cmd?: string;
  payload?: Record<string, unknown>;
};

type SampleRow = {
  serverMs: number;
  perfMs: number;
  positionMs: number;
  rate: number;
  state: number;
  visible: boolean;
};

type InterventionRow = {
  serverMs: number;
  kind: "seek" | "rate" | "command" | "stall" | "lateJoinComplete";
  detail: string;
  errorBeforeMs?: number;
};

const params = new URLSearchParams(location.search);
const role = params.get("role") ?? "probe";
const wsUrl = params.get("ws") ?? "";
const videoId = params.get("video") ?? "M7lc1UVf-VE";
const injectMs = Number(params.get("injectMs") ?? 0);
const perfEpochMs = (perfMs = performance.now()) => performance.timeOrigin + perfMs;
const localNowMs = () => perfEpochMs() + injectMs;

const titleEl = document.getElementById("title")!;
const statusEl = document.getElementById("status")!;
const outEl = document.getElementById("out")!;
titleEl.textContent = `Beko YT [${role}]`;
if (params.has("token")) {
  document.title = `BekoYTLab-${role}-${params.get("token")}`;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setStatus(text: string) {
  statusEl.textContent = text;
}

function appendLog(line: string) {
  outEl.textContent = `${line}\n${outEl.textContent ?? ""}`.slice(0, 5000);
}

let ytPromise: Promise<YtNamespace> | null = null;
function loadYouTubeApi(): Promise<YtNamespace> {
  if (ytWindow.YT?.Player) {
    return Promise.resolve(ytWindow.YT);
  }
  if (ytPromise) {
    return ytPromise;
  }
  ytPromise = new Promise<YtNamespace>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out loading https://www.youtube.com/iframe_api")), 20_000);
    ytWindow.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      if (ytWindow.YT) {
        resolve(ytWindow.YT);
      } else {
        reject(new Error("window.YT missing after ready"));
      }
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    tag.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("Failed to fetch https://www.youtube.com/iframe_api"));
    };
    document.head.appendChild(tag);
  });
  return ytPromise;
}

function summarizeNumbers(values: readonly number[]) {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) {
    return { count: 0, min: null, p50: null, p95: null, p99: null, max: null, mean: null, std: null };
  }
  const at = (p: number) => nums[Math.min(nums.length - 1, Math.round((p / 100) * (nums.length - 1)))];
  const mean = nums.reduce((s, x) => s + x, 0) / nums.length;
  const variance = nums.reduce((s, x) => s + (x - mean) * (x - mean), 0) / nums.length;
  return {
    count: nums.length,
    min: Number(nums[0].toFixed(3)),
    p50: Number(at(50).toFixed(3)),
    p95: Number(at(95).toFixed(3)),
    p99: Number(at(99).toFixed(3)),
    max: Number(nums[nums.length - 1].toFixed(3)),
    mean: Number(mean.toFixed(3)),
    std: Number(Math.sqrt(variance).toFixed(3)),
  };
}

class ControlledPlayer {
  readonly yt: YtNamespace;
  readonly player: YtPlayer;
  readonly stateEvents: { perfMs: number; state: number }[] = [];
  readonly qualityEvents: { perfMs: number; quality: string }[] = [];
  readonly rateEvents: { perfMs: number; rate: number }[] = [];
  readonly errorEvents: { perfMs: number; code: number }[] = [];

  private constructor(yt: YtNamespace, player: YtPlayer) {
    this.yt = yt;
    this.player = player;
  }

  static async create(
    hostId: string,
    targetVideoId: string,
    playerVars: Record<string, string | number> = {},
  ): Promise<ControlledPlayer> {
    const yt = await loadYouTubeApi();
    return new Promise<ControlledPlayer>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`YT player ready timeout for ${targetVideoId}`)), 25_000);
      let wrapper: ControlledPlayer | null = null;
      const events = {
        onReady: () => {
          clearTimeout(timeout);
          if (wrapper) {
            resolve(wrapper);
          }
        },
        onStateChange: (ev: YtPlayerEvent<number>) => {
          wrapper?.stateEvents.push({ perfMs: performance.now(), state: ev.data });
        },
        onPlaybackQualityChange: (ev: YtPlayerEvent<string>) => {
          wrapper?.qualityEvents.push({ perfMs: performance.now(), quality: ev.data });
        },
        onPlaybackRateChange: (ev: YtPlayerEvent<number>) => {
          wrapper?.rateEvents.push({ perfMs: performance.now(), rate: ev.data });
        },
        onError: (ev: YtPlayerEvent<number>) => {
          wrapper?.errorEvents.push({ perfMs: performance.now(), code: ev.data });
        },
      };
      const player = new yt.Player(hostId, {
        width: 480,
        height: 270,
        videoId: targetVideoId,
        playerVars: {
          autoplay: 0,
          controls: 1,
          rel: 0,
          playsinline: 1,
          origin: location.origin,
          ...playerVars,
        },
        events,
      });
      wrapper = new ControlledPlayer(yt, player);
    });
  }

  async ensurePlaying(startS = 5, timeoutMs = 20_000): Promise<void> {
    this.player.mute();
    this.player.seekTo(startS, true);
    this.player.playVideo();
    const t0 = performance.now();
    let prevTime = this.player.getCurrentTime();
    let advances = 0;
    while (performance.now() - t0 < timeoutMs) {
      await sleep(80);
      const st = this.player.getPlayerState();
      const ct = this.player.getCurrentTime();
      if (st === 1 && ct > prevTime + 0.02) {
        advances++;
        if (advances >= 3) {
          return;
        }
      }
      prevTime = ct;
    }
    throw new Error(
      `Video did not advance to PLAYING state (lastState=${this.player.getPlayerState()}, errors=${JSON.stringify(this.errorEvents)})`,
    );
  }
}

async function sampleRaf(durationMs: number, sampleFn: () => { perfMs: number; ctMs: number; state: number }) {
  const rows: { perfMs: number; ctMs: number; state: number }[] = [];
  const endAt = performance.now() + durationMs;
  await new Promise<void>((resolve) => {
    const tick = () => {
      rows.push(sampleFn());
      if (performance.now() >= endAt) {
        resolve();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return rows;
}

function analyzeCurrentTimeSeries(rows: readonly { perfMs: number; ctMs: number; state: number }[], expectedRate = 1) {
  const playing = rows.filter((r) => r.state === 1);
  if (playing.length < 5) {
    return { count: playing.length, error: "too few playing samples" };
  }
  const updateIntervalsMs: number[] = [];
  const stepSizesMs: number[] = [];
  let lastChangePerf = playing[0].perfMs;
  let lastCt = playing[0].ctMs;
  const distinctDecimalPlaces = new Set<number>();

  for (let i = 1; i < playing.length; i++) {
    const diff = playing[i].ctMs - lastCt;
    if (Math.abs(diff) > 0.0001) {
      updateIntervalsMs.push(playing[i].perfMs - lastChangePerf);
      stepSizesMs.push(diff);
      const sVal = (playing[i].ctMs / 1000).toString();
      const dot = sVal.indexOf(".");
      distinctDecimalPlaces.add(dot === -1 ? 0 : sVal.length - dot - 1);
      lastChangePerf = playing[i].perfMs;
      lastCt = playing[i].ctMs;
    }
  }

  // Sai số so với đồng hồ đơn điệu tốc độ expectedRate: ctMs - expectedRate * perfMs - meanOffset
  const offsets = playing.map((r) => r.ctMs - expectedRate * r.perfMs);
  const meanOffset = offsets.reduce((s, x) => s + x, 0) / offsets.length;
  const signedErrors = offsets.map((o) => o - meanOffset);
  const absErrors = signedErrors.map((e) => Math.abs(e));

  // Lấy mẫu thưa 100 ms (10 Hz như #19)
  const sparse: { perfMs: number; ctMs: number }[] = [];
  let nextAt = -Infinity;
  for (const r of playing) {
    if (r.perfMs >= nextAt) {
      sparse.push({ perfMs: r.perfMs, ctMs: r.ctMs });
      nextAt = r.perfMs + 100;
    }
  }
  const sparseOffsets = sparse.map((r) => r.ctMs - expectedRate * r.perfMs);
  const sparseMean = sparseOffsets.reduce((s, x) => s + x, 0) / Math.max(1, sparseOffsets.length);
  const sparseAbsErrors = sparseOffsets.map((o) => Math.abs(o - sparseMean));

  // Đo độ dốc thực từ đầu tới cuối
  const first = playing[0];
  const last = playing[playing.length - 1];
  const measuredSlope = (last.ctMs - first.ctMs) / Math.max(1, last.perfMs - first.perfMs);

  return {
    pollCount: playing.length,
    valueChanges: updateIntervalsMs.length,
    measuredSlope: Number(measuredSlope.toFixed(5)),
    maxDecimalPlacesObserved: Math.max(...distinctDecimalPlaces, 0),
    updateIntervalsMs: summarizeNumbers(updateIntervalsMs),
    stepSizesMs: summarizeNumbers(stepSizesMs),
    absLinearResidualMs: summarizeNumbers(absErrors),
    signedLinearResidualRangeMs: {
      min: Number(Math.min(...signedErrors).toFixed(3)),
      max: Number(Math.max(...signedErrors).toFixed(3)),
    },
    sparse10HzAbsResidualMs: summarizeNumbers(sparseAbsErrors),
  };
}

function createProbeController() {
  let active: ControlledPlayer | null = null;

  async function init(targetVideoId: string) {
    active?.player.destroy();
    active = await ControlledPlayer.create("player-host", targetVideoId);
    await active.ensurePlaying(5);
    const iframe = active.player.getIframe();
    const rect = iframe.getBoundingClientRect();
    const hostVideos = document.querySelectorAll("video").length;
    setStatus(`probe sẵn sàng (${targetVideoId}, duration=${active.player.getDuration()}s)`);
    return {
      videoId: targetVideoId,
      durationS: Number(active.player.getDuration().toFixed(3)),
      iframeRect: { width: rect.width, height: rect.height },
      hostDomVideoElements: hostVideos,
    };
  }

  async function probeCapabilitiesAndQuality() {
    if (!active) throw new Error("Not initialized");
    const p = active.player;
    const raw = p as unknown as Record<string, unknown>;
    const methodTypes = {
      setPlaybackQuality: typeof raw.setPlaybackQuality,
      getPlaybackQuality: typeof raw.getPlaybackQuality,
      getAvailableQualityLevels: typeof raw.getAvailableQualityLevels,
      setPlaybackRate: typeof raw.setPlaybackRate,
      getPlaybackRate: typeof raw.getPlaybackRate,
      getAvailablePlaybackRates: typeof raw.getAvailablePlaybackRates,
      seekTo: typeof raw.seekTo,
      getCurrentTime: typeof raw.getCurrentTime,
      getPlayerState: typeof raw.getPlayerState,
      getVideoLoadedFraction: typeof raw.getVideoLoadedFraction,
    };

    const beforeQuality = p.getPlaybackQuality ? p.getPlaybackQuality() : "missing";
    const availableLevels = p.getAvailableQualityLevels ? p.getAvailableQualityLevels() : null;
    const eventsBefore = active.qualityEvents.length;

    const tryLevels = ["small", "tiny", "hd720", "large"];
    const afterSet: Record<string, string> = {};
    for (const lvl of tryLevels) {
      p.setPlaybackQuality?.(lvl);
      await sleep(350);
      afterSet[lvl] = p.getPlaybackQuality ? p.getPlaybackQuality() : "missing";
    }
    const qEventsAfterSet = active.qualityEvents.slice(eventsBefore);

    // Thử loadVideoById với suggestedQuality: "small"
    const evBeforeLoad = active.qualityEvents.length;
    p.loadVideoById({ videoId, startSeconds: 10, suggestedQuality: "small" });
    await active.ensurePlaying(10);
    await sleep(600);
    const qualityAfterLoadSuggested = p.getPlaybackQuality ? p.getPlaybackQuality() : "missing";
    const qEventsAfterLoad = active.qualityEvents.slice(evBeforeLoad);

    return {
      methodTypes,
      beforeQuality,
      availableLevels,
      afterSet,
      qualityEventsOnSetPlaybackQuality: qEventsAfterSet,
      qualityAfterLoadSuggested,
      qualityEventsOnLoadSuggested: qEventsAfterLoad,
    };
  }

  async function probeRates(
    testRates: number[],
    measureSlopeRates: number[],
  ): Promise<{
    availablePlaybackRates: number[];
    setRateResults: {
      requested: number;
      reportedAfter: number;
      eventFired: boolean;
      eventRate: number | null;
      delayMs: number | null;
    }[];
    measuredSlopes: {
      requested: number;
      reportedRate: number;
      measuredSlope: number;
      residualP99Ms: number | null;
    }[];
    rateAfterCueVideo: number;
  }> {
    if (!active) throw new Error("Not initialized");
    const p = active.player;
    await active.ensurePlaying(15);
    const availablePlaybackRates = p.getAvailablePlaybackRates();
    const setRateResults = [];

    for (const requested of testRates) {
      p.setPlaybackRate(1);
      await sleep(250);
      const evIdxBefore = active.rateEvents.length;
      const callPerf = performance.now();
      p.setPlaybackRate(requested);
      await sleep(450);
      const newEvents = active.rateEvents.slice(evIdxBefore);
      setRateResults.push({
        requested,
        reportedAfter: p.getPlaybackRate(),
        eventFired: newEvents.length > 0,
        eventRate: newEvents[0]?.rate ?? null,
        delayMs: newEvents[0] ? Number((newEvents[0].perfMs - callPerf).toFixed(2)) : null,
      });
    }

    const measuredSlopes = [];
    for (const requested of measureSlopeRates) {
      p.setPlaybackRate(1);
      await sleep(250);
      p.seekTo(20, true);
      await sleep(800);
      p.setPlaybackRate(requested);
      await sleep(400);
      const reportedRate = p.getPlaybackRate();
      const series = await sampleRaf(4500, () => ({
        perfMs: performance.now(),
        ctMs: p.getCurrentTime() * 1000,
        state: p.getPlayerState(),
      }));
      const analyzed = analyzeCurrentTimeSeries(series, reportedRate);
      measuredSlopes.push({
        requested,
        reportedRate,
        measuredSlope:
          "measuredSlope" in analyzed && typeof analyzed.measuredSlope === "number" ? analyzed.measuredSlope : NaN,
        residualP99Ms:
          "absLinearResidualMs" in analyzed && analyzed.absLinearResidualMs ? analyzed.absLinearResidualMs.p99 : null,
      });
    }

    // Docs nói cueVideoById / loadVideoById đặt lại rate về 1
    p.setPlaybackRate(1.5);
    await sleep(300);
    p.cueVideoById({ videoId, startSeconds: 5 });
    await sleep(700);
    const rateAfterCueVideo = p.getPlaybackRate();
    await active.ensurePlaying(5);

    return { availablePlaybackRates, setRateResults, measuredSlopes, rateAfterCueVideo };
  }

  async function probeCurrentTimeResolution(durationMs = 12_000) {
    if (!active) throw new Error("Not initialized");
    const p = active.player;
    await active.ensurePlaying(30);
    await sleep(1500);
    const rawMessages: { perfMs: number; ctMs: number }[] = [];
    const onMsg = (ev: MessageEvent) => {
      if (!String(ev.origin).includes("youtube.com")) return;
      try {
        const d = typeof ev.data === "string" ? (JSON.parse(ev.data) as Record<string, unknown>) : null;
        const info = d?.event === "infoDelivery" ? (d.info as Record<string, unknown> | undefined) : undefined;
        if (info && typeof info.currentTime === "number") {
          rawMessages.push({ perfMs: performance.now(), ctMs: info.currentTime * 1000 });
        }
      } catch {
        // ignore
      }
    };
    window.addEventListener("message", onMsg);
    const rows = await sampleRaf(durationMs, () => ({
      perfMs: performance.now(),
      ctMs: p.getCurrentTime() * 1000,
      state: p.getPlayerState(),
    }));
    window.removeEventListener("message", onMsg);

    const rawMsgIntervalsMs: number[] = [];
    for (let i = 1; i < rawMessages.length; i++) {
      rawMsgIntervalsMs.push(rawMessages[i].perfMs - rawMessages[i - 1].perfMs);
    }
    return {
      ...analyzeCurrentTimeSeries(rows, 1),
      rawPostMessageCount: rawMessages.length,
      rawPostMessageIntervalsMs: summarizeNumbers(rawMsgIntervalsMs),
    };
  }

  async function probeSeeks() {
    if (!active) throw new Error("Not initialized");
    const p = active.player;
    await active.ensurePlaying(10);
    const durS = p.getDuration();
    const cases: {
      label: string;
      getTargetS: (curS: number) => number;
      allowSeekAhead: boolean;
      pauseFirst?: boolean;
    }[] = [
      { label: "buffered_small_fwd_0.5s", getTargetS: (c) => c + 0.5, allowSeekAhead: true },
      { label: "buffered_small_back_0.5s", getTargetS: (c) => Math.max(1, c - 0.5), allowSeekAhead: true },
      { label: "buffered_frac_2.37s", getTargetS: (c) => c + 2.37, allowSeekAhead: true },
      {
        label: "unbuffered_jump_1",
        getTargetS: () => Math.min(durS - 40, Math.max(60, durS * 0.25 + 0.37)),
        allowSeekAhead: true,
      },
      {
        label: "unbuffered_jump_2",
        getTargetS: () => Math.min(durS - 40, Math.max(120, durS * 0.55 + 0.42)),
        allowSeekAhead: true,
      },
      { label: "unbuffered_back", getTargetS: () => Math.max(12, durS * 0.14 + 0.83), allowSeekAhead: true },
      {
        label: "allowSeekAhead_false_far",
        getTargetS: () => Math.min(durS - 20, Math.max(200, durS * 0.82 + 0.19)),
        allowSeekAhead: false,
      },
      {
        label: "paused_seek_frac",
        getTargetS: () => Math.min(durS - 30, Math.max(80, durS * 0.4 + 0.27)),
        allowSeekAhead: true,
        pauseFirst: true,
      },
    ];

    const results = [];
    for (const c of cases) {
      if (c.pauseFirst) {
        p.pauseVideo();
        await sleep(300);
      } else if (p.getPlayerState() !== 1) {
        p.playVideo();
        await sleep(400);
      }
      const beforeS = p.getCurrentTime();
      const targetS = Number(c.getTargetS(beforeS).toFixed(3));
      const targetMs = targetS * 1000;
      const loadedFracBefore = p.getVideoLoadedFraction();
      const stIdx = active.stateEvents.length;
      const callPerf = performance.now();
      p.seekTo(targetS, c.allowSeekAhead);

      if (c.pauseFirst) {
        await sleep(1600);
        const pausedCtMs = p.getCurrentTime() * 1000;
        const pausedState = p.getPlayerState();
        results.push({
          label: c.label,
          allowSeekAhead: c.allowSeekAhead,
          pausedTest: true,
          beforeMs: Number((beforeS * 1000).toFixed(1)),
          requestedTargetMs: Number(targetMs.toFixed(1)),
          loadedFracBefore: Number(loadedFracBefore.toFixed(3)),
          stateAfterSeek: pausedState,
          landedCtMs: Number(pausedCtMs.toFixed(1)),
          keyframeOrLandingErrorMs: Number((pausedCtMs - targetMs).toFixed(1)),
          seekLatencyMs: null,
          effectiveLeadNeededMs: null,
        });
        continue;
      }

      // Chờ ổn định tối đa 3.2 s trong rAF sau khi seek; chỉ lấy mẫu sau khi state -> 1 hoặc ct nhảy khỏi vị trí cũ
      const rows = await sampleRaf(3200, () => ({
        perfMs: performance.now(),
        ctMs: p.getCurrentTime() * 1000,
        state: p.getPlayerState(),
      }));
      const evs = active.stateEvents.slice(stIdx);
      const lastResumeEvt = [...evs].reverse().find((e) => e.state === 1);
      const jumpStartPerf = lastResumeEvt
        ? lastResumeEvt.perfMs
        : (rows.find((r) => Math.abs(r.ctMs - beforeS * 1000) > 250)?.perfMs ?? callPerf + 30);

      const postNear = rows.filter((r) => r.perfMs >= jumpStartPerf && Math.abs(r.ctMs - targetMs) < 15_000);
      const landedAny = postNear[0];
      const postPlaying = postNear.filter((r) => r.state === 1);
      let firstMoveIdx = -1;
      for (let i = 1; i < postPlaying.length; i++) {
        if (postPlaying[i].ctMs > postPlaying[0].ctMs + 20) {
          firstMoveIdx = i;
          break;
        }
      }
      const postSamples = firstMoveIdx >= 0 ? postPlaying.slice(firstMoveIdx) : [];
      if (postSamples.length < 5) {
        const lastRow = rows[rows.length - 1];
        results.push({
          label: c.label,
          allowSeekAhead: c.allowSeekAhead,
          pausedTest: false,
          beforeMs: Number((beforeS * 1000).toFixed(1)),
          requestedTargetMs: Number(targetMs.toFixed(1)),
          loadedFracBefore: Number(loadedFracBefore.toFixed(3)),
          stateEvents: evs.map((e) => ({ dtMs: Number((e.perfMs - callPerf).toFixed(1)), state: e.state })),
          stateAfterSeek: lastRow?.state ?? null,
          landedCtMs: lastRow ? Number(lastRow.ctMs.toFixed(1)) : null,
          keyframeOrLandingErrorMs: lastRow ? Number((lastRow.ctMs - targetMs).toFixed(1)) : null,
          seekLatencyMs: null,
          effectiveLeadNeededMs: null,
        });
        continue;
      }
      const tail = postSamples.slice(Math.min(2, postSamples.length - 3));
      const offsets = tail.map((r) => r.ctMs - r.perfMs);
      const meanOffset = offsets.reduce((s, x) => s + x, 0) / offsets.length;
      const landingKeyframeMs = landedAny.ctMs;
      const resumePerf = landingKeyframeMs - meanOffset;
      const seekLatencyMs = resumePerf - callPerf;
      const keyframeOrLandingErrorMs = landingKeyframeMs - targetMs;
      const effectiveLeadNeededMs = targetMs - (meanOffset + callPerf);
      results.push({
        label: c.label,
        allowSeekAhead: c.allowSeekAhead,
        pausedTest: false,
        beforeMs: Number((beforeS * 1000).toFixed(1)),
        requestedTargetMs: Number(targetMs.toFixed(1)),
        loadedFracBefore: Number(loadedFracBefore.toFixed(3)),
        stateEvents: active.stateEvents
          .slice(stIdx)
          .map((e) => ({ dtMs: Number((e.perfMs - callPerf).toFixed(1)), state: e.state })),
        landedCtMs: Number(landingKeyframeMs.toFixed(1)),
        keyframeOrLandingErrorMs: Number(keyframeOrLandingErrorMs.toFixed(1)),
        seekLatencyMs: Number(seekLatencyMs.toFixed(1)),
        effectiveLeadNeededMs: Number(effectiveLeadNeededMs.toFixed(1)),
      });
    }
    return results;
  }

  async function probePolicyErrors(blockedCandidates: string[]) {
    const yt = await loadYouTubeApi();
    const rawMessages: { origin: string; data: unknown }[] = [];
    const onMsg = (ev: MessageEvent) => {
      if (String(ev.origin).includes("youtube.com")) {
        rawMessages.push({ origin: ev.origin, data: ev.data });
      }
    };
    window.addEventListener("message", onMsg);

    // 1. Test thiếu HTTP Referer -> Error 153
    const refHost = document.getElementById("error-referer-host")!;
    refHost.classList.remove("hidden-box");
    refHost.innerHTML = "";
    const rawIframe = document.createElement("iframe");
    rawIframe.id = "yt-no-ref-iframe";
    rawIframe.width = "480";
    rawIframe.height = "270";
    rawIframe.setAttribute("referrerpolicy", "no-referrer");
    rawIframe.src = `https://www.youtube.com/embed/${videoId}?enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;
    refHost.appendChild(rawIframe);
    const refErrors: number[] = [];
    let refReady = false;
    const refPlayer = new yt.Player(rawIframe, {
      events: {
        onReady: () => {
          refReady = true;
        },
        onError: (ev) => {
          refErrors.push(ev.data);
        },
      },
    });
    const refWaitEnd = performance.now() + 5000;
    while (performance.now() < refWaitEnd && refErrors.length === 0) {
      await sleep(150);
    }
    const postMsgErrors = rawMessages
      .map((m) => {
        try {
          return typeof m.data === "string" ? (JSON.parse(m.data) as Record<string, unknown>) : null;
        } catch {
          return null;
        }
      })
      .filter((d): d is Record<string, unknown> => d !== null && (d.event === "onError" || d.info === 153));
    refPlayer.destroy();
    refHost.classList.add("hidden-box");

    // 2. Test video chặn nhúng -> Error 101 / 150
    const blockedHost = document.getElementById("error-blocked-host")!;
    blockedHost.classList.remove("hidden-box");
    const blockedResults: { videoId: string; errors: number[]; state: number | null }[] = [];
    for (const candidateId of blockedCandidates) {
      blockedHost.innerHTML = `<div id="blocked-slot"></div>`;
      const errs: number[] = [];
      let st: number | null = null;
      const bPlayer = new yt.Player("blocked-slot", {
        width: 480,
        height: 270,
        videoId: candidateId,
        playerVars: { autoplay: 1, mute: 1, origin: location.origin },
        events: {
          onReady: (ev) => {
            ev.target.playVideo();
          },
          onStateChange: (ev) => {
            st = ev.data;
          },
          onError: (ev) => {
            errs.push(ev.data);
          },
        },
      });
      const bEnd = performance.now() + 5500;
      while (performance.now() < bEnd && errs.length === 0 && st !== 1) {
        await sleep(150);
      }
      blockedResults.push({ videoId: candidateId, errors: errs, state: st });
      bPlayer.destroy();
      if (errs.includes(101) || errs.includes(150)) {
        break;
      }
    }
    blockedHost.classList.add("hidden-box");
    window.removeEventListener("message", onMsg);

    return {
      noRefererTest: {
        referrerPolicy: "no-referrer",
        onErrorCodes: refErrors,
        readyFired: refReady,
        postMsgErrors: postMsgErrors.slice(0, 5),
      },
      blockedEmbedTests: blockedResults,
    };
  }

  function snapshot() {
    if (!active) return null;
    return {
      perfMs: performance.now(),
      visibilityState: document.visibilityState,
      hidden: document.hidden,
      state: active.player.getPlayerState(),
      currentTimeMs: Number((active.player.getCurrentTime() * 1000).toFixed(2)),
      playbackRate: active.player.getPlaybackRate(),
    };
  }

  async function prepareForHiddenTab(useMute: boolean) {
    if (!active) return;
    active.player.setPlaybackRate(1);
    if (useMute) {
      active.player.mute();
    } else {
      active.player.unMute();
    }
    await sleep(300);
  }

  return {
    init,
    probeCapabilitiesAndQuality,
    probeRates,
    probeCurrentTimeResolution,
    probeSeeks,
    probePolicyErrors,
    prepareForHiddenTab,
    snapshot,
  };
}

function createSyncViewerController() {
  let active: ControlledPlayer | null = null;
  const samples: SampleRow[] = [];
  const interventions: InterventionRow[] = [];
  const clockSamples: ClockSample[] = [];
  let offsetMs = 0;
  let clockSocket: WebSocket | null = null;
  let policy: YtPolicyMode = (params.get("policy") as YtPolicyMode | null) ?? "free";
  let anchor: Anchor = { positionMs: 0, atServerMs: 0, playing: false };
  let seekThresholdMs = Number(params.get("seekThresholdMs") ?? YOUTUBE_SEEK_THRESHOLD_MS);
  let rateThresholdMs = Number(params.get("rateThresholdMs") ?? YOUTUBE_RATE_ENTER_MS);
  let deadZoneMs = Number(params.get("deadZoneMs") ?? YOUTUBE_DEAD_ZONE_MS);
  let errorWindowMs = Number(params.get("errorWindowMs") ?? YOUTUBE_ERROR_WINDOW_MS);
  let cooldownMs = Number(params.get("cooldownMs") ?? YOUTUBE_SEEK_COOLDOWN_MS);
  let seekLeadMs = Number(params.get("initialLeadMs") ?? YOUTUBE_INITIAL_SEEK_LEAD_MS);
  let lastSeekPerf = -Infinity;
  let settlingUntilPerf = -Infinity;
  let learnLeadAtPerf = -Infinity;
  let errorHistory: { serverMs: number; errorMs: number }[] = [];
  let correctionEnabled = false;
  let activeRate = 1;
  let tickerId: ReturnType<typeof setInterval> | null = null;
  let clockTimerId: ReturnType<typeof setTimeout> | null = null;
  let currentCommandId = 0;
  const rpcClockPending = new Map<string, (pong: ClockPong) => void>();
  let pingSeq = 0;

  const serverNowMs = () => localNowMs() + offsetMs;

  function attachClockTransport(ws: WebSocket) {
    clockSocket = ws;
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { cmd?: string; pingId?: string; pong?: ClockPong };
        if (msg.cmd === "clockPong" && msg.pingId && msg.pong) {
          const cb = rpcClockPending.get(msg.pingId);
          if (cb) {
            rpcClockPending.delete(msg.pingId);
            cb(msg.pong);
          }
        }
      } catch {
        // ignore non-pong
      }
    });
  }

  async function doClockPing() {
    if (!clockSocket || clockSocket.readyState !== WebSocket.OPEN) return;
    const pingId = `p${++pingSeq}`;
    const sentMs = localNowMs();
    const pong = await new Promise<ClockPong>((resolve, reject) => {
      const t = setTimeout(() => {
        rpcClockPending.delete(pingId);
        reject(new Error("clockPing timeout"));
      }, 5000);
      rpcClockPending.set(pingId, (p) => {
        clearTimeout(t);
        resolve(p);
      });
      clockSocket!.send(JSON.stringify({ cmd: "clockPing", pingId, clientSendMs: sentMs }));
    });
    const receivedMs = localNowMs();
    clockSamples.push(clockSample({ ...pong, clientSendMs: sentMs }, receivedMs));
    if (clockSamples.length > CLOCK_FILTER_SIZE) {
      clockSamples.shift();
    }
    const best = filteredClockSample(clockSamples, CLOCK_FILTER_SIZE);
    if (best) {
      offsetMs = best.offsetMs;
    }
  }

  function startClockLoop() {
    const loop = async () => {
      try {
        await doClockPing();
      } catch {
        // ignore single ping error
      }
      clockTimerId = setTimeout(() => void loop(), nextPingDelayMs(clockSamples.length));
    };
    void loop();
  }

  async function init(targetVideoId: string, config?: Record<string, unknown>) {
    if (config) {
      if (typeof config.policy === "string") policy = config.policy as YtPolicyMode;
      if (typeof config.seekThresholdMs === "number") seekThresholdMs = config.seekThresholdMs;
      if (typeof config.rateThresholdMs === "number") rateThresholdMs = config.rateThresholdMs;
      if (typeof config.deadZoneMs === "number") deadZoneMs = config.deadZoneMs;
      if (typeof config.errorWindowMs === "number") errorWindowMs = config.errorWindowMs;
      if (typeof config.cooldownMs === "number") cooldownMs = config.cooldownMs;
      if (typeof config.initialLeadMs === "number") seekLeadMs = config.initialLeadMs;
    }
    startClockLoop();
    active = await ControlledPlayer.create("player-host", targetVideoId);
    // Dùng --mute-audio ở cấp browser để loa máy yên tĩnh nhưng KHÔNG gọi player.mute(), tránh Chromium pause khi ẩn tab (#7).
    active.player.unMute();
    // Khởi tạo buffer nhẹ ở 0 rồi pause chờ lệnh play từ coordinator
    active.player.cueVideoById({ videoId: targetVideoId, startSeconds: 10 });
    while (clockSamples.length < 8) {
      await sleep(80);
    }
    setStatus(`viewer sẵn sàng (${policy}, offset=${offsetMs.toFixed(1)}ms)`);
    return { ready: true, clockSamples: clockSamples.length, offsetMs: Number(offsetMs.toFixed(2)) };
  }

  async function waitUntilServer(atServerMs: number, cmdId: number) {
    while (cmdId === currentCommandId) {
      const rem = atServerMs - serverNowMs();
      if (rem <= 4) break;
      await sleep(Math.min(rem - 4, 80));
    }
    while (cmdId === currentCommandId && serverNowMs() < atServerMs) {
      // quay vòng vài ms cuối như commands.ts
    }
    return cmdId === currentCommandId;
  }

  async function handleCommand(cmd: PlaybackCommand) {
    if (!active) return;
    const p = active.player;
    const cmdId = ++currentCommandId;

    if (cmd.kind === "play" && cmd.anchor.playing) {
      const wasColdCued = p.getPlayerState() === 5 || p.getPlayerState() === -1;
      // Preroll trước khi play: seek trước tới positionMs + lead khi đang dừng rồi giữ pause tới đúng mốc
      p.seekTo(Math.max(0, (cmd.anchor.positionMs + seekLeadMs) / 1000), true);
      p.pauseVideo();
      if (!(await waitUntilServer(cmd.anchor.atServerMs, cmdId))) return;
      anchor = cmd.anchor;
      errorHistory = [];
      if (activeRate !== 1) {
        activeRate = 1;
        p.setPlaybackRate(1);
      }
      p.playVideo();
      correctionEnabled = true;
      settlingUntilPerf = performance.now() + 1400;
      learnLeadAtPerf = wasColdCued ? -Infinity : performance.now() + 1200;
      interventions.push({
        serverMs: Math.round(serverNowMs()),
        kind: "command",
        detail: `play@${cmd.anchor.positionMs}`,
      });
    } else if (cmd.kind === "pause") {
      if (!(await waitUntilServer(cmd.anchor.atServerMs, cmdId))) return;
      anchor = cmd.anchor;
      errorHistory = [];
      correctionEnabled = false;
      if (activeRate !== 1) {
        activeRate = 1;
        p.setPlaybackRate(1);
      }
      p.pauseVideo();
      p.seekTo(Math.max(0, cmd.anchor.positionMs / 1000), true);
      interventions.push({
        serverMs: Math.round(serverNowMs()),
        kind: "command",
        detail: `pause@${cmd.anchor.positionMs}`,
      });
    } else if (cmd.kind === "seek") {
      if (!(await waitUntilServer(cmd.anchor.atServerMs, cmdId))) return;
      anchor = cmd.anchor;
      errorHistory = [];
      if (activeRate !== 1) {
        activeRate = 1;
        p.setPlaybackRate(1);
      }
      const targetMs = cmd.anchor.playing
        ? positionAtMs(cmd.anchor, serverNowMs() + seekLeadMs)
        : cmd.anchor.positionMs;
      p.seekTo(Math.max(0, targetMs / 1000), true);
      if (cmd.anchor.playing) {
        p.playVideo();
        correctionEnabled = true;
        settlingUntilPerf = performance.now() + 2000;
        learnLeadAtPerf = performance.now() + 1800;
      }
      interventions.push({
        serverMs: Math.round(serverNowMs()),
        kind: "command",
        detail: `seek@${Math.round(targetMs)}`,
      });
    }
  }

  function startSampling() {
    if (tickerId !== null) return;
    tickerId = setInterval(() => {
      if (!active) return;
      const p = active.player;
      const nowPerf = performance.now();
      const sNow = serverNowMs();
      const posMs = p.getCurrentTime() * 1000;
      const st = p.getPlayerState();
      const rate = p.getPlaybackRate();

      samples.push({
        serverMs: Number(sNow.toFixed(2)),
        perfMs: Number(nowPerf.toFixed(2)),
        positionMs: Number(posMs.toFixed(2)),
        rate,
        state: st,
        visible: document.visibilityState === "visible",
      });

      if (!correctionEnabled || !anchor.playing || policy === "free" || nowPerf < settlingUntilPerf || st !== 1) {
        if (rate !== 1 && policy === "free") {
          p.setPlaybackRate(1);
        }
        return;
      }

      const errMs = playheadErrorMs(posMs, sNow, anchor);
      if (nowPerf >= learnLeadAtPerf && learnLeadAtPerf > 0) {
        learnLeadAtPerf = -Infinity;
        seekLeadMs = nextYouTubeSeekLeadMs(seekLeadMs, errMs, false);
      }

      errorHistory.push({ serverMs: sNow, errorMs: errMs });
      errorHistory = errorHistory.filter((e) => e.serverMs >= sNow - errorWindowMs);
      if (errorHistory.length < 4) {
        return;
      }
      const medErr = median(errorHistory.map((e) => e.errorMs));
      const modeMap: Record<YtPolicyMode, YouTubeSyncMode> = {
        free: "free",
        seek: "seek",
        rate_seek: "rateSeek",
        coarse_rate_seek: "coarseRateSeek",
      };
      const correction = decideYouTubeCorrection(medErr, {
        mode: modeMap[policy],
        deadZoneMs,
        rateEnterMs: rateThresholdMs,
        seekThresholdMs,
        rateDelta: YOUTUBE_DEFAULT_RATE_DELTA,
        activeRate,
      });

      if (correction.kind === "seek" && nowPerf - lastSeekPerf >= cooldownMs) {
        lastSeekPerf = nowPerf;
        settlingUntilPerf = nowPerf + YOUTUBE_POST_SEEK_SETTLE_MS;
        learnLeadAtPerf = nowPerf + Math.max(200, YOUTUBE_POST_SEEK_SETTLE_MS - 200);
        errorHistory = [];
        if (activeRate !== 1) {
          activeRate = 1;
          p.setPlaybackRate(1);
        }
        const jumpTargetMs = positionAtMs(anchor, sNow + seekLeadMs);
        p.seekTo(Math.max(0, jumpTargetMs / 1000), true);
        interventions.push({
          serverMs: Math.round(sNow),
          kind: "seek",
          detail: `lead=${Math.round(seekLeadMs)}`,
          errorBeforeMs: Math.round(medErr),
        });
        appendLog(`seek medErr=${Math.round(medErr)}ms lead=${Math.round(seekLeadMs)}ms`);
        return;
      }

      if (correction.kind === "rate" && correction.rate !== activeRate) {
        activeRate = correction.rate;
        p.setPlaybackRate(correction.rate);
        interventions.push({
          serverMs: Math.round(sNow),
          kind: "rate",
          detail: `rate=${correction.rate}`,
          errorBeforeMs: Math.round(medErr),
        });
        appendLog(`rate=${correction.rate} medErr=${Math.round(medErr)}ms`);
      }
    }, 100);
  }

  async function triggerStall(pauseMs: number) {
    if (!active) return;
    const p = active.player;
    interventions.push({ serverMs: Math.round(serverNowMs()), kind: "stall", detail: `${pauseMs}ms` });
    p.pauseVideo();
    await sleep(pauseMs);
    p.playVideo();
  }

  async function joinMidStream(currentAnchor: Anchor) {
    if (!active) return { joinedAtServerMs: Math.round(serverNowMs()) };
    anchor = currentAnchor;
    correctionEnabled = false;
    while (clockSamples.length < 8) {
      await sleep(50);
    }
    const targetMs = positionAtMs(currentAnchor, serverNowMs() + seekLeadMs + 900);
    const joinAtServerMs = serverNowMs() + 900;
    active.player.seekTo(targetMs / 1000, true);
    active.player.pauseVideo();
    await waitUntilServer(joinAtServerMs, currentCommandId);
    active.player.playVideo();
    const joinedAtServerMs = Math.round(serverNowMs());
    correctionEnabled = true;
    settlingUntilPerf = performance.now() + 1400;
    learnLeadAtPerf = -Infinity;
    interventions.push({
      serverMs: joinedAtServerMs,
      kind: "lateJoinComplete",
      detail: `target=${Math.round(targetMs)}`,
    });
    return { joinedAtServerMs };
  }

  function finishAndExport() {
    if (tickerId !== null) clearInterval(tickerId);
    if (clockTimerId !== null) clearTimeout(clockTimerId);
    return {
      role,
      policy,
      injectMs,
      finalOffsetMs: Number(offsetMs.toFixed(2)),
      finalLeadMs: Number(seekLeadMs.toFixed(1)),
      samples,
      interventions,
      qualityEvents: active?.qualityEvents ?? [],
      rateEvents: active?.rateEvents ?? [],
      errorEvents: active?.errorEvents ?? [],
    };
  }

  return {
    attachClockTransport,
    init,
    handleCommand,
    startSampling,
    triggerStall,
    joinMidStream,
    finishAndExport,
  };
}

function connectWs() {
  const probe = createProbeController();
  const viewer = createSyncViewerController();
  const ws = new WebSocket(wsUrl);
  viewer.attachClockTransport(ws);

  ws.addEventListener("open", () => {
    setStatus(`đã kết nối WS (${role})`);
    ws.send(JSON.stringify({ event: "ready", role }));
  });

  ws.addEventListener("message", async (ev) => {
    const msg = JSON.parse(String(ev.data)) as RpcMessage;
    if (!msg.id || !msg.cmd) {
      return;
    }
    try {
      let data: unknown = null;
      const p = msg.payload ?? {};
      switch (msg.cmd) {
        case "probe.init":
          data = await probe.init(String(p.videoId ?? videoId));
          break;
        case "probe.quality":
          data = await probe.probeCapabilitiesAndQuality();
          break;
        case "probe.rates":
          data = await probe.probeRates(
            (p.testRates as number[] | undefined) ?? [1, 1.05, 1.12, 1.13, 1.25, 0.95, 0.87, 0.75],
            (p.slopeRates as number[] | undefined) ?? [1, 1.05, 1.13, 1.25, 0.87, 0.75],
          );
          break;
        case "probe.currentTime":
          data = await probe.probeCurrentTimeResolution(Number(p.durationMs ?? 12_000));
          break;
        case "probe.seeks":
          data = await probe.probeSeeks();
          break;
        case "probe.errors":
          data = await probe.probePolicyErrors((p.blockedCandidates as string[] | undefined) ?? []);
          break;
        case "probe.prepareHidden":
          await probe.prepareForHiddenTab(Boolean(p.mute));
          data = { ok: true };
          break;
        case "probe.snapshot":
          data = probe.snapshot();
          break;
        case "viewer.init":
          data = await viewer.init(String(p.videoId ?? videoId), p.config as Record<string, unknown> | undefined);
          viewer.startSampling();
          break;
        case "viewer.command":
          void viewer.handleCommand(p.command as PlaybackCommand);
          data = { accepted: true };
          break;
        case "viewer.stall":
          void viewer.triggerStall(Number(p.pauseMs ?? 700));
          data = { started: true };
          break;
        case "viewer.lateJoin":
          data = await viewer.joinMidStream(p.anchor as Anchor);
          break;
        case "viewer.export":
          data = viewer.finishAndExport();
          break;
        default:
          throw new Error(`Unknown RPC cmd: ${msg.cmd}`);
      }
      ws.send(JSON.stringify({ id: msg.id, ok: true, data }));
    } catch (err) {
      ws.send(
        JSON.stringify({
          id: msg.id,
          ok: false,
          data: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  });
}

if (wsUrl) {
  connectWs();
} else {
  setStatus("Thiếu ?ws=..., dùng docs/research/scripts/youtube-lab.sh");
}
