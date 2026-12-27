// Orchestrator đo YouTube IFrame API & chạy prototype 2–5 tab đồng bộ trên Chrome và Edge thật (Windows).
// Dùng: node docs/research/scripts/youtube-lab.mjs --outdir <dir> [--browser chrome|edge|both|mixed] [--suite probe|sync|all] [--viewers 5] [--repeats 3] [--verify]

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const psHelperPath = join(root, "docs/research/scripts/win-window.ps1");

function parseArgs(argv) {
  const get = (flag, fallback) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
  };
  return {
    outdir: resolve(get("--outdir", join(root, "docs/research/scripts/out-youtube"))),
    browser: get("--browser", "both"),
    suite: get("--suite", "all"),
    policy: get("--policy", "all"),
    viewers: Math.max(2, Math.min(5, Number(get("--viewers", "5")))),
    repeats: Math.max(1, Number(get("--repeats", "3"))),
    video: get("--video", "M7lc1UVf-VE"),
    blockedVideos: get("--blocked-videos", "kJQP7kiw5Fk,9bZkp7q19f0,OPf0YbXqDm0").split(","),
    verify: argv.includes("--verify"),
    vitePort: Number(get("--vite-port", "5198")),
    labPort: Number(get("--lab-port", "5202")),
  };
}

const args = parseArgs(process.argv.slice(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PROFILES = {
  loopback: { goMs: 0, backMs: 0, jitterMs: 0 },
  lan: { goMs: 1, backMs: 1, jitterMs: 1 },
  wan: { goMs: 20, backMs: 20, jitterMs: 5 },
  "wan-asym": { goMs: 40, backMs: 10, jitterMs: 5 },
  slow4g: { goMs: 75, backMs: 75, jitterMs: 30 },
};

function sampleOneWayDelay(meanJitterMs) {
  if (meanJitterMs <= 0) return 0;
  return -meanJitterMs * Math.log(1 - Math.random() * 0.999);
}

function summarize(values) {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return { count: 0, min: null, p50: null, p95: null, p99: null, max: null, mean: null };
  const at = (p) => nums[Math.min(nums.length - 1, Math.round((p / 100) * (nums.length - 1)))];
  const mean = nums.reduce((s, x) => s + x, 0) / nums.length;
  return {
    count: nums.length,
    min: Number(nums[0].toFixed(2)),
    p50: Number(at(50).toFixed(2)),
    p95: Number(at(95).toFixed(2)),
    p99: Number(at(99).toFixed(2)),
    max: Number(nums[nums.length - 1].toFixed(2)),
    mean: Number(mean.toFixed(2)),
  };
}

function medianOf(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function resolveBrowserPath(name) {
  if (name === "chrome") {
    if (process.env.BEKO_CHROME) return process.env.BEKO_CHROME;
    const candidates = [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ];
    return candidates.find((p) => existsSync(p)) ?? "chrome";
  }
  if (process.env.BEKO_EDGE) return process.env.BEKO_EDGE;
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  return candidates.find((p) => existsSync(p)) ?? "msedge";
}

// --- RFC 6455 WebSocket + Clock/Hub Server ---
function encodeWsText(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsPong(payload) {
  const header = Buffer.from([0x8a, payload.length]);
  return Buffer.concat([header, payload]);
}

function attachWsDecoder(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;
      const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(buf.subarray(offset, offset + len));
      if (maskKey) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i % 4];
      }
      buf = buf.subarray(offset + len);
      if (opcode === 0x08) {
        socket.end();
        onClose();
        return;
      }
      if (opcode === 0x09) {
        socket.write(encodeWsPong(payload));
        continue;
      }
      if (opcode === 0x01) {
        onMessage(payload.toString("utf8"));
      }
    }
  });
  socket.on("close", onClose);
  socket.on("error", onClose);
}

class YouTubeLabHub {
  constructor(port) {
    this.port = port;
    this.clients = new Map();
    this.clientProfiles = new Map();
    this.pending = new Map();
    this.seq = 0;
  }

  setProfile(role, profileName) {
    this.clientProfiles.set(role, PROFILES[profileName] ?? PROFILES.loopback);
  }

