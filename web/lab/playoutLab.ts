// Prototype cho docs/research/client-playback-sync.md: mỗi cửa sổ Chrome là một Viewer. Ba thí nghiệm theo `exp`:
// clock (sai số clock sync qua coordinator thật), rate (playbackRate có tác dụng thật không, âm thanh ra sao),
// viewer (phát theo lịch hẹn giờ + Drift Correction). Cùng máy nên đồng hồ thật của mọi cửa sổ là Date.now(); mỗi
// Viewer cộng thêm một offset giả (`injectMs`) để clock sync có cái mà đo.
import { HttpTransportType, HubConnectionBuilder, LogLevel, type HubConnection } from "@microsoft/signalr";

import {
  CLOCK_FILTER_SIZE,
  clockReport,
  clockSample,
  filteredClockSample,
  nextPingDelayMs,
  type ClockSample,
} from "~/lib/clock";
import { roomHub, type ClockPong, type PlaybackCommand, type RoomSnapshot } from "~/lib/contracts";
import { planCommand, runCommand, type CommandClock } from "~/lib/sync/commands";
import { summarize, type SkewSummary } from "~/lib/skew/skew";
import { createFrameTimingBatcher, FRAME_TIMING_BATCH_MS } from "~/lib/skew/telemetry";
import {
  DEFAULT_DRIFT_CORRECTION,
  DRIFT_ERROR_WINDOW_MS,
  INITIAL_SEEK_LEAD_MS,
  decideCorrection,
  median,
  nextSeekLeadMs,
  type DriftCorrectionConfig,
} from "~/lib/sync/driftCorrection";
import { anchorAt, playheadErrorMs, positionAtMs, type Anchor } from "~/lib/sync/anchor";
import { JOIN_MIN_CLOCK_SAMPLES, JOIN_SEEK_LEAD_MS, runJoin } from "~/lib/sync/joining";
import {
  CLIENT_PLAYBACK_ZONES,
  ZONE_TICK_MS,
  initialZoneState,
  nextZoneState,
  type ZoneInput,
  type ZoneThresholds,
} from "~/lib/sync/zones";

const query = new URLSearchParams(location.search);
const num = (name: string, fallback: number) => Number(query.get(name) ?? fallback);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const once = (target: EventTarget, type: string) =>
  new Promise<void>((resolve) => target.addEventListener(type, () => resolve(), { once: true }));

const FRAME_INDEX_BITS = 12;
const HAVE_FUTURE_DATA = 3;
// Không có frame mới trong khoảng này thì lệch của cửa sổ đã cũ (24 fps: một frame mỗi 41,7 ms).
const ZONE_FRESH_ERROR_MS = 250;
// Lệnh đi qua coordinator thật (#8): Viewer vào Room theo mã mời, nhận PlaybackCommand; Viewer có controller=1 bấm lệnh.
const hubMode = query.has("invite");
const injectMs = num("injectMs", 0);
const perfEpochMs = (perfMs = performance.now()) => performance.timeOrigin + perfMs;
const localNowMs = () => perfEpochMs() + injectMs;

// Date.now() là số nguyên ms làm tròn xuống, nên trung bình (Date.now − perfEpoch) thấp hơn thật 0,5 ms.
const wallMinusPerf: number[] = [];
const wallTimer = setInterval(() => wallMinusPerf.push(Date.now() - perfEpochMs()), 20);
const perfToWallMs = () => wallMinusPerf.reduce((sum, v) => sum + v, 0) / Math.max(1, wallMinusPerf.length) + 0.5;
const trueOffsetMs = () => perfToWallMs() - injectMs;

async function connectHub(url: string): Promise<HubConnection> {
  const connection = new HubConnectionBuilder()
    .withUrl(url, { skipNegotiation: true, transport: HttpTransportType.WebSockets })
    .configureLogging(LogLevel.Warning)
    .build();
  await connection.start();
  return connection;
}

type TimedClockSample = ClockSample & { atMs: number; truthMs: number };

// Client giữ thời điểm gửi chính xác của mình; contract chỉ chở số nguyên ms.
async function ping(connection: HubConnection): Promise<TimedClockSample> {
  const sentMs = localNowMs();
  const pong = await connection.invoke<ClockPong>(roomHub.clockPing, hubMode ? sentMs : Math.round(sentMs));
  const receivedMs = localNowMs();
  return {
    ...clockSample({ ...pong, clientSendMs: sentMs }, receivedMs),
    atMs: performance.now(),
    truthMs: trueOffsetMs(),
  };
}

type Estimator = (window: readonly ClockSample[]) => number;

