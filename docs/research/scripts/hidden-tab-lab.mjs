// Orchestrator tự động tái hiện hành vi tab ẩn và native occlusion trên Chrome và Edge thật (Windows).
// Dùng cửa sổ thật (không headless, không gắn DevTools vào trang đo) qua win-window.ps1 và WebSocket nội bộ.
// Dùng: node docs/research/scripts/hidden-tab-lab.mjs --outdir <dir> [--browser chrome|edge|both] [--suite all|visibility|client|webrtc|timers] [--repeats 3] [--full] [--verify]

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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
    outdir: resolve(get("--outdir", join(root, "docs/research/scripts/out-hidden-tab"))),
    browser: get("--browser", "both"),
    suite: get("--suite", "all"),
    repeats: Math.max(1, Number(get("--repeats", "3"))),
    full: argv.includes("--full"),
    verify: argv.includes("--verify"),
    vitePort: Number(get("--vite-port", "5199")),
    labPort: Number(get("--lab-port", "5201")),
  };
}

const args = parseArgs(process.argv.slice(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function switchToBgTab(win, hwnd, lab) {
  const keys = [50, 9, 50, 9, 50, 9]; // Ctrl+2 xen kẽ Ctrl+Tab
  let lastFg = "";
  for (const vk of keys) {
    lastFg = await win.cmd(`CTRL_KEY ${hwnd} ${vk}`);
    await sleep(280);
    if (!lab) return;
    const p = await lab.rpc("viewer", "ping");
    if (p.visibilityState === "hidden") return;
  }
  await win.cmd(`FOCUS ${hwnd}`);
  await sleep(300);
  lastFg = await win.cmd(`CTRL_KEY ${hwnd} 9`);
  await sleep(300);
  const pFinal = await lab.rpc("viewer", "ping");
  if (pFinal.visibilityState === "hidden") return;
  throw new Error(`Failed to switch browser to background tab (visibilityState remained visible, last=${lastFg})`);
}

async function switchToViewerTab(win, hwnd, lab) {
  const keys = [49, 9, 49, 9, 49, 9]; // Ctrl+1 xen kẽ Ctrl+Tab
  let lastFg = "";
  for (const vk of keys) {
    if (lab) {
      const p0 = await lab.rpc("viewer", "ping");
      if (p0.visibilityState === "visible") return;
    }
    lastFg = await win.cmd(`CTRL_KEY ${hwnd} ${vk}`);
    await sleep(280);
    if (!lab) return;
    const p = await lab.rpc("viewer", "ping");
    if (p.visibilityState === "visible") return;
  }
  await win.cmd(`FOCUS ${hwnd}`);
  await sleep(300);
  lastFg = await win.cmd(`CTRL_KEY ${hwnd} 9`);
  await sleep(300);
  const pFinal = await lab.rpc("viewer", "ping");
  if (pFinal.visibilityState === "visible") return;
  throw new Error(`Failed to switch browser back to viewer tab (visibilityState remained hidden, last=${lastFg})`);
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

function summarize(values) {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return { count: 0, min: null, p50: null, p99: null, max: null, mean: null };
  const at = (p) => nums[Math.min(nums.length - 1, Math.round((p / 100) * (nums.length - 1)))];
  const mean = nums.reduce((s, x) => s + x, 0) / nums.length;
  return {
    count: nums.length,
    min: Number(nums[0].toFixed(2)),
    p50: Number(at(50).toFixed(2)),
    p99: Number(at(99).toFixed(2)),
    max: Number(nums[nums.length - 1].toFixed(2)),
    mean: Number(mean.toFixed(2)),
  };
}

// --- RFC 6455 WebSocket + HTTP Range Server ---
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
  const len = payload.length;
  const header = Buffer.from([0x8a, len]);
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

class LabServer {
  constructor(mediaDir, port) {
    this.mediaDir = mediaDir;
    this.port = port;
    this.clients = new Map();
    this.pending = new Map();
    this.seq = 0;
    this.onEvent = () => {};
    this.generateDoneResolve = null;
  }

  async start() {
    await mkdir(this.mediaDir, { recursive: true });
    this.server = createServer(async (req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Range");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }
      const urlPath = (req.url ?? "/").split("?")[0];
      if (req.method === "POST" && urlPath.startsWith("/upload/")) {
        const name = urlPath.slice("/upload/".length).replace(/[^a-zA-Z0-9._-]/g, "");
        const chunks = [];
        for await (const c of req) chunks.push(c);
        await writeFile(join(this.mediaDir, name), Buffer.concat(chunks));
        res.writeHead(200);
        res.end("ok");
        return;
      }
      if (req.method === "POST" && urlPath === "/generate-done") {
        this.generateDoneResolve?.();
        res.writeHead(200);
        res.end("ok");
        return;
      }
      if (req.method === "GET" && urlPath.startsWith("/media/")) {
        const name = urlPath.slice("/media/".length).replace(/[^a-zA-Z0-9._-]/g, "");
        const filePath = join(this.mediaDir, name);
        if (!existsSync(filePath)) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        const st = await stat(filePath);
        const total = st.size;
        const data = await readFile(filePath);
        const range = req.headers.range;
        if (range) {
          const m = range.match(/bytes=(\d+)-(\d*)/);
          if (m) {
            const start = Number(m[1]);
            const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
            res.writeHead(206, {
              "Content-Type": "video/webm",
              "Accept-Ranges": "bytes",
              "Content-Range": `bytes ${start}-${end}/${total}`,
              "Content-Length": end - start + 1,
            });
            res.end(data.subarray(start, end + 1));
            return;
          }
        }
        res.writeHead(200, {
          "Content-Type": "video/webm",
          "Accept-Ranges": "bytes",
          "Content-Length": total,
        });
        res.end(data);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    this.server.on("upgrade", (req, socket) => {
      socket.setTimeout(0);
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 15000);
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
      const role = url.searchParams.get("role") ?? "unknown";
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
          if (msg.id && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.ok) p.resolve(msg.data);
            else p.reject(new Error(String(msg.data)));
          } else {
            this.onEvent(role, msg);
          }
        },
        () => {
          if (this.clients.get(role) === socket) {
            this.clients.delete(role);
            if (role !== "dummy") console.error(`[ws-close] role=${role}`);
          }
        },
      );
    });

    this.server.requestTimeout = 0;
    this.server.keepAliveTimeout = 0;
    await new Promise((resolve) => this.server.listen(this.port, "127.0.0.1", resolve));
  }

  async waitForRole(role, timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.clients.has(role)) return;
      await sleep(100);
    }
    throw new Error(`Timeout waiting for WS role: ${role}`);
  }

  rpc(role, cmd, payload = {}, timeoutMs = 30000) {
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

  waitGenerateDone() {
    return new Promise((resolve) => {
      this.generateDoneResolve = resolve;
    });
  }

  close() {
    for (const sock of this.clients.values()) sock.destroy();
    this.clients.clear();
    this.server?.close();
  }
}

// --- Win32 Window Helper ---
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
      this.proc.stderr.on("data", (d) => {
        const txt = d.toString("utf8").trim();
        if (txt) console.error(`[win32] ${txt}`);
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
    for (let i = 0; i < 50; i++) {
      const out = await this.cmd(`FIND ${pid} ${token}`);
      const hwnd = Number(out);
      if (hwnd > 0) return hwnd;
      const out2 = await this.cmd(`FIND_EXE ${exeName} ${token}`);
      const hwnd2 = Number(out2);
      if (hwnd2 > 0) return hwnd2;
      await sleep(150);
    }
    throw new Error(`Could not find window for pid=${pid} exe=${exeName} token=${token}`);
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
      const r = await fetch(`http://127.0.0.1:${port}/lab/hiddenTab.html`);
      if (r.ok) return proc;
    } catch {
      await sleep(150);
    }
  }
  await writeFile(join(outdir, "vite-error.log"), log.join(""));
  throw new Error("Vite failed to start");
}