  async start() {
    this.server = createServer((req, res) => {
      res.writeHead(200);
      res.end("ok");
    });

    this.server.on("upgrade", (req, socket) => {
      socket.setTimeout(0);
      socket.setNoDelay(true);
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
      const role = url.searchParams.get("role") ?? "unknown";
      const profileName = url.searchParams.get("profile") ?? "loopback";
      this.setProfile(role, profileName);
      const key = req.headers["sec-websocket-key"];
      const accept = createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      if (role !== "dummy") {
        this.clients.set(role, socket);
      }
      attachWsDecoder(
        socket,
        (text) => {
          const msg = JSON.parse(text);
          if (msg.cmd === "clockPing" && msg.pingId) {
            const prof = this.clientProfiles.get(role) ?? PROFILES.loopback;
            const goDelay = prof.goMs + sampleOneWayDelay(prof.jitterMs);
            const backDelay = prof.backMs + sampleOneWayDelay(prof.jitterMs);
            setTimeout(() => {
              const serverReceiveMs = Date.now();
              const serverSendMs = Date.now();
              setTimeout(() => {
                if (!socket.destroyed) {
                  socket.write(
                    encodeWsText(
                      JSON.stringify({
                        cmd: "clockPong",
                        pingId: msg.pingId,
                        pong: { clientSendMs: msg.clientSendMs, serverReceiveMs, serverSendMs },
                      }),
                    ),
                  );
                }
              }, backDelay);
            }, goDelay);
            return;
          }
          if (msg.id && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.ok) p.resolve(msg.data);
            else p.reject(new Error(String(msg.data)));
          }
        },
        () => {
          if (this.clients.get(role) === socket) {
            this.clients.delete(role);
          }
        },
      );
    });

    await new Promise((resolve) => this.server.listen(this.port, "127.0.0.1", resolve));
  }

  async waitForRole(role, timeoutMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.clients.has(role)) return;
      await sleep(80);
    }
    throw new Error(`Timeout waiting for WS role: ${role}`);
  }

  rpc(role, cmd, payload = {}, timeoutMs = 60000) {
    const sock = this.clients.get(role);
    if (!sock) throw new Error(`No WS client for role: ${role}`);
    const id = `r${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout ${role}.${cmd}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      sock.write(encodeWsText(JSON.stringify({ id, cmd, payload })));
    });
  }

  sendDelayedCommand(role, command) {
    const prof = this.clientProfiles.get(role) ?? PROFILES.loopback;
    const delay = prof.backMs + sampleOneWayDelay(prof.jitterMs);
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        this.rpc(role, "viewer.command", { command }).then(resolve, reject);
      }, delay);
    });
  }

  close() {
    for (const sock of this.clients.values()) sock.destroy();
    this.clients.clear();
    this.server?.close();
  }
}

class WinHelper {
  constructor() {
    this.queue = [];
    this.current = null;
    this.readyPromise = new Promise((resolve) => {
      this.proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psHelperPath], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let buf = "";
      this.proc.stdout.on("data", (d) => {
        buf += d.toString("utf8");
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          if (line === "READY") {
            resolve();
            continue;
          }
          if (this.current) {
            const c = this.current;
            this.current = null;
            if (line.startsWith("OK")) c.resolve(line.slice(2).trim());
            else c.reject(new Error(line));
            this.pump();
          }
        }
      });
    });
  }

  async init() {
    await this.readyPromise;
  }

  cmd(line) {
    return new Promise((resolve, reject) => {
      this.queue.push({ line, resolve, reject });
      this.pump();
    });
  }

  pump() {
    if (this.current || this.queue.length === 0) return;
    this.current = this.queue.shift();
    this.proc.stdin.write(`${this.current.line}\n`);
  }

  async findWindow(pid, exeName, token) {
    for (let i = 0; i < 40; i++) {
      const out = await this.cmd(`FIND ${pid} ${token}`);
      if (Number(out) > 0) return Number(out);
      const out2 = await this.cmd(`FIND_EXE ${exeName} ${token}`);
      if (Number(out2) > 0) return Number(out2);
      await sleep(150);
    }
    throw new Error(`Window not found pid=${pid} exe=${exeName} token=${token}`);
  }

  async close() {
    try {
      await this.cmd("QUIT");
    } catch {
      // ignore
    }
    this.proc.kill();
  }
}

async function startVite(port, outdir) {
  const log = [];
  const proc = spawn("node", ["node_modules/vite/bin/vite.js", "--port", String(port), "--strictPort"], {
    cwd: join(root, "web"),
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (d) => log.push(d.toString()));
  proc.stderr.on("data", (d) => log.push(d.toString()));
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/lab/youtube.html`);
      if (r.ok) return proc;
    } catch {
      await sleep(150);
    }
  }
  await writeFile(join(outdir, "vite-error.log"), log.join(""));
  throw new Error("Vite failed to start");
}