const estimators: Record<string, { size: number; estimate: Estimator }> = {
  latest: { size: 1, estimate: (w) => w[w.length - 1].offsetMs },
  mean8: { size: 8, estimate: (w) => w.reduce((sum, s) => sum + s.offsetMs, 0) / w.length },
  median8: { size: 8, estimate: (w) => median(w.map((s) => s.offsetMs)) },
  minRtt4: { size: 4, estimate: (w) => filteredClockSample(w, 4)!.offsetMs },
  minRtt8: { size: 8, estimate: (w) => filteredClockSample(w, 8)!.offsetMs },
  minRtt16: { size: 16, estimate: (w) => filteredClockSample(w, 16)!.offsetMs },
};

function compareEstimators(samples: readonly TimedClockSample[]) {
  return Object.fromEntries(
    Object.entries(estimators).map(([name, { size, estimate }]) => {
      const errors: number[] = [];
      for (let i = 16; i <= samples.length; i++) {
        const window = samples.slice(i - size, i);
        errors.push(estimate(window) - samples[i - 1].truthMs);
      }
      return [name, absSummary(errors)];
    }),
  );
}

// Hội tụ từ lúc mới vào: sai số của minRtt sau k mẫu đầu, lấy trên nhiều đoạn rời nhau của chuỗi mẫu.
function convergence(samples: readonly TimedClockSample[], ks: readonly number[]) {
  const span = Math.max(...ks);
  return Object.fromEntries(
    ks.map((k) => {
      const errors: number[] = [];
      for (let start = 0; start + span <= samples.length; start += span) {
        const window = samples.slice(start, start + k);
        errors.push(filteredClockSample(window, k)!.offsetMs - window[window.length - 1].truthMs);
      }
      return [`after${k}`, absSummary(errors)];
    }),
  );
}

type AbsSummary = SkewSummary & { meanAbs: number; p99Abs: number; p50Abs: number };

function absSummary(values: readonly number[]): AbsSummary {
  const abs = summarize(values.map(Math.abs));
  return { ...summarize(values), meanAbs: abs.mean, p50Abs: abs.p50, p99Abs: abs.p99 };
}

async function clockExperiment() {
  const connection = await connectHub(query.get("hub")!);
  const count = num("count", 240);
  const intervalMs = num("intervalMs", 250);
  const samples: TimedClockSample[] = [];
  for (let i = 0; i < count; i++) {
    samples.push(await ping(connection));
    await sleep(intervalMs);
  }
  await connection.stop();
  return {
    exp: "clock",
    profile: query.get("profile"),
    count,
    intervalMs,
    rttMs: summarize(samples.map((s) => s.rttMs)),
    estimators: compareEstimators(samples),
    convergence: convergence(samples, [1, 2, 4, 8, 16]),
  };
}

function createVideo(src: string): HTMLVideoElement {
  const video = document.createElement("video");
  video.src = src;
  video.preload = "auto";
  video.playsInline = true;
  document.getElementById("stage")!.append(video);
  return video;
}

async function seekTo(video: HTMLVideoElement, seconds: number): Promise<number> {
  const startedAt = performance.now();
  const seeked = once(video, "seeked");
  video.currentTime = seconds;
  await seeked;
  return performance.now() - startedAt;
}

// Độ dốc bình phương tối thiểu: tốc độ phát thật.
function slope(points: readonly { x: number; y: number }[]): number {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  const sxy = points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0);
  const sxx = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  return sxy / sxx;
}

function spectrumPeak(analyser: AnalyserNode, sampleRate: number) {
  const bins = new Float32Array(analyser.frequencyBinCount);
  analyser.getFloatFrequencyData(bins);
  const power = Array.from(bins, (db) => 10 ** (db / 10));
  let peak = 1;
  for (let i = 2; i < power.length - 1; i++) {
    if (power[i] > power[peak]) {
      peak = i;
    }
  }
  const [a, b, c] = [bins[peak - 1], bins[peak], bins[peak + 1]];
  const shift = (0.5 * (a - c)) / (a - 2 * b + c);
  const near = power.slice(peak - 3, peak + 4).reduce((s, v) => s + v, 0);
  const total = power.reduce((s, v) => s + v, 0);
  return { hz: ((peak + shift) * sampleRate) / analyser.fftSize, purity: near / total, peakDb: b };
}