async function spawnBrowser(browserPath, profileDir, urls, pos, size, extraArgs = []) {
  const urlList = Array.isArray(urls) ? urls : [urls];
  const proc = spawn(
    browserPath,
    [
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--autoplay-policy=no-user-gesture-required",
      "--disable-popup-blocking",
      `--window-position=${pos}`,
      `--window-size=${size}`,
      ...extraArgs,
      ...urlList,
    ],
    { stdio: "ignore" },
  );
  return proc;
}

async function ensureFixtures(lab, chromePath) {
  const mediaDir = lab.mediaDir;
  const required = [
    "sample-gop1s.webm",
    "sample-gop1s-mse.webm",
    "sample-720p-gop4s.webm",
    "sample-gop8s.webm",
    "sample-video-only.webm",
  ];
  if (required.every((f) => existsSync(join(mediaDir, f)))) {
    return;
  }
  console.error("[setup] generating WebM test fixtures via WebCodecs...");
  const profile = await mkdtemp(join(tmpdir(), "beko-gen-"));
  const url = `http://127.0.0.1:${args.vitePort}/lab/hiddenTab.html?role=generate&ws=ws://127.0.0.1:${args.labPort}/ws&http=http://127.0.0.1:${args.labPort}`;
  const donePromise = lab.waitGenerateDone();
  const proc = await spawnBrowser(chromePath, profile, url, "0,0", "400,300", ["--headless=new"]);
  try {
    await Promise.race([
      donePromise,
      sleep(45000).then(() => {
        throw new Error("Timeout generating WebM fixtures");
      }),
    ]);
  } finally {
    proc.kill();
    await sleep(600);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

// --- Analysis Helpers ---
function analyzeWindow(data, hiddenStartMs, hiddenEndMs) {
  const visHidden = data.visibilityLog.find((e) => e.atPerfMs >= hiddenStartMs - 100 && e.visibilityState === "hidden");
  const visReturned = data.visibilityLog.find((e) => e.atPerfMs >= hiddenEndMs - 100 && e.visibilityState === "visible");
  const returnAt = visReturned ? visReturned.atPerfMs : hiddenEndMs;
  const duringStartMs = Math.max(hiddenStartMs + 500, (visHidden?.atPerfMs ?? hiddenStartMs) + 150);

  const rvfcBefore = data.rvfcSamples.filter((f) => f.atPerfMs < hiddenStartMs);
  const rvfcDuring = data.rvfcSamples.filter((f) => f.atPerfMs >= duringStartMs && f.atPerfMs <= hiddenEndMs - 200);
  const rvfcAfter = data.rvfcSamples.filter((f) => f.atPerfMs >= returnAt);
  const firstRvfcAfter = rvfcAfter[0];
  const recoveryFirstFrameMs = firstRvfcAfter ? Number((firstRvfcAfter.atPerfMs - returnAt).toFixed(2)) : null;

  const qBefore = data.qualitySamples.filter((s) => s.atPerfMs < hiddenStartMs).at(-1);
  const qDuringList = data.qualitySamples.filter(
    (s) => s.atPerfMs >= duringStartMs && s.atPerfMs <= hiddenEndMs - 200,
  );
  const qAfter10s = data.qualitySamples.filter(
    (s) => s.atPerfMs >= Math.max(hiddenStartMs + 10_500, duringStartMs) && s.atPerfMs <= hiddenEndMs - 200,
  );
  const qEndHidden = qDuringList.at(-1) ?? qBefore;
  const qAfterReturn = data.qualitySamples.filter((s) => s.atPerfMs >= returnAt + 300);

  const pausedDuringHidden = qDuringList.some((s) => s.paused);
  const autoResumedOnReturn = qAfterReturn.some((s) => !s.paused);
  const currentTimeAdvanceS =
    qBefore && qEndHidden ? Number((qEndHidden.currentTime - qBefore.currentTime).toFixed(3)) : null;
  const hiddenDurationS = (hiddenEndMs - hiddenStartMs) / 1000;
  const playheadLagMs =
    currentTimeAdvanceS !== null ? Number(((hiddenDurationS - currentTimeAdvanceS) * 1000).toFixed(1)) : null;

  let totalFramesDelta0to10s = null;
  let totalFramesDeltaAfter10s = null;
  if (qBefore && qDuringList.length > 0) {
    const qAround10s =
      data.qualitySamples.find((s) => s.atPerfMs >= hiddenStartMs + 9500) ?? qDuringList.at(-1);
    totalFramesDelta0to10s = qAround10s.totalVideoFrames - qBefore.totalVideoFrames;
    if (qAfter10s.length >= 2) {
      totalFramesDeltaAfter10s = qAfter10s.at(-1).totalVideoFrames - qAfter10s[0].totalVideoFrames;
    }
  }

  let webrtcSummary = null;
  if (data.webrtcSamples.length > 0) {
    const wDuring = data.webrtcSamples.filter(
      (s) => s.atPerfMs >= duringStartMs + 100 && s.atPerfMs <= hiddenEndMs - 200,
    );
    const wStart = wDuring[0];
    const wEnd = wDuring.at(-1);
    const durS = wStart && wEnd ? (wEnd.atPerfMs - wStart.atPerfMs) / 1000 : 0;
    webrtcSummary = {
      decodedDuringHidden: wStart && wEnd ? wEnd.framesDecoded - wStart.framesDecoded : 0,
      decodedFpsDuringHidden: durS > 0 ? Number(((wEnd.framesDecoded - wStart.framesDecoded) / durS).toFixed(2)) : 0,
      receivedDuringHidden: wStart && wEnd ? wEnd.framesReceived - wStart.framesReceived : 0,
      droppedDuringHidden: wStart && wEnd ? wEnd.framesDropped - wStart.framesDropped : 0,
      audioPacketsDelta: wStart && wEnd ? wEnd.audioPacketsReceived - wStart.audioPacketsReceived : 0,
      trackEnabledDuringHidden: qEndHidden?.trackEnabled ?? null,
      trackReadyStateDuringHidden: qEndHidden?.trackReadyState ?? null,
      trackMutedDuringHidden: qEndHidden?.trackMuted ?? null,
      playbackQualityTotalFramesDelta:
        qBefore && qEndHidden ? qEndHidden.totalVideoFrames - qBefore.totalVideoFrames : null,
      playbackQualityDroppedFramesDelta:
        qBefore && qEndHidden ? qEndHidden.droppedVideoFrames - qBefore.droppedVideoFrames : null,
    };
  }

  return {
    visibilityChangedToHidden: Boolean(visHidden),
    visibilityReturnedToVisible: Boolean(visReturned),
    finalVisibilityState: data.visibilityState,
    occlusionLatencyMs: visHidden ? Number((visHidden.atPerfMs - hiddenStartMs).toFixed(2)) : null,
    rvfcBeforeCount: rvfcBefore.length,
    rvfcDuringCount: rvfcDuring.length,
    rvfcAfterCount: rvfcAfter.length,
    rvfcFpsDuringHidden: Number((rvfcDuring.length / Math.max(0.1, (hiddenEndMs - 200 - duringStartMs) / 1000)).toFixed(2)),
    pausedDuringHidden,
    autoResumedOnReturn,
    currentTimeAdvanceS,
    playheadLagMs,
    totalFramesDelta0to10s,
    totalFramesDeltaAfter10s,
    recoveryFirstFrameMs,
    webrtcSummary,
  };
}

async function waitVisibility(lab, targetState, timeoutMs = 4000, context = "", win = null, hwnd = 0) {
  const start = Date.now();
  let lastPing = null;
  let polls = 0;
  while (Date.now() - start < timeoutMs) {
    lastPing = await lab.rpc("viewer", "ping");
    if (lastPing.visibilityState === targetState) return;
    polls += 1;
    if (targetState === "visible" && win && hwnd && polls % 5 === 4) {
      await win.cmd(`FOCUS ${hwnd}`).catch(() => {});
    }
    await sleep(80);
  }
  const extra = await lab.rpc("viewer", "collect").catch(() => null);
  const winInfo = win && hwnd ? await win.cmd(`INFO ${hwnd}`).catch(() => "") : "";
  throw new Error(
    `Timeout waiting for visibilityState=${targetState}${context ? ` (${context})` : ""}; last=${JSON.stringify(lastPing)}; winInfo=${winInfo}; visLog=${JSON.stringify(extra?.visibilityLog?.slice(-6) ?? [])}`,
  );
}

async function runVisibilitySuite(lab, win, hwnd, repeats) {
  console.error("  [suite] visibility & native window occlusion");
  const results = [];
  for (let i = 0; i < repeats; i++) {
    await lab.rpc("viewer", "clear_logs");
    await win.cmd(`FOCUS ${hwnd}`);
    await waitVisibility(lab, "visible", 4000, `run ${i + 1} start`, win, hwnd);
    await sleep(250);

    // 1. Unfocused side-by-side
    await win.cmd(`UNFOCUS_BESIDE ${hwnd}`);
    await sleep(600);
    const sUnfocus = await lab.rpc("viewer", "ping");
    await win.cmd(`COVER_HIDE ${hwnd}`);
    await waitVisibility(lab, "visible", 4000, `run ${i + 1} after unfocus`, win, hwnd);
    await sleep(200);

    // 2. Partial occlusion
    await lab.rpc("viewer", "clear_logs");
    await win.cmd(`COVER_PARTIAL ${hwnd}`);
    await sleep(700);
    const sPartial = await lab.rpc("viewer", "ping");
    await win.cmd(`COVER_HIDE ${hwnd}`);
    await waitVisibility(lab, "visible", 4000, `run ${i + 1} after partial`, win, hwnd);
    await sleep(200);

    // 3. Full native occlusion
    await lab.rpc("viewer", "clear_logs");
    const coverCmdAt = await lab.rpc("viewer", "collect");
    await win.cmd(`COVER_FULL ${hwnd}`);
    await sleep(1000);
    const fullData = await lab.rpc("viewer", "collect");
    const firstHidden = fullData.visibilityLog.find((e) => e.visibilityState === "hidden");
    await win.cmd(`COVER_HIDE ${hwnd}`);
    await waitVisibility(lab, "visible", 4000, `run ${i + 1} after full`, win, hwnd);
    await sleep(300);

    // 4. Minimize
    await lab.rpc("viewer", "clear_logs");
    await win.cmd(`MINIMIZE ${hwnd}`);
    await sleep(800);
    const minData = await lab.rpc("viewer", "collect");
    await win.cmd(`RESTORE ${hwnd}`);
    await waitVisibility(lab, "visible", 4000, `run ${i + 1} after minimize`, win, hwnd);
    await sleep(300);

    // 5. Tab switch (Ctrl+2 -> wait -> Ctrl+1)
    await lab.rpc("viewer", "clear_logs");
    await switchToBgTab(win, hwnd, lab);
    await sleep(900);
    const tabData = await lab.rpc("viewer", "collect");
    await switchToViewerTab(win, hwnd, lab);
    await waitVisibility(lab, "visible", 4000, `run ${i + 1} after tab`, win, hwnd);
    await sleep(300);

    results.push({
      run: i + 1,
      unfocusedVisible: sUnfocus.visibilityState === "visible" && sUnfocus.hasFocus === false,
      unfocusedState: sUnfocus,
      partialOcclusionVisible: sPartial.visibilityState === "visible",
      partialState: sPartial,
      fullOcclusionHidden: Boolean(firstHidden),
      fullOcclusionLatencyMs: firstHidden
        ? Number((firstHidden.atPerfMs - coverCmdAt.nowPerfMs).toFixed(2))
        : null,
      minimizeHidden: minData.visibilityLog.some((e) => e.visibilityState === "hidden"),
      tabSwitchHidden: tabData.visibilityLog.some((e) => e.visibilityState === "hidden"),
    });
  }
  return results;
}

async function runClientCase(lab, win, hwnd, cfg) {
  const hideAction = cfg.hideMethod ?? "tab";
  const runs = [];
  for (let i = 0; i < cfg.repeats; i++) {
    await win.cmd(`FOCUS ${hwnd}`);
    await switchToViewerTab(win, hwnd, lab);
    if (cfg.mse) {
      await lab.rpc("viewer", "setup_mse_video", {
        src: `http://127.0.0.1:${args.labPort}/media/${cfg.file}`,
        muted: cfg.muted,
      });
    } else {
      await lab.rpc("viewer", "setup_static_video", {
        src: `http://127.0.0.1:${args.labPort}/media/${cfg.file}`,
        muted: cfg.muted,
        muteAfterPlayMs: cfg.muteAfterPlayMs ?? 0,
      });
    }
    await sleep(1500);

    if (cfg.pip) {
      const coords = await lab.rpc("viewer", "get_button_screen_coords", { id: "pip-btn" });
      await win.cmd(`CLICK ${hwnd} ${coords.x} ${coords.y}`);
      await sleep(700);
    }

    await lab.rpc("viewer", "clear_logs");
    await sleep(600);
    const startSnap = await lab.rpc("viewer", "collect");
    const hiddenStartMs = startSnap.nowPerfMs;

    if (hideAction === "occlusion") {
      const occStarted = Date.now();
      await win.cmd(`COVER_FULL ${hwnd}`);
      try {
        await waitVisibility(lab, "hidden", 500, `${cfg.id} run ${i + 1}`, win, hwnd);
      } catch {
        await win.cmd(`COVER_FULL ${hwnd}`);
        await waitVisibility(lab, "hidden", 800, `${cfg.id} run ${i + 1} retry`, win, hwnd);
      }
      await sleep(Math.max(0, cfg.hiddenMs - (Date.now() - occStarted)));
    } else {
      await switchToBgTab(win, hwnd, lab);
      await sleep(cfg.hiddenMs);
    }

    const beforeReturn = await lab.rpc("viewer", "collect");
    const hiddenEndMs = beforeReturn.nowPerfMs;

    if (hideAction === "occlusion") {
      await win.cmd(`COVER_HIDE ${hwnd}`);
    } else {
      await switchToViewerTab(win, hwnd, lab);
    }
    await sleep(1500);

    const endData = await lab.rpc("viewer", "collect");
    if (cfg.pip) {
      await lab.rpc("viewer", "exit_pip");
    }
    await lab.rpc("viewer", "reset_video");
    runs.push({ run: i + 1, ...analyzeWindow(endData, hiddenStartMs, hiddenEndMs) });
  }
  return {
    id: cfg.id,
    config: cfg,
    runs,
    recoveryFirstFrameSummary: summarize(runs.map((r) => r.recoveryFirstFrameMs)),
  };
}

async function runClientSuite(lab, win, hwnd, repeats) {
  console.error("  [suite] client playback");
  const cases = [
    { id: "unmuted_gop1s_short_3s", file: "sample-gop1s.webm", muted: false, hiddenMs: 3000, repeats },
    { id: "unmuted_gop1s_long_12s", file: "sample-gop1s.webm", muted: false, hiddenMs: 12500, repeats },
    { id: "unmuted_720p_gop4s_long_12s", file: "sample-720p-gop4s.webm", muted: false, hiddenMs: 12500, repeats },
    {
      id: "unmuted_gop1s_occlusion_12s",
      file: "sample-gop1s.webm",
      muted: false,
      hiddenMs: 12500,
      hideMethod: "occlusion",
      repeats: Math.min(2, repeats),
    },
    { id: "unmuted_gop8s_long_12s", file: "sample-gop8s.webm", muted: false, hiddenMs: 12500, repeats },
    { id: "muted_from_start_4s", file: "sample-gop1s.webm", muted: true, hiddenMs: 4000, repeats },
    {
      id: "unmuted_then_muted_4s",
      file: "sample-gop1s.webm",
      muted: false,
      muteAfterPlayMs: 800,
      hiddenMs: 4000,
      repeats,
    },
    { id: "video_only_4s", file: "sample-video-only.webm", muted: false, hiddenMs: 4000, repeats },
    {
      id: "mse_unmuted_gop1s_long_12s",
      file: "sample-gop1s-mse.webm",
      muted: false,
      mse: true,
      hiddenMs: 12500,
      repeats: Math.min(2, repeats),
    },
    { id: "pip_unmuted_gop1s_12s", file: "sample-gop1s.webm", muted: false, pip: true, hiddenMs: 12500, repeats: 1 },
  ];
  const out = [];
  for (const cfg of cases) {
    console.error(`    - ${cfg.id}`);
    out.push(await runClientCase(lab, win, hwnd, cfg));
  }
  return out;
}

async function connectWebRtcPair(lab, viewerMuted) {
  let answerResolve;
  const answerPromise = new Promise((r) => (answerResolve = r));
  lab.onEvent = (role, msg) => {
    if (role === "sender" && msg.event === "ice_from_sender") {
      void lab.rpc("viewer", "add_webrtc_ice", { candidate: msg.candidate }).catch(() => {});
    } else if (role === "viewer" && msg.event === "ice_from_viewer") {
      void lab.rpc("sender", "add_ice", { candidate: msg.candidate }).catch(() => {});
    } else if (role === "viewer" && msg.event === "webrtc_answer") {
      answerResolve(msg.sdp);
    }
  };
  const { sdp: offer } = await lab.rpc("sender", "start_offer");
  const viewerSetup = lab.rpc("viewer", "setup_webrtc_viewer", { offer, muted: viewerMuted });
  const answer = await answerPromise;
  await lab.rpc("sender", "set_answer", { sdp: answer });
  await viewerSetup;
}

async function runWebRtcSuite(lab, win, viewerHwnd, browserPath, exeName, repeats) {
  console.error("  [suite] server stream (WebRTC)");
  const senderProfile = await mkdtemp(join(tmpdir(), "beko-sender-"));
  await writeFile(join(senderProfile, "First Run"), "");
  const senderToken = `S${Date.now()}`;
  const senderUrl = `http://127.0.0.1:${args.vitePort}/lab/hiddenTab.html?role=sender&token=${senderToken}&ws=ws://127.0.0.1:${args.labPort}/ws&http=http://127.0.0.1:${args.labPort}`;
  // Sender đóng vai trò SFU giả lập nên không để trình duyệt throttle cửa sổ Sender khi đo Viewer.
  const senderProc = await spawnBrowser(browserPath, senderProfile, senderUrl, "920,40", "520,420", [
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    ...(exeName === "msedge.exe" ? ["--disable-features=msEdgeFirstRunExperiences"] : []),
  ]);
  const results = [];

  try {
    await lab.waitForRole("sender");
    await win.findWindow(senderProc.pid, exeName, senderToken);
    await win.cmd(`FOCUS ${viewerHwnd}`);

    const cases = [
      { id: "webrtc_tab_hidden_8s", muted: false, hiddenMs: 8000, hideMethod: "tab", repeats },
      {
        id: "webrtc_occlusion_8s",
        muted: false,
        hiddenMs: 8000,
        hideMethod: "occlusion",
        repeats: Math.min(2, repeats),
      },
      { id: "webrtc_muted_tab_hidden_6s", muted: true, hiddenMs: 6000, hideMethod: "tab", repeats },
      { id: "webrtc_pip_tab_hidden_6s", muted: false, pip: true, hiddenMs: 6000, hideMethod: "tab", repeats: 1 },
      {
        id: "webrtc_away_downgrade_180p_then_restore",
        muted: false,
        hiddenMs: 6000,
        hideMethod: "tab",
        downgradeOnAway: true,
        repeats,
      },
      {
        id: "webrtc_away_audio_only_video_paused_then_resume",
        muted: false,
        hiddenMs: 6000,
        hideMethod: "tab",
        pauseVideoOnAway: true,
        repeats,
      },
    ];

    for (const cfg of cases) {
      console.error(`    - ${cfg.id}`);
      const runs = [];
      for (let i = 0; i < cfg.repeats; i++) {
        await win.cmd(`FOCUS ${viewerHwnd}`);
        await switchToViewerTab(win, viewerHwnd, lab);
        await lab.rpc("sender", "set_stream_mode", { width: 640, height: 360, fps: 30, paused: false });
        await connectWebRtcPair(lab, cfg.muted);
        await sleep(1800);

        if (cfg.pip) {
          const coords = await lab.rpc("viewer", "get_button_screen_coords", { id: "pip-btn" });
          await win.cmd(`CLICK ${viewerHwnd} ${coords.x} ${coords.y}`);
          await sleep(700);
        }

        await lab.rpc("viewer", "clear_logs");
        await sleep(500);
        const senderBefore = await lab.rpc("sender", "stats");
        const startSnap = await lab.rpc("viewer", "collect");
        const hiddenStartMs = startSnap.nowPerfMs;

        if (cfg.hideMethod === "occlusion") {
          await win.cmd(`COVER_FULL ${viewerHwnd}`);
          try {
            await waitVisibility(lab, "hidden", 500, `${cfg.id} run ${i + 1}`, win, viewerHwnd);
          } catch {
            await win.cmd(`COVER_FULL ${viewerHwnd}`);
            await waitVisibility(lab, "hidden", 800, `${cfg.id} run ${i + 1} retry`, win, viewerHwnd);
          }
        } else {
          await switchToBgTab(win, viewerHwnd, lab);
        }

        const waitStarted = Date.now();
        if (cfg.downgradeOnAway) {
          await sleep(400);
          await lab.rpc("sender", "set_stream_mode", { width: 160, height: 90, fps: 10, paused: false });
        } else if (cfg.pauseVideoOnAway) {
          await sleep(400);
          await lab.rpc("sender", "set_stream_mode", { paused: true });
        }

        const elapsed = Date.now() - waitStarted;
        await sleep(Math.max(0, cfg.hiddenMs - elapsed));
        const senderDuring = await lab.rpc("sender", "stats");
        const beforeReturn = await lab.rpc("viewer", "collect");
        const hiddenEndMs = beforeReturn.nowPerfMs;

        if (cfg.hideMethod === "occlusion") await win.cmd(`COVER_HIDE ${viewerHwnd}`);
        else await switchToViewerTab(win, viewerHwnd, lab);

        if (cfg.downgradeOnAway || cfg.pauseVideoOnAway) {
          await lab.rpc("sender", "set_stream_mode", { width: 640, height: 360, fps: 30, paused: false });
        }
        await sleep(1800);

        const endData = await lab.rpc("viewer", "collect");
        const analysis = analyzeWindow(endData, hiddenStartMs, hiddenEndMs);

        let fullResRecoveryMs = null;
        if (cfg.downgradeOnAway) {
          const visReturn = endData.visibilityLog.find(
            (e) => e.atPerfMs >= hiddenEndMs - 100 && e.visibilityState === "visible",
          );
          const returnAt = visReturn ? visReturn.atPerfMs : hiddenEndMs;
          const fullResSample = endData.rvfcSamples.find((s) => s.atPerfMs >= returnAt && s.width >= 600);
          fullResRecoveryMs = fullResSample ? Number((fullResSample.atPerfMs - returnAt).toFixed(2)) : null;
        }

        if (cfg.pip) await lab.rpc("viewer", "exit_pip");
        await lab.rpc("viewer", "reset_video");
        await lab.rpc("sender", "stop");
        runs.push({
          run: i + 1,
          senderFramesEncodedDelta:
            senderBefore && senderDuring ? senderDuring.framesEncoded - senderBefore.framesEncoded : null,
          fullResRecoveryMs,
          ...analysis,
        });
      }
      results.push({
        id: cfg.id,
        config: cfg,
        runs,
        recoveryFirstFrameSummary: summarize(runs.map((r) => r.recoveryFirstFrameMs)),
        fullResRecoverySummary: cfg.downgradeOnAway
          ? summarize(runs.map((r) => r.fullResRecoveryMs))
          : null,
      });
    }
  } finally {
    lab.onEvent = () => {};
    senderProc.kill();
    await sleep(600);
    await rm(senderProfile, { recursive: true, force: true }).catch(() => {});
  }
  return results;
}

async function runTimerSuite(lab, win, hwnd, full, waitAudioCooldown = false) {
  console.error(`  [suite] timers (full=${full})`);
  if (waitAudioCooldown) {
    console.error("    - waiting 31 s for Chromium kRecentAudioDelay cooldown...");
    await sleep(31000);
  }
  // Đặt hidden_silent_websocket trước hidden_audible_audio để không bị kRecentAudioDelay (30 s) làm nhiễu,
  // và chờ 130 s khi --full để bắt được chu kỳ intensive throttling 60 s sau grace period 60 s.
  const longSilentMs = full ? 155000 : 12000;
  const longWebRtcMs = full ? 72000 : 12000;
  const cases = [
    { id: "visible_baseline", mode: "silent", hide: false, durationMs: 4000 },
    { id: "hidden_silent_websocket", mode: "websocket", hide: true, durationMs: longSilentMs },
    { id: "hidden_webrtc_datachannel", mode: "webrtc_datachannel", hide: true, durationMs: longWebRtcMs },
    { id: "hidden_audible_audio", mode: "audio", hide: true, durationMs: 12000 },
  ];
  const out = [];
  for (const cfg of cases) {
    console.error(`    - ${cfg.id} (${cfg.durationMs} ms)`);
    await win.cmd(`FOCUS ${hwnd}`);
    await switchToViewerTab(win, hwnd, lab);
    await lab.rpc("viewer", "setup_timer_mode", { mode: cfg.mode });
    await sleep(400);
    await lab.rpc("viewer", "start_timers", { intervalMs: 100, scheduleAfterMs: 5000 });
    if (cfg.hide) {
      await switchToBgTab(win, hwnd, lab);
    }
    if (cfg.durationMs > 140000) {
      await sleep(145000);
      await lab.rpc("viewer", "schedule_timeout", { delayMs: 2500 });
      await sleep(cfg.durationMs - 145000);
    } else if (cfg.durationMs > 65000) {
      await sleep(62000);
      await lab.rpc("viewer", "schedule_timeout", { delayMs: 2500 });
      await sleep(cfg.durationMs - 62000);
    } else {
      await sleep(cfg.durationMs);
    }
    const timerData = await lab.rpc("viewer", "stop_timers");
    if (cfg.hide) {
      await switchToViewerTab(win, hwnd, lab);
    }
    await lab.rpc("viewer", "reset_video");

    const splitAtIdx = (arr, cutMs) => {
      let acc = 0;
      const before = [];
      const after = [];
      for (const x of arr) {
        acc += x;
        if (acc <= cutMs) before.push(x);
        else after.push(x);
      }
      return { before, after };
    };

    const mainSplit = splitAtIdx(timerData.mainIntervalMs, 60000);
    const chainSplit = splitAtIdx(timerData.mainChainedMs, 60000);
    const workerSplit = splitAtIdx(timerData.workerIntervalMs, 60000);

    out.push({
      id: cfg.id,
      durationMs: cfg.durationMs,
      mainIntervalAll: summarize(timerData.mainIntervalMs),
      mainIntervalFirst60s: summarize(mainSplit.before),
      mainIntervalAfter60s: summarize(mainSplit.after),
      mainChainedAll: summarize(timerData.mainChainedMs),
      mainChainedAfter60s: summarize(chainSplit.after),
      workerIntervalAll: summarize(timerData.workerIntervalMs),
      workerIntervalAfter60s: summarize(workerSplit.after),
      scheduledDelaysMs: timerData.scheduledDelaysMs,
    });
  }
  return out;
}

function verifyBrowserReport(report) {
  const failures = [];
  const check = (cond, msg) => {
    if (!cond) failures.push(`[${report.browser}] ${msg}`);
  };

  if (report.visibility) {
    for (const r of report.visibility) {
      check(r.unfocusedVisible, `run ${r.run}: unfocused beside should stay visible`);
      check(r.partialOcclusionVisible, `run ${r.run}: partial occlusion should stay visible`);
      check(r.fullOcclusionHidden, `run ${r.run}: full native occlusion should transition to hidden`);
      check(r.minimizeHidden, `run ${r.run}: minimize should transition to hidden`);
      check(r.tabSwitchHidden, `run ${r.run}: tab switch should transition to hidden`);
    }
  }

  if (report.clientPlayback) {
    const byId = new Map(report.clientPlayback.map((c) => [c.id, c]));
    const long1s = byId.get("unmuted_gop1s_long_12s");
    if (long1s) {
      for (const r of long1s.runs) {
        check(!r.pausedDuringHidden, `unmuted_gop1s_long_12s run ${r.run}: should not pause`);
        check((r.currentTimeAdvanceS ?? 0) > 10, `unmuted_gop1s_long_12s run ${r.run}: audio playhead should advance`);
        check((r.totalFramesDeltaAfter10s ?? 1) === 0, `unmuted_gop1s_long_12s run ${r.run}: video track should disable after 10s`);
        check((r.recoveryFirstFrameMs ?? 0) > 0, `unmuted_gop1s_long_12s run ${r.run}: recovery ms should be recorded`);
      }
    }
    const long8s = byId.get("unmuted_gop8s_long_12s");
    if (long8s) {
      for (const r of long8s.runs) {
        check(!r.pausedDuringHidden, `unmuted_gop8s_long_12s run ${r.run}: should not pause`);
        check((r.totalFramesDeltaAfter10s ?? 0) > 0, `unmuted_gop8s_long_12s run ${r.run}: GOP > 5.5s should keep video track enabled`);
      }
    }
    const mutedStart = byId.get("muted_from_start_4s");
    if (mutedStart) {
      for (const r of mutedStart.runs) {
        check(r.pausedDuringHidden, `muted_from_start_4s run ${r.run}: muted video must auto-pause when hidden`);
        check(r.autoResumedOnReturn, `muted_from_start_4s run ${r.run}: muted video should auto-resume on return`);
      }
    }
    const videoOnly = byId.get("video_only_4s");
    if (videoOnly) {
      for (const r of videoOnly.runs) {
        check(r.pausedDuringHidden, `video_only_4s run ${r.run}: video-only must auto-pause when hidden`);
      }
    }
    const pip = byId.get("pip_unmuted_gop1s_12s");
    if (pip) {
      for (const r of pip.runs) {
        check(!r.pausedDuringHidden && r.rvfcFpsDuringHidden >= 15, `pip_unmuted_gop1s_12s: PiP must continue rendering rVFC`);
      }
    }
  }

  if (report.webrtc) {
    const byId = new Map(report.webrtc.map((c) => [c.id, c]));
    for (const id of ["webrtc_tab_hidden_8s", "webrtc_occlusion_8s", "webrtc_muted_tab_hidden_6s"]) {
      const c = byId.get(id);
      if (!c) continue;
      for (const r of c.runs) {
        check(!r.pausedDuringHidden, `${id} run ${r.run}: WebRTC must not pause`);
        check(r.rvfcDuringCount === 0, `${id} run ${r.run}: WebRTC rVFC presentation must stop while hidden`);
        check((r.webrtcSummary?.decodedFpsDuringHidden ?? 0) >= 15, `${id} run ${r.run}: WebRTC must keep decoding frames while hidden`);
      }
    }
    const pip = byId.get("webrtc_pip_tab_hidden_6s");
    if (pip) {
      for (const r of pip.runs) {
        check(r.rvfcFpsDuringHidden >= 15, `webrtc_pip_tab_hidden_6s: PiP WebRTC must keep presenting rVFC`);
      }
    }
  }

  if (report.timers) {
    const byId = new Map(report.timers.map((c) => [c.id, c]));
    const audio = byId.get("hidden_audible_audio");
    if (audio) {
      check((audio.mainIntervalAll.p50 ?? 9999) < 250, `hidden_audible_audio: main timer should stay unthrottled (~100ms)`);
    }
    const ws = byId.get("hidden_silent_websocket");
    if (ws) {
      check((ws.workerIntervalAll.p50 ?? 9999) < 250, `hidden_silent_websocket: Dedicated Worker should stay unthrottled`);
      check((ws.mainIntervalFirst60s.p50 ?? 0) >= 800, `hidden_silent_websocket: main timer should throttle to ~1s in first 60s`);
      if (ws.durationMs > 140000) {
        check((ws.mainChainedAfter60s.max ?? 0) >= 25000, `hidden_silent_websocket: chained timer should hit intensive throttling after 60s`);
      }
    }
    const dc = byId.get("hidden_webrtc_datachannel");
    if (dc) {
      check((dc.mainIntervalAll.p50 ?? 0) >= 800, `hidden_webrtc_datachannel: WebRTC DC stays ~1s throttled`);
      if (dc.durationMs > 65000) {
        check((dc.mainChainedAfter60s.max ?? 999999) < 5000, `hidden_webrtc_datachannel: WebRTC DC exempt from 1/min intensive throttling`);
      }
    }
  }

  return failures;
}

async function runForBrowser(browserName, lab, win, chromePathForGen) {
  const browserPath = resolveBrowserPath(browserName);
  const exeName = browserName === "chrome" ? "chrome.exe" : "msedge.exe";
  const profile = await mkdtemp(join(tmpdir(), `beko-hidden-${browserName}-`));
  await writeFile(join(profile, "First Run"), "");
  const token = `V${Date.now()}`;
  const viewerUrl = `http://127.0.0.1:${args.vitePort}/lab/hiddenTab.html?role=viewer&token=${token}&ws=ws://127.0.0.1:${args.labPort}/ws&http=http://127.0.0.1:${args.labPort}`;
  // Mở thêm tab thứ 2 khác origin (localhost vs 127.0.0.1) để chuyển tab bằng Ctrl+2 / Ctrl+1 mà không share BrowsingInstance hay đóng cửa sổ.
  const otherUrl = `http://localhost:${args.vitePort}/lab/hiddenTab.html?role=other&token=${token}`;
  console.error(`\n== Running ${browserName} (${browserPath}) ==`);
  const extraFlags = browserName === "edge" ? ["--disable-features=msEdgeFirstRunExperiences"] : [];
  const proc = await spawnBrowser(browserPath, profile, [viewerUrl, otherUrl], "40,40", "820,560", extraFlags);
  try {
    await lab.waitForRole("viewer");
    await sleep(500);
    const hwnd = await win.findWindow(proc.pid, exeName, token);
    await switchToViewerTab(win, hwnd, lab);
    await sleep(300);
    const info = await lab.rpc("viewer", "ping");
    // Click vào nút Activate để cửa sổ có user activation thực thụ trên Windows.
    const actCoords = await lab.rpc("viewer", "get_button_screen_coords", { id: "activate-btn" });
    await win.cmd(`CLICK ${hwnd} ${actCoords.x} ${actCoords.y}`);
    await sleep(300);

    const report = {
      browser: browserName,
      userAgent: info.userAgent,
      measuredAt: new Date().toISOString(),
      repeats: args.repeats,
      full: args.full,
      visibility: null,
      clientPlayback: null,
      webrtc: null,
      timers: null,
    };

    if (args.suite === "all" || args.suite === "timers") {
      report.timers = await runTimerSuite(lab, win, hwnd, args.full, false);
    }
    if (args.suite === "all" || args.suite === "visibility") {
      report.visibility = await runVisibilitySuite(lab, win, hwnd, args.repeats);
    }
    if (args.suite === "all" || args.suite === "client") {
      report.clientPlayback = await runClientSuite(lab, win, hwnd, args.repeats);
    }
    if (args.suite === "all" || args.suite === "webrtc") {
      report.webrtc = await runWebRtcSuite(lab, win, hwnd, browserPath, exeName, args.repeats);
    }

    await writeFile(join(args.outdir, `hidden-tab-${browserName}.json`), JSON.stringify(report, null, 2));
    return report;
  } finally {
    proc.kill();
    await sleep(1000);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  await mkdir(args.outdir, { recursive: true });
  const lab = new LabServer(join(args.outdir, "media"), args.labPort);
  await lab.start();
  const viteProc = await startVite(args.vitePort, args.outdir);
  const win = new WinHelper();
  await win.init();

  try {
    const chromePath = resolveBrowserPath("chrome");
    await ensureFixtures(lab, chromePath);

    const browsers = args.browser === "both" ? ["chrome", "edge"] : [args.browser];
    const reports = [];
    for (const b of browsers) {
      reports.push(await runForBrowser(b, lab, win, chromePath));
    }

    if (args.verify) {
      const allFailures = reports.flatMap(verifyBrowserReport);
      if (allFailures.length > 0) {
        console.error("\nVERIFICATION FAILED:");
        for (const f of allFailures) console.error(`  FAIL: ${f}`);
        process.exitCode = 1;
      } else {
        console.error("\nVERIFICATION PASSED: all hidden-tab assertions succeeded.");
      }
    }
  } finally {
    await win.close();
    viteProc.kill();
    lab.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