function spawnBrowser(browserPath, profileDir, urls, pos, size, extraArgs = []) {
  const urlList = Array.isArray(urls) ? urls : [urls];
  return spawn(
    browserPath,
    [
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--disable-popup-blocking",
      `--window-position=${pos}`,
      `--window-size=${size}`,
      ...extraArgs,
      ...urlList,
    ],
    { stdio: "ignore" },
  );
}

// Nội suy position của Viewer tại thời điểm tMs (dùng cho mẫu getCurrentTime thưa ở 10 Hz giữa 2-5 Viewer).
function interpolatePosAt(samples, tMs) {
  if (samples.length === 0) return null;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].serverMs <= tMs) lo = mid + 1;
    else hi = mid;
  }
  const i = lo;
  if (i === 0 || i >= samples.length) return null;
  const a = samples[i - 1];
  const b = samples[i];
  const dt = b.serverMs - a.serverMs;
  if (dt <= 0 || dt > 1200) return null;
  if (a.state !== 1 || b.state !== 1) return null;
  if (b.positionMs < a.positionMs - 100 || b.positionMs - a.positionMs > dt * 2.5 + 250) return null;
  const frac = (tMs - a.serverMs) / dt;
  return a.positionMs + frac * (b.positionMs - a.positionMs);
}