async function rateExperiment() {
  const video = createVideo(query.get("video")!);
  video.muted = false;
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 32768;
  const silent = context.createGain();
  silent.gain.value = 0;
  context.createMediaElementSource(video).connect(analyser).connect(silent).connect(context.destination);
  await context.resume();
  if (video.readyState < 4) {
    await once(video, "canplaythrough");
  }
  const list = (name: string, fallback: string) => (query.get(name) ?? fallback).split(",").map(Number);
  const plan = [
    ...list("pitchRates", "1,1.0005,1.001,1.0011,1.002,1.005,0.999,0.9989").map((rate) => ({ rate, pitch: true })),
    ...list("noPitchRates", "1.0005,1.001,1.002").map((rate) => ({ rate, pitch: false })),
  ];
  const measureS = num("measureS", 30);
  const rows = [];
  await seekTo(video, 5);
  await video.play();
  await sleep(3000);
  video.pause();
  for (const { rate, pitch: preservesPitch } of plan) {
    await seekTo(video, 5);
    video.preservesPitch = preservesPitch;
    video.playbackRate = rate;
    const points: { x: number; y: number }[] = [];
    let collecting = false;
    let stopped = false;
    const onFrame: VideoFrameRequestCallback = (_now, m) => {
      if (collecting) {
        points.push({ x: m.expectedDisplayTime, y: m.mediaTime * 1000 });
      }
      if (!stopped) {
        video.requestVideoFrameCallback(onFrame);
      }
    };
    video.requestVideoFrameCallback(onFrame);
    await video.play();
    await sleep(1000);
    collecting = true;
    const peaks = [];
    // currentTime chạy theo đồng hồ audio, liên tục; mediaTime của rVFC bị lượng tử theo frame (41,7 ms ở 24 fps).
    const clockPoints: { x: number; y: number }[] = [];
    for (let t = 0; t < measureS * 1000; t += 100) {
      await sleep(100);
      clockPoints.push({ x: performance.now(), y: video.currentTime * 1000 });
      if (t % 250 < 100) {
        peaks.push(spectrumPeak(analyser, context.sampleRate));
      }
    }
    collecting = false;
    stopped = true;
    video.pause();
    const effective = slope(clockPoints);
    rows.push({
      preservesPitch,
      rate,
      effectiveRate: effective,
      rateErrorPpm: (effective / rate - 1) * 1e6,
      frameEffectiveRate: slope(points),
      frames: points.length,
      audioHz: median(peaks.map((p) => p.hz)),
      audioPurity: median(peaks.map((p) => p.purity)),
      audioPeakDb: median(peaks.map((p) => p.peakDb)),
    });
  }
  return { exp: "rate", userAgent: navigator.userAgent, toneHz: num("toneHz", 440), rows };
}

type FrameRecord = { mediaTimeMs: number; pictureMs: number; shownAtMs: number; errorMs: number | null };
type ViewerEvent = { kind: string; atMs: number; detail?: number };

// Dải 12 ô đen/trắng ở mép trên frame (ffmpeg geq trong playout-lab.sh) mã hoá số thứ tự frame, bit thấp bên trái.
function frameIndexReader(video: HTMLVideoElement) {
  const canvas = document.createElement("canvas");
  canvas.width = 192;
  canvas.height = 108;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  return () => {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const row = context.getImageData(0, 3, canvas.width, 1).data;
    let index = 0;
    for (let bit = 0; bit < FRAME_INDEX_BITS; bit++) {
      const x = Math.floor(((bit + 0.5) * canvas.width) / FRAME_INDEX_BITS);
      if (row[x * 4] > 128) {
        index += 2 ** bit;
      }
    }
    return index;
  };
}

function labTimeline(t0Ms: number): Anchor[] {
  return [
    { positionMs: 2_000, atServerMs: t0Ms, playing: true },
    { positionMs: 40_000, atServerMs: t0Ms + 25_000, playing: true },
    { positionMs: 50_000, atServerMs: t0Ms + 35_000, playing: false },
    { positionMs: 50_000, atServerMs: t0Ms + 38_000, playing: true },
  ];
}

