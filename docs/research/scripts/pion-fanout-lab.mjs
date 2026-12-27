// Chạy 5 cửa sổ Chrome nhận cùng luồng WebRTC từ media/cmd/pion-fanout (#70), thu rVFC + getStats +
// getSynchronizationSources + log server, rồi tính p50/p99/max Skew theo phương pháp #19 (khớp frame theo
// rtpTimestamp, cửa sổ 500 ms, lấy mẫu thưa 10 Hz) và phân rã nguồn gây lệch (fan-out, mạng, jitter buffer, decode,
// render). Không cần thư viện ngoài (Node 22+ có fetch và WebSocket).
//
// Dùng: node pion-fanout-lab.mjs <base-url> <profiles-csv> [measureS=20] [warmupS=4]
// Biến môi trường: CHROME, HEADLESS=1, EXTRA_QUERY (vd. "sr=default"), RAW_OUT (đường dẫn lưu raw JSON),
// EVENTS (#5): JSON [{"atS": 10, "path": "/profile?viewer=v0&profile=slow4g"}], atS tính từ lúc bắt đầu đo.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [base, profilesCsv = "lan,lan,lan,lan,lan", measureSArg = "20", warmupSArg = "4"] =
  process.argv.slice(2);
if (!base) {
  console.error("dùng: node pion-fanout-lab.mjs <base-url> <profiles-csv> [measureS=20] [warmupS=4]");
  process.exit(1);
}

const profiles = profilesCsv.split(",").map((s) => s.trim()).filter(Boolean);
const measureS = Number(measureSArg);
const warmupS = Number(warmupSArg);
const extraQuery = process.env.EXTRA_QUERY ?? "";
const headless = process.env.HEADLESS === "1";
const events = JSON.parse(process.env.EVENTS ?? "[]");

const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chrome = process.env.CHROME ?? (existsSync(macChrome) ? macChrome : "google-chrome");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SKEW_WINDOW_MS = 500;
const SKEW_SAMPLE_INTERVAL_MS = 100;
const MAX_INTERPOLATION_GAP_MS = 250;
const VIDEO_CLOCK_RATE = 90000;