function analyzeMultiViewerRun(viewerResults, events, windowMs = 500) {
  const minServerMs = Math.min(...viewerResults.flatMap((r) => r.samples.map((s) => s.serverMs)));
  const maxServerMs = Math.max(...viewerResults.flatMap((r) => r.samples.map((s) => s.serverMs)));

  const stepOffsets = Array.from({ length: Math.max(1, Math.floor(windowMs / 100)) }, (_, k) => k * 100 + 50);
  const windowStats = [];
  for (let start = Math.floor(minServerMs / 100) * 100; start + windowMs <= maxServerMs; start += windowMs) {
    const midPoints = stepOffsets.map((o) => start + o);
    const pairMeans = [];
    for (let a = 0; a < viewerResults.length; a++) {
      for (let b = a + 1; b < viewerResults.length; b++) {
        const diffs = [];
        for (const t of midPoints) {
          const pa = interpolatePosAt(viewerResults[a].samples, t);
          const pb = interpolatePosAt(viewerResults[b].samples, t);
          if (pa !== null && pb !== null) {
            diffs.push(Math.abs(pb - pa));
          }
        }
        if (diffs.length >= 3) {
          pairMeans.push(diffs.reduce((s, x) => s + x, 0) / diffs.length);
        }
      }
    }
    if (pairMeans.length > 0) {
      windowStats.push({
        startMs: start,
        relS: Number(((start - events.tPlayServerMs) / 1000).toFixed(2)),
        worstPairMeanMs: Number(Math.max(...pairMeans).toFixed(2)),
        pairCount: pairMeans.length,
      });
    }
  }

  // "Ổn định": sau mốc play/command/stall/lateJoin ít nhất 5000 ms (trừ vùng pause)
  const steadyWindows = windowStats.filter((w) => {
    const t = w.startMs;
    if (t < events.tPlayServerMs + 5000) return false;
    if (events.tPauseServerMs && t >= events.tPauseServerMs - 500 && t <= events.tResumeServerMs + 5000) return false;
    if (events.tStallServerMs && t >= events.tStallServerMs - 500 && t <= events.tStallServerMs + 5500) return false;
    if (events.tSeekServerMs && t >= events.tSeekServerMs - 500 && t <= events.tSeekServerMs + 5000) return false;
    if (events.tLateJoinServerMs && t >= events.tLateJoinServerMs - 500 && t <= events.tLateJoinServerMs + 5000) return false;
    return true;
  });

  const consecutiveNeeded = Math.max(1, Math.round(2000 / windowMs));
  const recoveryAfter = (startAtMs, maxScanMs = 15000, thresholdMs = 150) => {
    if (!startAtMs) return null;
    const after = windowStats.filter((w) => w.startMs >= startAtMs && w.startMs <= startAtMs + maxScanMs);
    for (let i = 0; i < after.length; i++) {
      // Cần 2 s liên tiếp dưới thresholdMs
      const slice = after.slice(i, i + consecutiveNeeded);
      if (slice.length === consecutiveNeeded && slice.every((x) => x.worstPairMeanMs <= thresholdMs)) {
        return Number(((after[i].startMs - startAtMs) / 1000).toFixed(2));
      }
    }
    return null;
  };

  const totalSeeks = viewerResults.reduce(
    (s, r) => s + r.interventions.filter((i) => i.kind === "seek").length,
    0,
  );
  const totalRates = viewerResults.reduce(
    (s, r) => s + r.interventions.filter((i) => i.kind === "rate").length,
    0,
  );

  return {
    windowMs,
    steadyWindowCount: steadyWindows.length,
    steadyWorstPairSkewMs: summarize(steadyWindows.map((w) => w.worstPairMeanMs)),
    allPlayingWindowCount: windowStats.length,
    allWorstPairSkewMs: summarize(windowStats.map((w) => w.worstPairMeanMs)),
    recoveryUnder150MsSec: {
      afterPlay: recoveryAfter(events.tPlayServerMs),
      afterStall: recoveryAfter(events.tStallServerMs),
      afterSeek: recoveryAfter(events.tSeekServerMs),
      afterResume: recoveryAfter(events.tResumeServerMs),
      afterLateJoin: recoveryAfter(events.tLateJoinServerMs),
    },
    recoveryUnder250MsSec: {
      afterPlay: recoveryAfter(events.tPlayServerMs, 15000, 250),
      afterStall: recoveryAfter(events.tStallServerMs, 15000, 250),
      afterSeek: recoveryAfter(events.tSeekServerMs, 15000, 250),
      afterResume: recoveryAfter(events.tResumeServerMs, 15000, 250),
      afterLateJoin: recoveryAfter(events.tLateJoinServerMs, 15000, 250),
    },
    interventions: { totalSeeks, totalRateChanges: totalRates },
    clockOffsetsMs: viewerResults.map((r) => ({ role: r.role, inject: r.injectMs, estimated: r.finalOffsetMs })),
  };
}