async function viewerExperiment() {
  const t0Ms = num("t0", 0);
  const endMs = t0Ms + num("runS", 55) * 1000;
  const fps = num("fps", 24);
  const rateBias = num("rateBias", 1);
  const stallAtMs = t0Ms + num("stallAtS", 12) * 1000;
  const stallMs = num("stallMs", 0);
  const config: DriftCorrectionConfig = {
    ...DEFAULT_DRIFT_CORRECTION,
    method: (query.get("method") ?? "rate") as DriftCorrectionConfig["method"],
    seekThresholdMs: num("seekMs", DEFAULT_DRIFT_CORRECTION.seekThresholdMs),
    maxRateDelta: num("maxRate", DEFAULT_DRIFT_CORRECTION.maxRateDelta),
    deadZoneMs: num("deadZoneMs", DEFAULT_DRIFT_CORRECTION.deadZoneMs),
    convergeMs: num("convergeMs", DEFAULT_DRIFT_CORRECTION.convergeMs),
  };
  const timeline: Anchor[] = hubMode ? [] : labTimeline(t0Ms);
  // Băng thông bị giới hạn (playout-lab.mjs, throttleKbps): chờ orchestrator bật xong rồi mới tạo video.
  while (query.get("waitThrottle") === "1" && !globalThis.labThrottled) {
    await sleep(20);
  }
  const video = createVideo(query.get("video")!);
  video.muted = query.get("muted") === "1";
  const readFrameIndex = frameIndexReader(video);

  // Joining (#13): Viewer vào muộn chỉ kết nối lúc joinAtS (giờ thật, cùng máy với orchestrator); Viewer reconnectAtS
  // mất kết nối offlineMs rồi vào lại bằng token của mình.
  const joinAtMs = query.has("joinAtS") ? t0Ms + num("joinAtS", 0) * 1000 : null;
  const reconnectAtMs = query.has("reconnectAtS") ? t0Ms + num("reconnectAtS", 0) * 1000 : null;
  const offlineMs = num("offlineMs", 4000);
  while (joinAtMs !== null && Date.now() < joinAtMs) {
    await sleep(20);
  }
  let connection = await connectHub(query.get("hub")!);
  const joinRequestedAtPerfMs = performance.now();
  const joined = hubMode
    ? connection.invoke<RoomSnapshot>(roomHub.joinRoom, query.get("invite"), query.get("id"), null)
    : Promise.resolve(undefined as never);
  const clock: TimedClockSample[] = [];
  const filterSize = hubMode ? CLOCK_FILTER_SIZE : 8;
  const offsetMs = () => filteredClockSample(clock, filterSize)?.offsetMs ?? 0;
  const serverMs = (perfMs = performance.now()) => perfEpochMs(perfMs) + injectMs + offsetMs();
  let pinging = true;
  const pingLoop = (async () => {
    for (let i = 0; pinging; i++) {
      if (hubMode) {
        try {
          clock.push(await ping(connection));
          await connection.invoke(roomHub.reportClock, clockReport(clock));
        } catch {
          // đang mất kết nối (thí nghiệm reconnect)
        }
        await sleep(nextPingDelayMs(clock.length));
      } else {
        clock.push(await ping(connection));
        await sleep(i < 8 ? num("greedyMs", 250) : num("pollMs", 2000));
      }
    }
  })();

  const events: ViewerEvent[] = [];
  const frames: FrameRecord[] = [];
  const errors: { atMs: number; errorMs: number }[] = [];
  let busy = false;
  const preroll = query.get("preroll") === "1";
  let seekLeadMs = preroll ? INITIAL_SEEK_LEAD_MS : 0;
  let learnAfterSeek = false;
  let desiredRate = 1;
  const setRate = (rate: number) => {
    if (rate !== desiredRate) {
      desiredRate = rate;
      events.push({ kind: "rate", atMs: serverMs(), detail: rate });
    }
    video.playbackRate = rate * rateBias;
  };
  setRate(1);

  // Seek tới vị trí phòng tại lúc seek dự kiến xong; độ trễ seek học từ các lần trước (kiểu MediaSync overshoot).
  const seekToRoom = async (kind: string) => {
    busy = true;
    errors.length = 0;
    const state = anchorAt(timeline, serverMs())!;
    const took = await seekTo(video, positionAtMs(state, serverMs() + seekLeadMs) / 1000);
    events.push({ kind, atMs: serverMs(), detail: took });
    learnAfterSeek = config.method !== "off";
    busy = false;
  };

  // Vùng In sync / Correcting / Lagging (#6): tính trực tiếp như app, và ghi số đo thô 10 Hz để chạy lại offline với
  // ngưỡng khác (docs/research/scripts/zone-replay.mjs).
  const zoneThresholds: ZoneThresholds = Object.fromEntries(
    Object.entries(CLIENT_PLAYBACK_ZONES).map(([name, value]) => [name, num(name, value)]),
  ) as ZoneThresholds;
  let zoneState = initialZoneState(serverMs());
  const zoneTicks: ZoneInput[] = [];
  const windowErrorMs = (atMs: number) => {
    const fresh = errors.length > 0 && atMs - errors[errors.length - 1].atMs < ZONE_FRESH_ERROR_MS;
    const full = fresh && errors[errors.length - 1].atMs - errors[0].atMs >= DRIFT_ERROR_WINDOW_MS * 0.8;
    return full ? median(errors.map((e) => e.errorMs)) : null;
  };
  const zoneTimer = setInterval(() => {
    const atMs = serverMs();
    const playing = anchorAt(timeline, atMs)?.playing === true && !busy;
    const input: ZoneInput = {
      atMs,
      errorMs: playing ? windowErrorMs(atMs) : null,
      stalled: playing && (video.paused || video.readyState < HAVE_FUTURE_DATA),
    };
    zoneTicks.push(input);
    const next = nextZoneState(zoneState, input, zoneThresholds);
    if (next.zone !== zoneState.zone) {
      events.push({ kind: `zone:${next.zone}`, atMs });
    }
    zoneState = next;
  }, ZONE_TICK_MS);

  // Skew telemetry như app (#20): mẫu 10 Hz theo giờ server đã sync, gửi theo lô qua hub.
  const telemetry = createFrameTimingBatcher();
  const telemetryTimer = hubMode
    ? setInterval(() => {
        const batch = telemetry.take();
        if (batch.length > 0) {
          connection.invoke(roomHub.reportFrameTimings, batch).catch(() => undefined);
        }
      }, FRAME_TIMING_BATCH_MS)
    : undefined;

  const onFrame: VideoFrameRequestCallback = (_now, m) => {
    const shownAtMs = serverMs(m.expectedDisplayTime);
    const state = anchorAt(timeline, shownAtMs);
    const mediaTimeMs = m.mediaTime * 1000;
    telemetry.offer({ mediaTimeMs, presentedAtMs: shownAtMs });
    const errorMs = state && state.playing && !busy ? playheadErrorMs(mediaTimeMs, shownAtMs, state) : null;
    frames.push({
      mediaTimeMs,
      pictureMs: (readFrameIndex() * 1000) / fps,
      shownAtMs: perfEpochMs(m.expectedDisplayTime) + perfToWallMs(),
      errorMs,
    });
    if (errorMs !== null) {
      errors.push({ atMs: shownAtMs, errorMs });
      while (errors.length && errors[0].atMs < shownAtMs - DRIFT_ERROR_WINDOW_MS) {
        errors.shift();
      }
      const windowFull = shownAtMs - errors[0].atMs >= DRIFT_ERROR_WINDOW_MS * 0.8;
      if (windowFull) {
        const windowErrorMs = median(errors.map((e) => e.errorMs));
        if (learnAfterSeek) {
          learnAfterSeek = false;
          seekLeadMs = nextSeekLeadMs(seekLeadMs, windowErrorMs);
          events.push({ kind: "seekLead", atMs: shownAtMs, detail: seekLeadMs });
        }
        const correction = decideCorrection(windowErrorMs, config);
        if (correction.kind === "seek") {
          setRate(1);
          void seekToRoom("correctionSeek");
        } else {
          setRate(correction.rate);
        }
      }
    }
    video.requestVideoFrameCallback(onFrame);
  };

  // Băng thông dưới bitrate thì canplaythrough không bao giờ tới: chỉ chờ đủ dữ liệu để bắt đầu.
  const throttled = query.get("waitThrottle") === "1";
  if (video.readyState < (throttled ? HAVE_FUTURE_DATA : 4)) {
    await once(video, throttled ? "canplay" : "canplaythrough");
  }
  if (!hubMode) {
    await seekTo(video, timeline[0].positionMs / 1000);
  }
  video.requestVideoFrameCallback(onFrame);
  // Vào muộn: như app, nhập vào khi clock đủ mẫu cho Joining chứ không chờ đủ bộ lọc.
  while (clock.length < (joinAtMs === null ? filterSize : JOIN_MIN_CLOCK_SAMPLES)) {
    await sleep(50);
  }

  // Ngủ từng nhịp ngắn để dùng offset mới nhất, rồi quay vòng vài ms cuối vì setTimeout trễ không đều.
  const waitUntil = async (atServerMs: number) => {
    for (let remaining = atServerMs - serverMs(); remaining > 4; remaining = atServerMs - serverMs()) {
      await sleep(Math.min(remaining - 4, 100));
    }
    while (serverMs() < atServerMs) {
      /* quay vòng tới mốc */
    }
  };

  // Preroll: lúc đang dừng, seek trước tới vị trí + lead để frame đầu tiên sau play() khớp mốc.
  const runLabCommand = async (state: Anchor, index: number) => {
    const previousAnchor = timeline[index - 1];
    if (preroll && state.playing && !previousAnchor?.playing) {
      await waitUntil(state.atServerMs - 1000);
      busy = true;
      await seekTo(video, (state.positionMs + seekLeadMs) / 1000);
      busy = false;
    }
    await waitUntil(state.atServerMs);
    const lateMs = serverMs() - state.atServerMs;
    if (!state.playing) {
      video.pause();
      busy = true;
      await seekTo(video, state.positionMs / 1000);
      busy = false;
      events.push({ kind: "pause", atMs: state.atServerMs, detail: lateMs });
      return;
    }
    if (previousAnchor?.playing) {
      events.push({ kind: "seekCommand", atMs: state.atServerMs, detail: lateMs });
      await seekToRoom("commandSeek");
      return;
    }
    errors.length = 0;
    learnAfterSeek = preroll;
    await video.play();
    events.push({ kind: index === 0 ? "play" : "resume", atMs: state.atServerMs, detail: lateMs });
  };

  // Lệnh tới qua SignalR và chạy bằng đúng code của app (planCommand, runCommand). Lệnh seek lúc đang dừng trước lần
  // play đầu chỉ dựng vị trí xuất phát, không vào timeline phân tích.
  async function runHubCommands() {
    const snapshot = await joined;
    let current = snapshot.anchor;
    let seq = snapshot.seq;
    const viewerToken = snapshot.viewerToken;
    const commandClock: CommandClock = { serverNowMs: () => serverMs(), sleep };
    const target = {
      play: async () => {
        errors.length = 0;
        learnAfterSeek = preroll;
        await video.play();
      },
      pause: () => video.pause(),
      seekTo: async (positionMs: number) => {
        busy = true;
        await seekTo(video, positionMs / 1000);
        busy = false;
      },
      positionMs: () => video.currentTime * 1000,
      advancing: () => !video.paused,
    };
    // Lệnh tới lúc đang Joining chỉ cập nhật mốc, như app; runJoin tự lên kế hoạch lại.
    let merging = false;
    const merge = async (kind: string, requestedAtMs: number) => {
      merging = true;
      events.push({ kind: `${kind}Requested`, atMs: requestedAtMs, detail: 0 });
      const outcome = await runJoin(target, commandClock, {
        room: () => ({ anchor: current, seq }),
        videoPlaying: () => !video.paused,
        seekLeadMs: kind === "join" ? JOIN_SEEK_LEAD_MS : seekLeadMs,
        onPhase: () => undefined,
      });
      merging = false;
      if (outcome.plan.action === "seekPlaying") {
        errors.length = 0;
        learnAfterSeek = config.method !== "off";
      }
      events.push({ kind: `${kind}Merged`, atMs: outcome.plan.atServerMs, detail: outcome.lateMs });
      events.push({ kind: `${kind}Attempts`, atMs: outcome.plan.atServerMs, detail: outcome.attempts });
    };
    const pending: Promise<void>[] = [];
    const onCommand = (command: PlaybackCommand) => {
      if (command.seq <= seq) {
        return;
      }
      seq = command.seq;
      const previous = current;
      current = command.anchor;
      if (command.anchor.playing || timeline.length) {
        timeline.push(command.anchor);
      }
      if (merging) {
        return;
      }
      const plan = planCommand(previous, command, seekLeadMs, !video.paused);
      events.push({ kind: `${command.kind}Arrived`, atMs: serverMs(), detail: command.anchor.atServerMs - serverMs() });
      pending.push(
        runCommand(plan, target, commandClock, seekLeadMs, () => seq === command.seq).then((outcome) => {
          if ("superseded" in outcome) {
            return;
          }
          if (plan.action === "seekPlaying") {
            errors.length = 0;
            learnAfterSeek = config.method !== "off";
          }
          events.push({ kind: plan.action, atMs: plan.atServerMs, detail: outcome.lateMs });
        }),
      );
    };
    connection.on(roomHub.playbackCommand, onCommand);
    if (joinAtMs !== null) {
      if (current.playing) {
        timeline.push(current);
      }
      await merge("join", serverMs(joinRequestedAtPerfMs));
    } else if (!current.playing) {
      // Vào sau lệnh dựng vị trí xuất phát (mạng chậm): về đúng mốc hiện tại trước khi nhận lệnh kế tiếp.
      await seekTo(video, current.positionMs / 1000);
    }

    const reconnect = async () => {
      if (reconnectAtMs === null) {
        return;
      }
      await waitUntil(reconnectAtMs);
      await connection.stop();
      events.push({ kind: "disconnected", atMs: serverMs(), detail: offlineMs });
      await sleep(offlineMs);
      connection = await connectHub(query.get("hub")!);
      connection.on(roomHub.playbackCommand, onCommand);
      const requestedAtMs = serverMs();
      const again = await connection.invoke<RoomSnapshot>(
        roomHub.joinRoom,
        query.get("invite"),
        query.get("id"),
        viewerToken,
      );
      events.push({ kind: "rejoined", atMs: requestedAtMs, detail: again.rejoined ? 1 : 0 });
      if (again.seq !== seq) {
        seq = again.seq;
        current = again.anchor;
        timeline.push(again.anchor);
        await merge("reconnect", requestedAtMs);
      }
    };

    if (query.get("controller") === "1") {
      await controlRoom();
    }
    await reconnect();
    await waitUntil(endMs - 1000);
    await Promise.all(pending);
  }

  // Bấm lệnh theo kịch bản của lab, trừ đi lead của lệnh trước để mốc rơi gần giờ danh nghĩa.
  async function controlRoom() {
    let leadMs = 500;
    connection.on(roomHub.playbackCommand, (command: PlaybackCommand) => {
      leadMs = command.leadMs;
    });
    const issue = async (atMs: number, method: string, ...args: number[]) => {
      await waitUntil(atMs - leadMs);
      await connection.invoke(method, ...args);
    };
    await issue(t0Ms - 4_000, roomHub.seek, 2_000);
    await issue(t0Ms, roomHub.play);
    await issue(t0Ms + 25_000, roomHub.seek, 40_000);
    await issue(t0Ms + 35_000, roomHub.pause);
    await issue(t0Ms + 38_000, roomHub.play);
  }

  const stall = async () => {
    if (stallMs <= 0) {
      return;
    }
    await waitUntil(stallAtMs);
    video.pause();
    events.push({ kind: "stall", atMs: serverMs(), detail: stallMs });
    await sleep(stallMs);
    await video.play();
  };

  const stallDone = stall();
  if (hubMode) {
    await runHubCommands();
  } else {
    for (const [index, state] of timeline.entries()) {
      await runLabCommand(state, index);
    }
  }
  await stallDone;
  await waitUntil(endMs);
  video.pause();
  clearInterval(zoneTimer);
  clearInterval(telemetryTimer);
  pinging = false;
  await pingLoop;
  await connection.stop();

  return {
    exp: "viewer",
    id: query.get("id"),
    video: query.get("video"),
    profile: query.get("profile"),
    method: config.method,
    config,
    rateBias,
    t0Ms,
    timeline,
    commands: hubMode ? "hub" : "url",
    clockError: absSummary(
      clock
        .slice(filterSize)
        .map((s, i) => filteredClockSample(clock.slice(0, i + filterSize + 1))!.offsetMs - s.truthMs),
    ),
    rttMs: summarize(clock.map((s) => s.rttMs)),
    seekLeadMs,
    zoneThresholds,
    zoneTicks,
    events,
    frames,
  };
}