async function launchTab(url, slot) {
  const profileDir = await mkdtemp(join(tmpdir(), "beko-pion-tab-"));
  const width = 372;
  const height = 300;
  const args = [
    `--user-data-dir=${profileDir}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    `--window-size=${width},${height}`,
    `--window-position=${slot * (width + 10)},0`,
    ...(headless
      ? ["--headless=new"]
      : process.platform === "linux"
        ? ["--ozone-platform=x11"]
        : []),
    url,
  ];
  const browser = spawn(chrome, args, { stdio: "ignore" });
  const cleanup = async () => {
    browser.kill();
    await sleep(300);
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  };

  let port;
  for (let i = 0; i < 150 && !port; i++) {
    try {
      port = (await readFile(join(profileDir, "DevToolsActivePort"), "utf8")).split("\n")[0];
    } catch {
      await sleep(100);
    }
  }
  if (!port) {
    await cleanup();
    throw new Error("Chrome không mở DevTools port");
  }

  let page;
  for (let i = 0; i < 150 && !page; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    page = targets.find((t) => t.type === "page" && t.url.startsWith(base));
    if (!page) {
      await sleep(100);
    }
  }
  if (!page) {
    await cleanup();
    throw new Error("không thấy trang prototype pion-fanout");
  }

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let nextId = 1;
  const evaluate = (expression) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      socket.addEventListener("message", function onMsg(ev) {
        const msg = JSON.parse(ev.data);
        if (msg.id !== id) return;
        socket.removeEventListener("message", onMsg);
        if (msg.error || msg.result?.exceptionDetails) {
          reject(new Error(JSON.stringify(msg.error ?? msg.result.exceptionDetails)));
        } else {
          resolve(msg.result.result.value);
        }
      });
      socket.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    });

  const waitResult = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await evaluate(
          "new Promise((resolve) => { const tick = () => globalThis.pionFanoutResult ? resolve(globalThis.pionFanoutResult) : setTimeout(tick, 150); tick(); })",
        );
      } catch (err) {
        if (attempt >= 5 || !String(err).includes("context was destroyed")) {
          throw err;
        }
        await sleep(500);
      }
    }
  };

  const close = async () => {
    socket.close();
    await cleanup();
  };
  return { waitResult, close };
}

function summarize(values) {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) {
    return { count: 0, mean: null, p50: null, p95: null, p99: null, maxAbs: null };
  }
  const sorted = [...finite].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.round((p / 100) * (sorted.length - 1)))];
  const mean = sorted.reduce((s, v) => s + v, 0) / sorted.length;
  return {
    count: sorted.length,
    mean: round2(mean),
    p50: round2(at(50)),
    p95: round2(at(95)),
    p99: round2(at(99)),
    maxAbs: round2(Math.max(Math.abs(sorted[0]), Math.abs(sorted[sorted.length - 1]))),
  };
}

function summarizeAbs(values) {
  const finite = values.filter((v) => Number.isFinite(v)).map(Math.abs);
  return summarize(finite);
}

const round2 = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);

// Khớp từng frame theo rtpTimestamp (phương án A của #19).
function matchedFrameSkew(refFrames, otherFrames) {
  const byRtp = new Map();
  for (const f of refFrames) {
    if (f.rtpTimestamp !== null) byRtp.set(f.rtpTimestamp, f.presentedAtMs);
  }
  const out = [];
  for (const f of otherFrames) {
    if (f.rtpTimestamp === null) continue;
    const refAt = byRtp.get(f.rtpTimestamp);
    if (refAt !== undefined) {
      out.push({ rtp: f.rtpTimestamp, atMs: f.presentedAtMs, skewMs: f.presentedAtMs - refAt });
    }
  }
  return out;
}

// Lấy mẫu thưa 10 Hz rồi nội suy tuyến tính theo rtpTimestamp (phương án B của #19).
function sampleEvery(frames, intervalMs) {
  const kept = [];
  let nextAt = -Infinity;
  for (const f of frames) {
    if (f.rtpTimestamp === null) continue;
    if (f.presentedAtMs >= nextAt) {
      kept.push(f);
      nextAt = f.presentedAtMs + intervalMs;
    }
  }
  return kept;
}

function rtpDeltaMs(a, b) {
  const diff = (a - b) | 0; // xử lý tràn 32-bit có dấu
  return (diff * 1000) / VIDEO_CLOCK_RATE;
}

function interpolatedSkew(refFrames, otherFrames) {
  const ref = sampleEvery(refFrames, SKEW_SAMPLE_INTERVAL_MS);
  const oth = sampleEvery(otherFrames, SKEW_SAMPLE_INTERVAL_MS);
  if (ref.length < 2) return [];
  const baseRtp = ref[0].rtpTimestamp;
  const sorted = ref
    .map((f) => ({ tMs: rtpDeltaMs(f.rtpTimestamp, baseRtp), atMs: f.presentedAtMs }))
    .sort((x, y) => x.tMs - y.tMs);
  const out = [];
  for (const f of oth) {
    const tMs = rtpDeltaMs(f.rtpTimestamp, baseRtp);
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].tMs <= tMs) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0 || lo === sorted.length) continue;
    const before = sorted[lo - 1];
    const after = sorted[lo];
    const span = after.tMs - before.tMs;
    if (span <= 0 || span > MAX_INTERPOLATION_GAP_MS) continue;
    const refAt = before.atMs + ((tMs - before.tMs) / span) * (after.atMs - before.atMs);
    out.push({ atMs: f.presentedAtMs, skewMs: f.presentedAtMs - refAt });
  }
  return out;
}

function analyzeViewerStats(v, serverFramesByRtp, serverPeerStats) {
  const samples = v.statsSamples.filter((s) => s.video);
  const first = samples[0];
  const last = samples[samples.length - 1];
  const delta = (objA, objB, key) =>
    objA && objB && typeof objA[key] === "number" && typeof objB[key] === "number"
      ? objB[key] - objA[key]
      : 0;

  let jbDelayMs = null;
  let jbTargetDelayMs = null;
  let jbMinDelayMs = null;
  let decodeMs = null;
  let processingDelayMs = null;
  let assemblyMs = null;
  let audioJbDelayMs = null;
  let audioJbTargetMs = null;
  let packetsReceived = 0;
  let packetsLost = 0;
  let framesDecoded = 0;
  let framesDropped = 0;
  let nackCount = 0;
  let pliCount = 0;
  let decoderImpl = null;
  let rttMs = null;

  if (first && last && samples.length >= 2) {
    const emitted = delta(first.video, last.video, "jitterBufferEmittedCount");
    const decoded = delta(first.video, last.video, "framesDecoded");
    const assembled = delta(first.video, last.video, "framesAssembledFromMultiplePackets");
    if (emitted > 0) {
      jbDelayMs = round2((delta(first.video, last.video, "jitterBufferDelay") / emitted) * 1000);
      jbTargetDelayMs = round2(
        (delta(first.video, last.video, "jitterBufferTargetDelay") / emitted) * 1000,
      );
      jbMinDelayMs = round2(
        (delta(first.video, last.video, "jitterBufferMinimumDelay") / emitted) * 1000,
      );
    }
    if (decoded > 0) {
      decodeMs = round2((delta(first.video, last.video, "totalDecodeTime") / decoded) * 1000);
      processingDelayMs = round2(
        (delta(first.video, last.video, "totalProcessingDelay") / decoded) * 1000,
      );
    }
    if (assembled > 0) {
      assemblyMs = round2((delta(first.video, last.video, "totalAssemblyTime") / assembled) * 1000);
    }
    packetsReceived = delta(first.video, last.video, "packetsReceived");
    packetsLost = delta(first.video, last.video, "packetsLost");
    framesDecoded = decoded;
    framesDropped = delta(first.video, last.video, "framesDropped");
    nackCount = delta(first.video, last.video, "nackCount");
    pliCount = delta(first.video, last.video, "pliCount");
    decoderImpl = last.video.decoderImplementation;

    const aFirst = samples.find((s) => s.audio)?.audio;
    const aLast = [...samples].reverse().find((s) => s.audio)?.audio;
    const aEmitted = delta(aFirst, aLast, "jitterBufferEmittedCount");
    if (aEmitted > 0) {
      audioJbDelayMs = round2((delta(aFirst, aLast, "jitterBufferDelay") / aEmitted) * 1000);
      audioJbTargetMs = round2(
        (delta(aFirst, aLast, "jitterBufferTargetDelay") / aEmitted) * 1000,
      );
    }

    const rtts = samples
      .map((s) => s.pair?.currentRoundTripTime)
      .filter((x) => typeof x === "number")
      .map((x) => x * 1000);
    if (rtts.length > 0) {
      rttMs = summarize(rtts);
    }
  }

  // Phân rã độ trễ từng frame từ rVFC + mốc gửi ở server.
  const netTransitMs = [];
  const recvToSubmitMs = [];
  const renderDelayMs = [];
  const rvfcProcMs = [];
  const e2eFromSendMs = [];
  const e2eFromPtsMs = [];
  let stripMatched = 0;
  let stripChecked = 0;

  for (const f of v.frames) {
    renderDelayMs.push(f.presentedAtMs - f.submittedAtMs);
    if (f.processingDurationMs !== null) rvfcProcMs.push(f.processingDurationMs);
    if (f.receiveTimeMs !== null) {
      recvToSubmitMs.push(f.submittedAtMs - f.receiveTimeMs);
    }
    const srv = f.rtpTimestamp !== null ? serverFramesByRtp.get(f.rtpTimestamp) : undefined;
    if (srv) {
      if (f.receiveTimeMs !== null) {
        netTransitMs.push(f.receiveTimeMs - srv.sendStartMs);
      }
      e2eFromSendMs.push(f.presentedAtMs - srv.sendStartMs);
      e2eFromPtsMs.push(f.presentedAtMs - srv.ptsWallMs);
      if (f.pictureIndex !== null) {
        stripChecked++;
        if (f.pictureIndex === srv.frameIndex) stripMatched++;
      }
    }
  }

  // Kiểm tra estimatedPlayoutTimestamp (WebRTC stats, epoch NTP 1900 hay Unix? Đo luôn chênh với giờ PTS thật).
  const NTP_EPOCH_MS = 2208988800 * 1000;
  const playoutErrorsVsPts = [];
  const playoutRawSamples = [];
  for (const s of samples) {
    const est = s.video?.estimatedPlayoutTimestamp;
    if (typeof est !== "number" || est <= 0) continue;
    playoutRawSamples.push(est);
    // Chrome trả estimatedPlayoutTimestamp theo epoch NTP (tính từ 1900-01-01) trong ms.
    const estUnixMs = est > NTP_EPOCH_MS ? est - NTP_EPOCH_MS : est;
    // Tìm frame rVFC gần thời điểm getStats() nhất để lấy PTS wall-clock thật của frame đang phát.
    let nearest = null;
    let bestDiff = Infinity;
    for (const f of v.frames) {
      const d = Math.abs(f.presentedAtMs - s.atMs);
      if (d < bestDiff) {
        bestDiff = d;
        nearest = f;
      }
    }
    if (nearest && bestDiff < 150) {
      const srv = serverFramesByRtp.get(nearest.rtpTimestamp);
      if (srv) {
        playoutErrorsVsPts.push(estUnixMs - srv.ptsWallMs);
      }
    }
  }

  // Kiểm tra abs-capture-time qua getSynchronizationSources() (#28 câu hỏi 1) và sai số so với PTS wall-clock.
  const vSyncFlat = v.syncSourceSamples.flatMap((s) => s.video);
  const aSyncFlat = v.syncSourceSamples.flatMap((s) => s.audio);
  const vCapPresent = vSyncFlat.filter((s) => s.captureTimestamp !== null).length;
  const aCapPresent = aSyncFlat.filter((s) => s.captureTimestamp !== null).length;
  const rvfcCapPresent = v.frames.filter((f) => f.captureTime !== null).length;
  const vCapSample = vSyncFlat.find((s) => s.captureTimestamp !== null) ?? null;
  const capErrorsVsPts = [];
  for (const s of vSyncFlat) {
    if (s.captureTimestamp === null) continue;
    const srv = serverFramesByRtp.get(s.rtpTimestamp);
    if (!srv) continue;
    const capUnixMs =
      s.captureTimestamp > NTP_EPOCH_MS ? s.captureTimestamp - NTP_EPOCH_MS : s.captureTimestamp;
    capErrorsVsPts.push(capUnixMs - srv.ptsWallMs);
  }

  // Kiểm tra sự mất callback rVFC (như #19).
  let missedCallbacks = 0;
  for (let i = 1; i < v.frames.length; i++) {
    const step = v.frames[i].presentedFrames - v.frames[i - 1].presentedFrames;
    if (step > 1) missedCallbacks += step - 1;
  }

  const srvPeer = serverPeerStats[v.viewerId] ?? null;

  return {
    viewerId: v.viewerId,
    profile: v.profile,
    framesCollected: v.frames.length,
    missedCallbacks,
    stripVerification: {
      checked: stripChecked,
      matched: stripMatched,
      matchRatePct: stripChecked > 0 ? round2((stripMatched / stripChecked) * 100) : null,
    },
    decoderImpl,
    rttMs,
    netTransitMs: summarize(netTransitMs),
    recvToSubmitMs: summarize(recvToSubmitMs),
    renderDelayMs: summarize(renderDelayMs),
    rvfcProcessingMs: summarize(rvfcProcMs),
    e2eFromSendMs: summarize(e2eFromSendMs),
    e2eFromPtsMs: summarize(e2eFromPtsMs),
    statsAvgMs: {
      videoJbDelayMs: jbDelayMs,
      videoJbTargetDelayMs: jbTargetDelayMs,
      videoJbMinDelayMs: jbMinDelayMs,
      videoDecodeMs: decodeMs,
      videoProcessingDelayMs: processingDelayMs,
      videoAssemblyMs: assemblyMs,
      audioJbDelayMs,
      audioJbTargetMs,
    },
    lossAndRecovery: {
      browserPacketsReceived: packetsReceived,
      browserPacketsLost: packetsLost,
      browserFramesDecoded: framesDecoded,
      browserFramesDropped: framesDropped,
      browserNackCount: nackCount,
      browserPliCount: pliCount,
      serverNetem: srvPeer?.netem ?? null,
      serverRtcp: srvPeer?.rtcp ?? null,
    },
    estimatedPlayout: {
      sampleCount: playoutRawSamples.length,
      epochDetected:
        playoutRawSamples.length > 0
          ? playoutRawSamples[0] > NTP_EPOCH_MS
            ? "ntp-1900-ms"
            : "unix-1970-ms"
          : "none",
      errorVsPtsWallMs: summarize(playoutErrorsVsPts),
      absErrorVsPtsWallMs: summarizeAbs(playoutErrorsVsPts),
    },
    absCaptureTime: {
      videoSyncSourceSamples: vSyncFlat.length,
      videoCaptureTimestampCount: vCapPresent,
      audioSyncSourceSamples: aSyncFlat.length,
      audioCaptureTimestampCount: aCapPresent,
      rvfcCaptureTimeCount: rvfcCapPresent,
      errorVsPtsWallMs: summarize(capErrorsVsPts),
      sample: vCapSample,
    },
    negotiation: v.negotiation,
  };
}

// Số đo riêng của #5: audio E2E, lệch hình–tiếng, méo tiếng do NetEq co giãn, đứng hình, quá trình hội tụ.
function analyzePlayout(v, controlLog) {
  const NTP_EPOCH_MS = 2208988800 * 1000;
  const samples = v.statsSamples.filter((s) => s.video && s.audio);
  const audioE2e = samples
    .filter((s) => s.audio.estimatedPlayoutTimestamp)
    .map((s) => ({
      atMs: s.atMs,
      e2eMs: s.audio.timestamp - (s.audio.estimatedPlayoutTimestamp - NTP_EPOCH_MS),
    }));
  const videoE2eAt = (atMs) => {
    const near = v.frames.filter((f) => Math.abs(f.presentedAtMs - atMs) < 250);
    if (near.length === 0) return null;
    return near.reduce((s, f) => s + f.e2eMs, 0) / near.length;
  };
  const avOffset = audioE2e
    .map((a) => ({ a: a.e2eMs, v: videoE2eAt(a.atMs) }))
    .filter((x) => x.v !== null)
    .map((x) => x.a - x.v);
  const a0 = samples[0]?.audio;
  const a1 = samples.at(-1)?.audio;
  const v0 = samples[0]?.video;
  const v1 = samples.at(-1)?.video;
  const pct = (key) =>
    a0 && a1 && a1.totalSamplesReceived > a0.totalSamplesReceived
      ? round2(((a1[key] - a0[key]) / (a1.totalSamplesReceived - a0.totalSamplesReceived)) * 100)
      : null;
  const log = controlLog ?? [];
  const settledFrom = log.findLastIndex(
    (e) => e.atMs < startAtMs && e.video && e.roomTargetMs > 0 && Math.abs(e.roomTargetMs - e.video.e2eMs) > 20,
  );
  return {
    viewerId: v.viewerId,
    profile: v.profile,
    audioE2e,
    audioE2eMs: summarize(audioE2e.map((a) => a.e2eMs)),
    audioMinusVideoMs: summarize(avOffset),
    audioDeceleratedPct: pct("insertedSamplesForDeceleration"),
    audioAcceleratedPct: pct("removedSamplesForAcceleration"),
    audioConcealedPct: pct("concealedSamples"),
    freezeCount: v0 && v1 ? v1.freezeCount - v0.freezeCount : null,
    freezeSeconds: v0 && v1 ? round2(v1.totalFreezesDuration - v0.totalFreezesDuration) : null,
    lastRoomTargetMs: round2(log.at(-1)?.roomTargetMs),
    lastVideoRequestMs: round2(log.at(-1)?.videoMs),
    convergedAfterMs: log.length > 0 && log[settledFrom + 1] ? round2(log[settledFrom + 1].atMs - log[0].atMs) : null,
  };
}

// Skew âm thanh: cặp xấu nhất trong mỗi nhịp getStats 500 ms.
function audioSkewWorst(playouts) {
  const buckets = new Map();
  for (const p of playouts) {
    for (const a of p.audioE2e) {
      const w = Math.floor((a.atMs - startAtMs) / SKEW_WINDOW_MS);
      buckets.set(w, [...(buckets.get(w) ?? []), a.e2eMs]);
    }
  }
  return summarize(
    [...buckets.values()].filter((l) => l.length >= 2).map((l) => Math.max(...l) - Math.min(...l)),
  );
}

function computeFanoutSpread(peerWrites) {
  const byRtp = new Map();
  for (const writes of Object.values(peerWrites)) {
    for (const w of writes) {
      let arr = byRtp.get(w.rtp);
      if (!arr) {
        arr = [];
        byRtp.set(w.rtp, arr);
      }
      arr.push(w.lastWriteMs);
    }
  }
  const spreads = [];
  for (const times of byRtp.values()) {
    if (times.length >= 2) {
      spreads.push(Math.max(...times) - Math.min(...times));
    }
  }
  return summarize(spreads);
}

// Mở cả 5 tab với cùng mốc startAtMs để mọi tab đo đúng cùng một đoạn cửa sổ 20 s.
const startAtMs = Date.now() + (warmupS + 4) * 1000;
const sessions = [];
try {
  for (let i = 0; i < profiles.length; i++) {
    const q = new URLSearchParams({
      viewer: `v${i}`,
      profile: profiles[i],
      auto: "1",
      warmupS: String(warmupS),
      measureS: String(measureS),
      startAtMs: String(startAtMs),
    });
    const url = `${base}/?${q.toString()}${extraQuery ? `&${extraQuery}` : ""}`;
    sessions.push(await launchTab(url, i));
  }

  for (const ev of events) {
    setTimeout(
      () =>
        fetch(base + ev.path, { method: "POST" }).then((r) => {
          if (!r.ok) console.error(`sự kiện ${ev.path} lỗi HTTP ${r.status}`);
        }),
      startAtMs + ev.atS * 1000 - Date.now(),
    );
  }

  const results = await Promise.all(sessions.map((s) => s.waitResult()));
  const controlLog = await (await fetch(`${base}/control-log`)).json();
  const serverData = await (
    await fetch(`${base}/server-frames?sinceMs=${startAtMs - 5000}`)
  ).json();

  if (process.env.RAW_OUT) {
    await writeFile(process.env.RAW_OUT, JSON.stringify({ startAtMs, events, results, serverData, controlLog }));
  }

  const errors = results.filter((r) => r.error);
  if (errors.length > 0) {
    throw new Error("tab báo lỗi: " + JSON.stringify(errors));
  }

  const serverFramesByRtp = new Map(serverData.frames.map((f) => [f.rtp, f]));
  const viewerReports = results.map((v) =>
    analyzeViewerStats(v, serverFramesByRtp, serverData.peerStats ?? {}),
  );

  for (const v of results) {
    for (const f of v.frames) f.e2eMs = f.presentedAtMs - (serverFramesByRtp.get(f.rtpTimestamp)?.ptsWallMs ?? NaN);
  }
  const playout = results.map((v) => analyzePlayout(v, controlLog[v.viewerId]));
  const audioSkew = audioSkewWorst(playout);

  // Tính Skew theo cặp (10 cặp cho 5 Viewer) bằng cả 3 góc nhìn của #19:
  // 1) Khớp từng frame theo rtpTimestamp (phương án A)
  // 2) Cửa sổ 500 ms trên cặp xấu nhất (chuẩn #19/#20/#4)
  // 3) Lấy mẫu thưa 10 Hz + nội suy (phương án B)
  const pairMatched = {};
  const allMatchedAbs = [];
  const allSparseAbs = [];
  const windowWorst = new Map();
  const windowSparseWorst = new Map();

  // Phân rã nguồn lệch giữa cặp xấu nhất (hoặc mọi cặp): chênh receiveTime vs chênh recv→submit vs chênh render.
  const pairDecomp = {};

  for (let i = 0; i < results.length; i++) {
    for (let j = i + 1; j < results.length; j++) {
      const a = results[i];
      const b = results[j];
      const key = `${a.viewerId}-${b.viewerId}`;
      const matched = matchedFrameSkew(a.frames, b.frames);
      pairMatched[key] = {
        profiles: `${a.profile} vs ${b.profile}`,
        signed: summarize(matched.map((x) => x.skewMs)),
        abs: summarizeAbs(matched.map((x) => x.skewMs)),
      };
      const buckets = new Map();
      for (const m of matched) {
        allMatchedAbs.push(Math.abs(m.skewMs));
        const w = Math.floor((m.atMs - startAtMs) / SKEW_WINDOW_MS);
        const list = buckets.get(w) ?? [];
        list.push(m.skewMs);
        buckets.set(w, list);
      }
      for (const [w, list] of buckets) {
        if (list.length < 3) continue; // MinSamplesPerPairWindow theo #20
        const meanAbs = Math.abs(list.reduce((s, v) => s + v, 0) / list.length);
        windowWorst.set(w, Math.max(windowWorst.get(w) ?? 0, meanAbs));
      }

      const sparse = interpolatedSkew(a.frames, b.frames);
      const sparseBuckets = new Map();
      for (const s of sparse) {
        allSparseAbs.push(Math.abs(s.skewMs));
        const w = Math.floor((s.atMs - startAtMs) / SKEW_WINDOW_MS);
        const list = sparseBuckets.get(w) ?? [];
        list.push(s.skewMs);
        sparseBuckets.set(w, list);
      }
      for (const [w, list] of sparseBuckets) {
        if (list.length < 3) continue;
        const meanAbs = Math.abs(list.reduce((s, v) => s + v, 0) / list.length);
        windowSparseWorst.set(w, Math.max(windowSparseWorst.get(w) ?? 0, meanAbs));
      }

      // Phân rã theo từng frame khớp giữa a và b:
      // Δdisplay = ΔreceiveTime (mạng + đóng gói) + Δ(submitted - receive) (jitter buffer + decode) + Δ(display - submitted) (render/vsync)
      const aByRtp = new Map(a.frames.map((f) => [f.rtpTimestamp, f]));
      const dNet = [];
      const dJbDecode = [];
      const dRender = [];
      for (const fb of b.frames) {
        const fa = aByRtp.get(fb.rtpTimestamp);
        if (!fa) continue;
        if (fa.receiveTimeMs !== null && fb.receiveTimeMs !== null) {
          dNet.push(fb.receiveTimeMs - fa.receiveTimeMs);
          dJbDecode.push(
            (fb.submittedAtMs - fb.receiveTimeMs) - (fa.submittedAtMs - fa.receiveTimeMs),
          );
        }
        dRender.push(
          (fb.presentedAtMs - fb.submittedAtMs) - (fa.presentedAtMs - fa.submittedAtMs),
        );
      }
      pairDecomp[key] = {
        netDeltaMs: summarize(dNet),
        jbDecodeDeltaMs: summarize(dJbDecode),
        renderDeltaMs: summarize(dRender),
      };
    }
  }

  // Thống kê kích thước keyframe và delta frame để đánh giá burst (#28 Q3).
  const kfPkts = serverData.frames.filter((f) => f.keyframe).map((f) => f.packets);
  const deltaPkts = serverData.frames.filter((f) => !f.keyframe).map((f) => f.packets);

  const output = {
    profiles,
    measureS,
    warmupS,
    extraQuery,
    events,
    mode: headless ? "headless" : "headed",
    userAgent: results[0]?.userAgent ?? null,
    serverFanoutSpreadMs: computeFanoutSpread(serverData.peerWrites ?? {}),
    framePackets: {
      keyframe: summarize(kfPkts),
      delta: summarize(deltaPkts),
    },
    skew: {
      worstPairWindow500ms: summarize([...windowWorst.values()]),
      worstPairSparseWindow500ms: summarize([...windowSparseWorst.values()]),
      allPairsMatchedFrameAbsMs: summarize(allMatchedAbs),
      allPairsSparseAbsMs: summarize(allSparseAbs),
      pairs: pairMatched,
    },
    playout: {
      audioWorstPairMs: audioSkew,
      viewers: playout.map(({ audioE2e: _drop, ...rest }) => rest),
      windowWorstTimeline: [...windowWorst.entries()].sort((a, b) => a[0] - b[0]).map(([w, ms]) => [w / 2, round2(ms)]),
    },
    decompositionByPair: pairDecomp,
    viewers: viewerReports,
  };

  console.log(JSON.stringify(output, null, 2));
} finally {
  await Promise.all(sessions.map((s) => s.close()));
}