async function runProbeSuite(browserName) {
  const browserPath = resolveBrowserPath(browserName);
  const exeName = browserName === "chrome" ? "chrome.exe" : "msedge.exe";
  const profileDir = await mkdtemp(join(tmpdir(), `beko-yt-probe-${browserName}-`));
  const token = `${browserName}-${Date.now()}`;
  const lab = new YouTubeLabHub(args.labPort);
  const win = new WinHelper();
  await lab.start();
  await win.init();

  const urlMain = `http://127.0.0.1:${args.vitePort}/lab/youtube.html?role=probe&ws=${encodeURIComponent(`ws://127.0.0.1:${args.labPort}/?role=probe`)}&video=${encodeURIComponent(args.video)}&token=${token}`;
  const urlBg = `http://127.0.0.1:${args.vitePort}/lab/youtube.html?role=dummy&token=${token}`;

  const proc = spawnBrowser(browserPath, profileDir, [urlMain, urlBg], "20,20", "1040,680");
  try {
    await lab.waitForRole("probe");
    const hwnd = await win.findWindow(proc.pid, exeName, `BekoYTLab-probe-${token}`);
    await win.cmd(`FOCUS ${hwnd}`);
    await win.cmd(`CTRL_KEY ${hwnd} 49`); // về tab 1
    await sleep(300);

    const init = await lab.rpc("probe", "probe.init", { videoId: args.video });
    const quality = await lab.rpc("probe", "probe.quality");
    const currentTime = await lab.rpc("probe", "probe.currentTime", { durationMs: 12_000 });
    const seeks = await lab.rpc("probe", "probe.seeks", {}, 90_000);
    const rates = await lab.rpc(
      "probe",
      "probe.rates",
      {
        testRates: [1, 1.02, 1.04, 1.049, 1.05, 1.09, 1.1, 1.125, 1.15, 1.2, 1.25, 1.5, 0.99, 0.98, 0.96, 0.95, 0.91, 0.85, 0.75],
        slopeRates: [1, 1.05, 1.1, 1.25, 0.95, 0.75],
      },
      120_000,
    );
    const errors = await lab.rpc("probe", "probe.errors", { blockedCandidates: args.blockedVideos }, 60_000);

    // Kiểm tra hidden tab với YouTube đang phát (1: muted=true vs 2: unMute=true, browser --mute-audio giữ yên loa)
    await lab.rpc("probe", "probe.prepareHidden", { mute: true });
    const mutedBefore = await lab.rpc("probe", "probe.snapshot");
    await win.cmd(`CTRL_KEY ${hwnd} 50`);
    await sleep(3500);
    const mutedHidden = await lab.rpc("probe", "probe.snapshot");
    await win.cmd(`CTRL_KEY ${hwnd} 49`);
    await sleep(400);
    const mutedAfter = await lab.rpc("probe", "probe.snapshot");

    await lab.rpc("probe", "probe.prepareHidden", { mute: false });
    const unmutedBefore = await lab.rpc("probe", "probe.snapshot");
    await win.cmd(`CTRL_KEY ${hwnd} 50`);
    await sleep(3500);
    const unmutedHidden = await lab.rpc("probe", "probe.snapshot");
    await win.cmd(`CTRL_KEY ${hwnd} 49`);
    await sleep(400);
    const unmutedAfter = await lab.rpc("probe", "probe.snapshot");

    return {
      browser: browserName,
      measuredAt: new Date().toISOString(),
      init,
      quality,
      currentTime,
      seeks,
      rates,
      errors,
      hiddenTabCheck: {
        muted: {
          before: mutedBefore,
          whileHidden: mutedHidden,
          afterReturn: mutedAfter,
          advanceWhileHiddenMs: Number((mutedHidden.currentTimeMs - mutedBefore.currentTimeMs).toFixed(1)),
          elapsedPerfMs: Number((mutedHidden.perfMs - mutedBefore.perfMs).toFixed(1)),
        },
        unmuted: {
          before: unmutedBefore,
          whileHidden: unmutedHidden,
          afterReturn: unmutedAfter,
          advanceWhileHiddenMs: Number((unmutedHidden.currentTimeMs - unmutedBefore.currentTimeMs).toFixed(1)),
          elapsedPerfMs: Number((unmutedHidden.perfMs - unmutedBefore.perfMs).toFixed(1)),
        },
      },
    };
  } finally {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    await win.close();
    lab.close();
    await sleep(350);
    await rm(profileDir, { recursive: true, force: true });
  }
}