type ViewerResult = Awaited<ReturnType<typeof viewerExperiment>>;
type Keyed = "pictureMs" | "mediaTimeMs";

// Skew giữa hai Viewer theo phương pháp khớp frame của #19, theo thời gian; key chọn cách nhận diện "cùng một frame".
function pairSkews(a: ViewerResult, b: ViewerResult, key: Keyed) {
  const shownAt = new Map<number, number[]>();
  for (const f of a.frames) {
    const k = Math.round(f[key]);
    shownAt.set(k, [...(shownAt.get(k) ?? []), f.shownAtMs]);
  }
  const out: { atMs: number; skewMs: number }[] = [];
  for (const f of b.frames) {
    const candidates = shownAt.get(Math.round(f[key]));
    if (!candidates) {
      continue;
    }
    const nearest = candidates.reduce((best, t) =>
      Math.abs(t - f.shownAtMs) < Math.abs(best - f.shownAtMs) ? t : best,
    );
    if (Math.abs(f.shownAtMs - nearest) < 10_000) {
      out.push({ atMs: f.shownAtMs, skewMs: f.shownAtMs - nearest });
    }
  }
  return out;
}

// Kiểm lượt chạy hợp lệ: số frame ít nhất trong một giây đang phát (cửa sổ bị che thì rVFC thưa đi).
function framesPerSecondMin(v: ViewerResult): number {
  // Viewer vào muộn: chỉ tính từ giây thứ hai sau khi nhập vào.
  const merged = v.events.find((e) => e.kind === "joinMerged");
  const fromS = merged ? Math.ceil((merged.atMs - v.t0Ms) / 1000) + 1 : 2;
  const counts = new Map<number, number>();
  for (const f of v.frames) {
    const second = Math.floor((f.shownAtMs - v.t0Ms) / 1000);
    counts.set(second, (counts.get(second) ?? 0) + 1);
  }
  const playing = [...Array(55).keys()].filter(
    (s) => s >= fromS && ![12, 13, 25, 26].includes(s) && (s < 35 || s >= 39) && s < 54,
  );
  return Math.min(...playing.map((s) => counts.get(s) ?? 0));
}

const SKEW_WINDOW_MS = 500;
const SETTLE_MS = 5_000;
const RECOVERY_HOLD_MS = 2_000;

function analyzePlayout(viewers: ViewerResult[], key: Keyed = "pictureMs", targetsMs: readonly number[] = [50, 100]) {
  const t0 = viewers[0].t0Ms;
  const commandTimes = viewers[0].timeline.map((s) => s.atServerMs);
  // Vào muộn và vào lại (#13) là nhiễu như stall: thời gian hồi phục tính từ lúc yêu cầu vào.
  const stalls = viewers.flatMap((v) =>
    v.events.filter((e) => ["stall", "joinRequested", "reconnectRequested"].includes(e.kind)).map((e) => e.atMs),
  );
  const disturbances = [...commandTimes, ...stalls].sort((x, y) => x - y);
  const windows = new Map<number, number>();
  const rawWorst: number[] = [];
  const pairs: Record<string, SkewSummary> = {};
  for (let i = 0; i < viewers.length; i++) {
    for (let j = i + 1; j < viewers.length; j++) {
      const skews = pairSkews(viewers[i], viewers[j], key);
      pairs[`${viewers[i].id}-${viewers[j].id}`] = summarize(skews.map((s) => s.skewMs));
      const sums = new Map<number, number[]>();
      for (const s of skews) {
        const w = Math.floor((s.atMs - t0) / SKEW_WINDOW_MS);
        sums.set(w, [...(sums.get(w) ?? []), s.skewMs]);
        if (isSteady(s.atMs)) {
          rawWorst.push(Math.abs(s.skewMs));
        }
      }
      for (const [w, list] of sums) {
        const mean = Math.abs(list.reduce((sum, v) => sum + v, 0) / list.length);
        windows.set(w, Math.max(windows.get(w) ?? 0, mean));
      }
    }
  }
  function isSteady(atMs: number) {
    const last = disturbances.filter((d) => d <= atMs).pop();
    return last !== undefined && atMs - last >= SETTLE_MS && !(atMs >= commandTimes[2] && atMs < commandTimes[3]);
  }
  const ordered = [...windows.entries()].sort((x, y) => x[0] - y[0]);
  const steady = ordered.filter(([w]) => isSteady(t0 + w * SKEW_WINDOW_MS)).map(([, v]) => v);
  const recoveryTo = (targetMs: number) =>
    disturbances
      .filter((d) => d !== commandTimes[2])
      .map((d) => {
        const next = disturbances.find((x) => x > d) ?? Infinity;
        const after = ordered.filter(([w]) => {
          const at = t0 + w * SKEW_WINDOW_MS;
          return at >= d && at < next;
        });
        const holdWindows = RECOVERY_HOLD_MS / SKEW_WINDOW_MS;
        for (let k = 0; k + holdWindows <= after.length; k++) {
          if (after.slice(k, k + holdWindows).every(([, v]) => v <= targetMs)) {
            return { atS: (d - t0) / 1000, recoveryMs: t0 + after[k][0] * SKEW_WINDOW_MS + SKEW_WINDOW_MS - d };
          }
        }
        return { atS: (d - t0) / 1000, recoveryMs: null };
      });
  const recovery = Object.fromEntries(targetsMs.map((t) => [`within${t}ms`, recoveryTo(t)]));
  return {
    key,
    worstPairWindowMs: summarize(steady),
    worstPairRawAbsMs: summarize(rawWorst),
    pairs,
    recovery,
    worstPairSeries: ordered.map(([w, v]) => [(w * SKEW_WINDOW_MS) / 1000, Math.round(v * 10) / 10]),
    viewers: viewers.map((v) => ({
      id: v.id,
      video: v.video,
      profile: v.profile,
      clockError: v.clockError,
      rttMs: v.rttMs,
      seekLeadMs: v.seekLeadMs,
      framesPerSecondMin: framesPerSecondMin(v),
      pictureMinusMediaTimeMs: summarize(v.frames.map((f) => f.pictureMs - f.mediaTimeMs)),
      events: v.events.map((e) => ({ ...e, atS: (e.atMs - t0) / 1000 })),
      rateChanges: v.events.filter((e) => e.kind === "rate").length,
      seeks: v.events.filter((e) => e.kind === "correctionSeek").length,
    })),
  };
}

declare global {
  var playoutLab: Promise<unknown>;
  var labThrottled: boolean | undefined;
  var analyzePlayout: (viewers: ViewerResult[], key?: Keyed, targetsMs?: readonly number[]) => unknown;
}

globalThis.analyzePlayout = analyzePlayout;
const experiments: Record<string, () => Promise<unknown>> = {
  clock: clockExperiment,
  rate: rateExperiment,
  viewer: viewerExperiment,
};
const run = experiments[query.get("exp") ?? ""];
globalThis.playoutLab = run ? run().finally(() => clearInterval(wallTimer)) : Promise.resolve({ exp: "analysis" });
void globalThis.playoutLab.then((result) => {
  document.getElementById("out")!.textContent = JSON.stringify(result, null, 2).slice(0, 4000);
});