async function runSyncTrial(browserMode, policy, viewerCount, repeatIdx) {
  const lab = new YouTubeLabHub(args.labPort);
  await lab.start();
  const baseViewerConfigs = [
    { id: "v0", profile: "loopback", injectMs: 0, browser: "chrome" },
    { id: "v1", profile: "lan", injectMs: 12_345.6, browser: "chrome" },
    { id: "v2", profile: "wan", injectMs: -52_000.3, browser: "chrome" },
    { id: "v3", profile: "wan-asym", injectMs: 7_777.7, browser: "edge" },
    { id: "v4", profile: "slow4g", injectMs: -1_000, browser: "edge", lateJoin: true },
  ].slice(0, viewerCount);

  const viewers = baseViewerConfigs.map((v, idx) => ({
    ...v,
    browser: browserMode === "mixed" ? v.browser : browserMode,
    lateJoin: viewerCount >= 4 && v.lateJoin === true,
    pos: idx < 3 ? `${idx * 490},0` : `${(idx - 3) * 490},390`,
    size: "485,375",
  }));

  const initialViewers = viewers.filter((v) => !v.lateJoin);
  const lateJoinViewers = viewers.filter((v) => v.lateJoin);
  const launched = [];

  const launchOne = async (v) => {
    const profileDir = await mkdtemp(join(tmpdir(), `beko-yt-${v.id}-`));
    const url = `http://127.0.0.1:${args.vitePort}/lab/youtube.html?${new URLSearchParams({
      role: v.id,
      ws: `ws://127.0.0.1:${args.labPort}/?role=${v.id}&profile=${v.profile}`,
      video: args.video,
      injectMs: String(v.injectMs),
      policy,
    })}`;
    const proc = spawnBrowser(resolveBrowserPath(v.browser), profileDir, url, v.pos, v.size);
    launched.push({ proc, profileDir, v });
    await lab.waitForRole(v.id);
    return lab.rpc(v.id, "viewer.init", {
      videoId: args.video,
      config: {
        policy,
        seekThresholdMs: policy === "coarse_rate_seek" ? 1000 : 250,
        rateThresholdMs: policy === "coarse_rate_seek" ? 300 : 35,
        deadZoneMs: policy === "coarse_rate_seek" ? 30 : 15,
        errorWindowMs: 500,
        cooldownMs: 3500,
        initialLeadMs: 110,
      },
    });
  };

  try {
    await Promise.all(initialViewers.map(launchOne));

    // Kịch bản đồng bộ ~42 s: play@10s -> lateJoin (+9s) -> stall v2 (+15s) -> seek@95s (+24s) -> pause (+33s) -> resume (+36s) -> end (+44s)
    const tPlayServerMs = Date.now() + 2500;
    const playCmd = {
      kind: "play",
      anchor: { positionMs: 10_000, atServerMs: tPlayServerMs, playing: true },
      issuedBy: "host",
      seq: 1,
      leadMs: 800,
    };
    await Promise.all(initialViewers.map((v) => lab.sendDelayedCommand(v.id, playCmd)));
    await sleep(Math.max(100, tPlayServerMs - Date.now()));

    let tLateJoinServerMs = null;
    await sleep(8000);
    if (lateJoinViewers.length > 0) {
      const joinedTimes = await Promise.all(
        lateJoinViewers.map(async (v) => {
          await launchOne(v);
          const res = await lab.rpc(v.id, "viewer.lateJoin", { anchor: playCmd.anchor });
          return res?.joinedAtServerMs ?? Date.now();
        }),
      );
      tLateJoinServerMs = Math.max(...joinedTimes);
    }

    // Chờ tới ~15 s sau play để gây stall 700 ms trên v1 (hoặc v2 nếu có)
    const waitStall = Math.max(200, tPlayServerMs + 15_000 - Date.now());
    await sleep(waitStall);
    const stallTarget = initialViewers[Math.min(1, initialViewers.length - 1)];
    const tStallServerMs = Date.now();
    await lab.rpc(stallTarget.id, "viewer.stall", { pauseMs: 700 });

    // Seek tới 95 s lúc +24 s
    await sleep(Math.max(200, tPlayServerMs + 24_000 - Date.now()));
    const tSeekServerMs = Date.now() + 1800;
    const seekCmd = {
      kind: "seek",
      anchor: { positionMs: 95_000, atServerMs: tSeekServerMs, playing: true },
      issuedBy: "host",
      seq: 2,
      leadMs: 800,
    };
    await Promise.all(viewers.map((v) => lab.sendDelayedCommand(v.id, seekCmd)));
    await sleep(Math.max(200, tSeekServerMs - Date.now()));

    // Pause lúc +33 s, resume lúc +36 s
    await sleep(Math.max(200, tPlayServerMs + 33_000 - Date.now()));
    const tPauseServerMs = Date.now() + 1200;
    const pausePosMs = 95_000 + (tPauseServerMs - tSeekServerMs);
    const pauseCmd = {
      kind: "pause",
      anchor: { positionMs: pausePosMs, atServerMs: tPauseServerMs, playing: false },
      issuedBy: "host",
      seq: 3,
      leadMs: 800,
    };
    await Promise.all(viewers.map((v) => lab.sendDelayedCommand(v.id, pauseCmd)));
    await sleep(Math.max(200, tPauseServerMs - Date.now() + 2600));

    const tResumeServerMs = Date.now() + 1200;
    const resumeCmd = {
      kind: "play",
      anchor: { positionMs: pausePosMs, atServerMs: tResumeServerMs, playing: true },
      issuedBy: "host",
      seq: 4,
      leadMs: 800,
    };
    await Promise.all(viewers.map((v) => lab.sendDelayedCommand(v.id, resumeCmd)));
    await sleep(Math.max(200, tResumeServerMs - Date.now() + 8000));

    const viewerResults = await Promise.all(viewers.map((v) => lab.rpc(v.id, "viewer.export")));
    const events = {
      tPlayServerMs,
      tLateJoinServerMs,
      tStallServerMs,
      tSeekServerMs,
      tPauseServerMs,
      tResumeServerMs,
    };
    const summary500 = analyzeMultiViewerRun(viewerResults, events, 500);
    const summary1000 = analyzeMultiViewerRun(viewerResults, events, 1000);
    return {
      browserMode,
      policy,
      viewerCount,
      repeatIdx,
      events,
      summary500,
      summary1000,
      viewerResults,
    };
  } finally {
    for (const item of launched) {
      try {
        item.proc.kill();
      } catch {
        // ignore
      }
      await sleep(120);
      await rm(item.profileDir, { recursive: true, force: true }).catch(() => undefined);
    }
    lab.close();
  }
}

async function main() {
  await mkdir(args.outdir, { recursive: true });
  const viteProc = await startVite(args.vitePort, args.outdir);
  const report = {
    startedAt: new Date().toISOString(),
    args: { ...args },
    probes: [],
    syncRuns: [],
  };
  try {
    if (args.suite === "probe" || args.suite === "all") {
      const browsers = args.browser === "both" || args.browser === "mixed" ? ["chrome", "edge"] : [args.browser];
      for (const b of browsers) {
        const res = await runProbeSuite(b);
        report.probes.push(res);
        await writeFile(join(args.outdir, `probe-${b}.json`), JSON.stringify(res, null, 2));
      }
    }

    if (args.suite === "sync" || args.suite === "all") {
      const policies = args.policy === "all" ? ["free", "seek", "rate_seek", "coarse_rate_seek"] : [args.policy];
      for (const pol of policies) {
        for (let r = 1; r <= args.repeats; r++) {
          const runRes = await runSyncTrial(args.browser === "both" ? "mixed" : args.browser, pol, args.viewers, r);
          const { viewerResults: _raw, ...compact } = runRes;
          report.syncRuns.push(compact);
          await writeFile(
            join(args.outdir, `sync-${args.viewers}v-${pol}-r${r}.json`),
            JSON.stringify(runRes, null, 2),
          );
        }
      }

      // Tổng hợp trung vị qua các lượt theo từng policy
      const aggregate = {};
      for (const pol of policies) {
        const subset = report.syncRuns.filter((x) => x.policy === pol);
        const p50s = subset.map((x) => x.summary500.steadyWorstPairSkewMs.p50).filter((v) => v !== null);
        const p99s = subset.map((x) => x.summary500.steadyWorstPairSkewMs.p99).filter((v) => v !== null);
        aggregate[pol] = {
          runs: subset.length,
          medianSteadyP50Ms: p50s.length ? Number(medianOf(p50s).toFixed(2)) : null,
          medianSteadyP99Ms: p99s.length ? Number(medianOf(p99s).toFixed(2)) : null,
          worstSteadyP99Ms: p99s.length ? Number(Math.max(...p99s).toFixed(2)) : null,
          perRun: subset.map((x) => ({
            repeat: x.repeatIdx,
            steady: x.summary500.steadyWorstPairSkewMs,
            recovery150: x.summary500.recoveryUnder150MsSec,
            recovery250: x.summary500.recoveryUnder250MsSec,
            interventions: x.summary500.interventions,
          })),
        };
      }
      report.syncAggregate = aggregate;
    }

    await writeFile(join(args.outdir, "summary.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));

    if (args.verify) {
      for (const p of report.probes) {
        if (p.quality.qualityEventsOnSetPlaybackQuality.length > 0) {
          throw new Error(`${p.browser}: unexpected onPlaybackQualityChange on setPlaybackQuality`);
        }
        if (!p.errors.noRefererTest.onErrorCodes.includes(153)) {
          console.warn(`[warn] ${p.browser}: no-referrer did not emit onError 153 via API (${JSON.stringify(p.errors.noRefererTest)})`);
        }
      }
    }
  } finally {
    viteProc.kill();
  }
}

await main();
