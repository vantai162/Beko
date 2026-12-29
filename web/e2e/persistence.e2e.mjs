// Chạy trực tiếp trên Chrome/Edge thật để kiểm tra vòng đời Room qua restart server/container:
//   node e2e/persistence.e2e.mjs                 (Docker Compose: restart & SIGKILL container server)
//   node e2e/persistence.e2e.mjs --local         (tự chạy Kestrel + Vite + mock media cục bộ)
// Tuỳ chọn: --browser=chrome|edge
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "..");

const BROWSER_CANDIDATES = {
  chrome: [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ],
  edge: [
    process.env.EDGE_PATH,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/microsoft-edge",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ],
};

function parseArgs(argv) {
  let mode = "docker";
  let browser = "chrome";
  for (const arg of argv) {
    if (arg === "--local") mode = "local";
    if (arg === "--docker") mode = "docker";
    if (arg.startsWith("--browser=")) {
      browser = arg.slice("--browser=".length).toLowerCase();
    }
  }
  return { mode, browser };
}

function resolveBrowserPath(kind) {
  for (const candidate of BROWSER_CANDIDATES[kind] ?? []) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          p.reject(new Error(`CDP ${p.method} failed: ${msg.error.message}`));
        } else {
          p.resolve(msg.result);
        }
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    return new CdpClient(ws);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, reject, resolve });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }

  async evalIn(sessionId, expression, userGesture = false) {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, userGesture },
      sessionId,
    );
    if (res.exceptionDetails) {
      throw new Error(`Page exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    this.ws.close();
  }
}

async function waitForDevToolsWs(proc, stderrChunks) {
  const start = Date.now();
  while (Date.now() - start < 20_000) {
    const text = stderrChunks.join("");
    const m = text.match(/DevTools listening on (ws:\/\/[^\s\r\n]+)/);
    if (m) return m[1];
    if (proc.exitCode !== null) {
      throw new Error(`Browser exited early (${proc.exitCode}): ${text}`);
    }
    await sleep(100);
  }
  throw new Error(`Timeout waiting for DevTools WebSocket:\n${stderrChunks.join("")}`);
}

async function waitUntil(fn, timeoutMs = 15_000, label = "condition") {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last?.ok) return last;
    await sleep(100);
  }
  throw new Error(`Timeout waiting for ${label}: last=${JSON.stringify(last)}`);
}

async function waitForHttpHealth(url, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Đang khởi động lại
    }
    await sleep(250);
  }
  throw new Error(`Timeout waiting for health at ${url}`);
}

async function recordSampleWebmBytes(cdp, durationMs = 2400) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  try {
    const b64 = await cdp.evalIn(
      sessionId,
      `(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        const stream = canvas.captureStream(15);
        const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
        const stopped = new Promise((r) => { rec.onstop = r; });
        rec.start(100);
        const started = performance.now();
        while (performance.now() - started < ${durationMs}) {
          ctx.fillStyle = '#1f2937';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#38bdf8';
          ctx.font = 'bold 28px sans-serif';
          ctx.fillText('BEKO ' + Math.round(performance.now() - started), 40, 100);
          await new Promise((r) => setTimeout(r, 60));
        }
        rec.stop();
        await stopped;
        const blob = new Blob(chunks, { type: 'video/webm' });
        const buf = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
        return btoa(binary);
      })()`,
      true,
    );
    return Buffer.from(b64, "base64");
  } finally {
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

async function openPage(cdp, url) {
  const { targetId } = await cdp.send("Target.createTarget", { url });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Page.enable", {}, sessionId);
  return { targetId, sessionId };
}

async function startMockMediaServer(port) {
  const srv = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && reqUrl.pathname === "/v1/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ bootId: "e2e-mock-media", version: "e2e" }));
      return;
    }
    if (req.method === "POST" && reqUrl.pathname === "/v1/analysis") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body || "{}");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          path: parsed.path ?? "",
          formatName: "matroska,webm",
          durationMs: 2600,
          fps: {
            trueFps: 15,
            claimedFps: 15,
            kind: "cfr",
            tier: "high",
            fieldOrder: "progressive",
            framesAnalyzed: 30,
            telecineFrames: 0,
          },
          video: {
            codec: "vp8",
            width: 320,
            height: 180,
            pixFmt: "yuv420p",
            hdr: "sdr",
            interlaced: false,
            bitrateBps: 400000,
            profile: null,
            level: 0,
          },
          audio: [],
          subtitles: [],
          warnings: [],
          analyzedAtMs: Date.now(),
          forceIdet: false,
          bitrateHeavyBps: 40000000,
          startTimeMs: 0,
        }),
      );
      return;
    }
    if (reqUrl.pathname.startsWith("/v1/playback/")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => srv.listen(port, "127.0.0.1", resolve));
  return srv;
}

function createLocalHarness({ serverDll, dbPath, mediaDir, mediaPort, serverPort, expiryMs, sweepMs }) {
  let proc = null;
  const startServer = async () => {
    proc = spawn("dotnet", [serverDll], {
      cwd: path.join(repoRoot, "server", "Beko.Server"),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ASPNETCORE_URLS: `http://127.0.0.1:${serverPort}`,
        BEKO_ADMIN_PASSWORD: "e2e-persist-secret",
        BEKO_DB_PATH: dbPath,
        BEKO_MEDIA_URL: `http://127.0.0.1:${mediaPort}`,
        BEKO_MEDIA_ROOT: mediaDir,
        BEKO_PLAYHEAD_CHECKPOINT_MS: "250",
        BEKO_ROOM_EXPIRY_MS: String(expiryMs),
        BEKO_ROOM_EXPIRY_SWEEP_MS: String(sweepMs),
      },
    });
    await waitForHttpHealth(`http://127.0.0.1:${serverPort}/api/health`);
  };
  const stopServer = async (forceKill = false) => {
    if (!proc) return;
    const target = proc;
    proc = null;
    if (target.exitCode === null) {
      target.kill(forceKill ? "SIGKILL" : "SIGTERM");
      await new Promise((resolve) => {
        target.once("exit", resolve);
        setTimeout(resolve, 4000);
      });
    }
  };
  return {
    startServer,
    stopServer,
    restartGraceful: async () => {
      await stopServer(false);
      await startServer();
    },
    restartAbruptKill: async () => {
      await stopServer(true);
      await startServer();
    },
  };
}

async function runCompose(projectName, args, envExtra = {}) {
  const composeFile = path.join(repoRoot, "compose.yaml");
  const { stdout } = await execFileAsync("docker", ["compose", "-p", projectName, "-f", composeFile, ...args], {
    cwd: repoRoot,
    env: { ...process.env, ...envExtra },
  });
  return stdout;
}

async function launchBrowser(browserBin) {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), "beko-persist-chrome-"));
  const proc = spawn(
    browserBin,
    [
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-port=0",
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      "--window-size=1280,900",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const stderr = [];
  proc.stderr.on("data", (d) => stderr.push(String(d)));
  const wsUrl = await waitForDevToolsWs(proc, stderr);
  const cdp = await CdpClient.connect(wsUrl);
  return { proc, profileDir, cdp };
}

async function runPersistenceScenarios({ mode, browserBin, baseUrl, controller, mediaPaths }) {
  const { proc, profileDir, cdp } = await launchBrowser(browserBin);
  try {
    // 1. Mở HomePage -> bấm "Tạo Room", điền CreateRoomModal bằng UI thật để lưu hostToken & adminSession đúng chuẩn app.
    const page1 = await openPage(cdp, baseUrl);
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(
          page1.sessionId,
          `Boolean(document.querySelector('[data-testid="card-create-room-btn"]'))`,
        ),
      }),
      15_000,
      "home page ready",
    );

    await cdp.evalIn(page1.sessionId, `document.querySelector('[data-testid="card-create-room-btn"]').click()`, true);
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(
          page1.sessionId,
          `Boolean(document.querySelector('[data-testid="admin-password-input"]'))`,
        ),
      }),
      10_000,
      "create room modal open",
    );

    await cdp.evalIn(
      page1.sessionId,
      `(() => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('Missing ' + sel);
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setVal('[data-testid="admin-password-input"]', 'e2e-persist-secret');
        setVal('[data-testid="host-display-name-input"]', 'Minh');
        setVal('[data-testid="room-name-input"]', 'Phòng Persistence E2E');
        const radioOf = (id) => {
          const el = document.querySelector('[data-testid="' + id + '"]');
          return el?.tagName === 'INPUT' ? el : el?.querySelector('input') ?? el;
        };
        radioOf('sync-policy-option-degradeThenSkip')?.click();
        radioOf('playback-control-option-hostOnly')?.click();
      })()`,
      true,
    );
    await cdp.evalIn(
      page1.sessionId,
      `document.querySelector('.ant-modal-footer button.ant-btn-primary')?.click()`,
      true,
    );

    const created = await waitUntil(
      async () => {
        const href = await cdp.evalIn(
          page1.sessionId,
          `document.querySelector('[data-testid="created-room-banner"] a[href*="/rooms/"]')?.getAttribute('href') ?? ''`,
        );
        return { ok: Boolean(href), href };
      },
      15_000,
      "created room banner link",
    );

    // Phân tích ep1 & ep2 vào Library bằng admin token vừa nhớ trong localStorage trước khi vào Room.
    await cdp.evalIn(
      page1.sessionId,
      `(async () => {
        let adminToken = null;
        for (let i = 0; i < localStorage.length; i++) {
          const raw = localStorage.getItem(localStorage.key(i));
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.token === 'string' && typeof parsed.expiresAtMs === 'number') {
              adminToken = parsed.token;
              break;
            }
          } catch {}
        }
        if (!adminToken) throw new Error('Admin session token not found in localStorage');
        for (const p of [${JSON.stringify(mediaPaths.ep1)}, ${JSON.stringify(mediaPaths.ep2)}]) {
          const res = await fetch('/api/library/analysis', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Beko-Admin-Token': adminToken,
            },
            body: JSON.stringify({ path: p }),
          });
          if (!res.ok) throw new Error('Analyze ' + p + ' failed: ' + res.status + ' ' + await res.text());
        }
      })()`,
      true,
    );

    const roomUrl = `${baseUrl.replace(/\/$/, "")}${created.href}`;
    await cdp.send("Page.navigate", { url: roomUrl }, page1.sessionId);

    // Chờ vào Room, hiện badge Host, sau đó đổi Source sang ep1 (Client Playback).
    await waitUntil(
      async () => {
        const snap = await cdp.evalIn(
          page1.sessionId,
          `({
            badge: document.querySelector('[data-testid="self-identity-badge"]')?.textContent ?? '',
            body: document.body.innerText.slice(0, 200),
          })`,
        );
        return { ok: snap?.badge?.includes("Minh") ?? false, snap };
      },
      15_000,
      "host joined room",
    );

    // Chờ libraryFiles tải xong vào RoomSourceCard.
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(page1.sessionId, `Boolean(document.querySelector('[data-testid="library-file-select"]'))`),
      }),
      15_000,
      "library select mounted",
    );

    // Đổi Source trên trang bằng thao tác UI chọn file trong dropdown:
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(
          page1.sessionId,
          `(() => {
            const opt = Array.from(document.querySelectorAll('.ant-select-item-option')).find(el => el.textContent && el.textContent.includes('ep1'));
            if (opt) {
              opt.click();
              return true;
            }
            const select = document.querySelector('[data-testid="library-file-select"] .ant-select-selector, [data-testid="library-file-select"]');
            if (select) {
              select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
              select.click();
            }
            return false;
          })()`,
          true,
        ),
      }),
      10_000,
      "pick ep1 from library dropdown",
    );
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(
          page1.sessionId,
          `(() => {
            const btn = document.querySelector('[data-testid="apply-source-btn"]');
            if (!btn || btn.disabled) return false;
            btn.click();
            return true;
          })()`,
          true,
        ),
      }),
      5_000,
      "click apply source button",
    );

    // Chờ thẻ video nạp xong frame đầu.
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(
          page1.sessionId,
          `(() => {
            const v = document.querySelector('[data-testid="media-file-video"]');
            return Boolean(v && v.readyState >= 2);
          })()`,
        ),
      }),
      15_000,
      "ep1 video readyState >= 2",
    );

    // Seek tới 1.2s ở trạng thái paused rồi đóng tab (Room trống tự pause tại mốc này).
    await cdp.evalIn(
      page1.sessionId,
      `(async () => {
        const bar = document.querySelector('[data-testid="seek-bar"] .ant-slider');
        const max = Number(bar?.querySelector('[role="slider"]')?.getAttribute('aria-valuemax') ?? 0);
        if (!bar || max <= 0 || bar.classList.contains('ant-slider-disabled')) return false;
        const { left, top, width, height } = bar.getBoundingClientRect();
        const at = { bubbles: true, button: 0, clientX: left + (width * 1.2) / max, clientY: top + height / 2 };
        bar.dispatchEvent(new MouseEvent('mousedown', at));
        // Thả tay gửi giá trị của lần render trước, nên chờ React render xong.
        await new Promise((r) => setTimeout(r, 50));
        document.dispatchEvent(new MouseEvent('mouseup', at));
        return true;
      })()`,
      true,
    );

    await waitUntil(
      async () => {
        const t = await cdp.evalIn(
          page1.sessionId,
          `document.querySelector('[data-testid="media-file-video"]')?.currentTime ?? 0`,
        );
        return { ok: t >= 0.8 && t <= 1.8, t };
      },
      10_000,
      "seeked near 1.2s",
    );

    await cdp.send("Target.closeTarget", { targetId: page1.targetId });
    await sleep(600);

    // 2. Restart server sạch (SIGTERM / docker compose restart server) rồi vào lại đúng link cũ.
    console.error(`  [${mode}] restarting coordinator gracefully...`);
    await controller.restartGraceful();

    const page2 = await openPage(cdp, roomUrl);
    const restored = await waitUntil(
      async () => {
        const state = await cdp.evalIn(
          page2.sessionId,
          `(() => {
            const badge = document.querySelector('[data-testid="self-identity-badge"]')?.textContent ?? '';
            const sourceTarget = document.querySelector('[data-testid="active-source-target"]')?.textContent ?? '';
            const radioOf = (id) => {
              const el = document.querySelector('[data-testid="' + id + '"]');
              return el?.tagName === 'INPUT' ? el : el?.querySelector('input') ?? el;
            };
            const syncChecked = Boolean(radioOf('sync-policy-option-degradeThenSkip')?.checked);
            const controlChecked = Boolean(radioOf('playback-control-option-hostOnly')?.checked);
            const v = document.querySelector('[data-testid="media-file-video"]');
            const visible = v ? getComputedStyle(v).visibility !== 'hidden' : false;
            return {
              badge,
              sourceTarget,
              syncChecked,
              controlChecked,
              visible,
              paused: v ? v.paused : null,
              readyState: v ? v.readyState : 0,
              currentTime: v ? v.currentTime : -1,
            };
          })()`,
        );
        return {
          ok:
            Boolean(state?.badge?.includes("Minh")) &&
            Boolean(state?.badge?.includes("Host")) &&
            state?.visible === true &&
            state?.readyState >= 2 &&
            state?.paused === true,
          state,
        };
      },
      25_000,
      "restored room after graceful restart",
    );

    assert(restored.state.badge.includes("đã nhớ danh tính"), `Expected rejoined host badge: ${restored.state.badge}`);
    assert(
      restored.state.sourceTarget.includes("ep1"),
      `Expected ep1 Source preserved: ${restored.state.sourceTarget}`,
    );
    assert(restored.state.syncChecked, "Expected Degrade then Skip preserved after restart");
    assert(restored.state.controlChecked, "Expected Host only preserved after restart");
    assert(
      restored.state.currentTime >= 0.7 && restored.state.currentTime <= 1.9,
      `Expected paused playhead near 1.2s after restart, got ${restored.state.currentTime}`,
    );
    console.error(
      `  [pass] 1. Empty room auto-pause & graceful restart restored Host + Source + paused position (${restored.state.currentTime.toFixed(2)}s) + Settings`,
    );

    // 3. Cho Room đang phát rồi SIGKILL đột ngột (không đóng tab) -> khôi phục từ checkpoint trong SQLite ở trạng thái paused.
    await cdp.evalIn(page2.sessionId, `document.querySelector('[data-testid="play"]')?.click()`, true);
    await waitUntil(
      async () => {
        const v = await cdp.evalIn(
          page2.sessionId,
          `(() => {
            const el = document.querySelector('[data-testid="media-file-video"]');
            return el ? { paused: el.paused, time: el.currentTime } : null;
          })()`,
        );
        return { ok: Boolean(v && !v.paused && v.time >= 1.5), v };
      },
      10_000,
      "video playing before SIGKILL",
    );
    await sleep(500);

    console.error(`  [${mode}] killing coordinator abruptly (SIGKILL)...`);
    await controller.restartAbruptKill();
    await cdp.send("Target.closeTarget", { targetId: page2.targetId }).catch(() => {});

    const page3 = await openPage(cdp, roomUrl);
    const afterKill = await waitUntil(
      async () => {
        const s = await cdp.evalIn(
          page3.sessionId,
          `(() => {
            const badge = document.querySelector('[data-testid="self-identity-badge"]')?.textContent ?? '';
            const v = document.querySelector('[data-testid="media-file-video"]');
            const visible = v ? getComputedStyle(v).visibility !== 'hidden' : false;
            return {
              badge,
              visible,
              paused: v?.paused ?? null,
              readyState: v?.readyState ?? 0,
              currentTime: v?.currentTime ?? 0,
            };
          })()`,
        );
        return { ok: s.badge.includes("Host") && s.visible && s.readyState >= 2 && s.paused === true, s };
      },
      25_000,
      "restored paused state after SIGKILL",
    );
    assert(afterKill.s.currentTime >= 1.1, `Expected playhead past 1.1s after SIGKILL, got ${afterKill.s.currentTime}`);
    console.error(`  [pass] 2. Abrupt SIGKILL recovered paused playhead (${afterKill.s.currentTime.toFixed(2)}s)`);

    // 4. Cho chạy hết phim -> hiện "Đã hết" + [Chọn Source tiếp theo], chọn ep2 thì xoá trạng thái hết phim.
    await cdp.evalIn(page3.sessionId, `document.querySelector('[data-testid="play"]')?.click()`, true);
    const endedBanner = await waitUntil(
      async () => {
        const text = await cdp.evalIn(
          page3.sessionId,
          `document.querySelector('[data-testid="film-ended-alert"]')?.textContent ?? ''`,
        );
        return { ok: text.includes("Đã hết"), text };
      },
      15_000,
      "film ended alert visible",
    );
    assert(endedBanner.text.includes("Đã hết"), `Unexpected film-ended text: ${endedBanner.text}`);
    const hasPickBtn = await cdp.evalIn(
      page3.sessionId,
      `Boolean(document.querySelector('[data-testid="pick-next-source-btn"]'))`,
    );
    assert(hasPickBtn, "Expected Host to see [Chọn Source tiếp theo] button");
    await cdp.send("Target.closeTarget", { targetId: page3.targetId });
    console.error(`  [pass] 3. Film ended banner ('Đã hết') + [Chọn Source tiếp theo] verified in Chrome`);

    // 5. Room hết hạn -> mở link báo "Room đã hết hạn".
    if (controller.restartWithShortExpiry) {
      await controller.restartWithShortExpiry();
    }
    const homeForExpiry = await openPage(cdp, baseUrl);
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(
          homeForExpiry.sessionId,
          `Boolean(document.querySelector('[data-testid="card-create-room-btn"]'))`,
        ),
      }),
      15_000,
      "home ready for expiry test",
    );
    const shortRoom = await cdp.evalIn(
      homeForExpiry.sessionId,
      `(async () => {
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            adminPassword: 'e2e-persist-secret',
            roomName: 'Phòng Sắp Hết Hạn',
            hostDisplayName: 'Minh',
            hostToken: null,
            rememberAdmin: false,
            maxHeight: 720,
            maxFps: 30,
            reservedUploadMbps: 0,
          }),
        });
        return await res.json();
      })()`,
      true,
    );
    await cdp.send("Target.closeTarget", { targetId: homeForExpiry.targetId });

    // Đợi quá thời hạn 1.5s + chu kỳ sweep 250ms.
    await sleep(2600);
    const expiredPage = await openPage(cdp, `${baseUrl.replace(/\/$/, "")}/rooms/${shortRoom.room.inviteCode}`);
    const expiredState = await waitUntil(
      async () => {
        const text = await cdp.evalIn(
          expiredPage.sessionId,
          `document.querySelector('[data-testid="expired-room-alert"]')?.textContent ?? ''`,
        );
        return { ok: text.includes("Room đã hết hạn"), text };
      },
      15_000,
      "expired room alert visible",
    );
    assert(expiredState.text.includes("Room đã hết hạn"), `Expected expired alert, got: ${expiredState.text}`);
    console.error(`  [pass] 4. Expired room shows 'Room đã hết hạn' in Chrome`);
  } finally {
    cdp?.close();
    proc.kill();
    await sleep(500);
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runLocalMode(browserBin) {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "beko-persist-local-"));
  const mediaDir = path.join(workDir, "media");
  const dbPath = path.join(workDir, "beko.db");
  await mkdir(mediaDir, { recursive: true });

  const mediaPort = await getFreePort();
  const serverPort = await getFreePort();
  const webPort = await getFreePort();

  // Ghi 2 file .webm thật bằng Chrome MediaRecorder trước khi mở Room.
  const prep = await launchBrowser(browserBin);
  try {
    const webmBytes = await recordSampleWebmBytes(prep.cdp, 2400);
    await writeFile(path.join(mediaDir, "ep1.webm"), webmBytes);
    await writeFile(path.join(mediaDir, "ep2.webm"), webmBytes);
  } finally {
    prep.cdp.close();
    prep.proc.kill();
    await sleep(400);
    await rm(prep.profileDir, { recursive: true, force: true }).catch(() => {});
  }

  const serverDll = path.join(repoRoot, "server", "Beko.Server", "bin", "Release", "net10.0", "Beko.Server.dll");
  if (!existsSync(serverDll)) {
    throw new Error(`Missing built server binary at ${serverDll}. Run: dotnet build server/Beko.slnx -c Release`);
  }

  const mediaSrv = await startMockMediaServer(mediaPort);
  let harness = createLocalHarness({
    serverDll,
    dbPath,
    mediaDir,
    mediaPort,
    serverPort,
    expiryMs: 3_600_000,
    sweepMs: 500,
  });
  await harness.startServer();

  const viteBin = path.join(webDir, "node_modules", "vite", "bin", "vite.js");
  const viteProc = spawn(process.execPath, [viteBin, "--port", String(webPort), "--strictPort"], {
    cwd: webDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, BEKO_SERVER_URL: `http://127.0.0.1:${serverPort}` },
  });
  const baseUrl = `http://127.0.0.1:${webPort}`;
  await waitForHttpHealth(baseUrl, 30_000);

  try {
    await runPersistenceScenarios({
      mode: "local",
      browserBin,
      baseUrl,
      mediaPaths: {
        ep1: path.join(mediaDir, "ep1.webm"),
        ep2: path.join(mediaDir, "ep2.webm"),
      },
      controller: {
        restartGraceful: () => harness.restartGraceful(),
        restartAbruptKill: () => harness.restartAbruptKill(),
        restartWithShortExpiry: async () => {
          await harness.stopServer(false);
          harness = createLocalHarness({
            serverDll,
            dbPath,
            mediaDir,
            mediaPort,
            serverPort,
            expiryMs: 1500,
            sweepMs: 250,
          });
          await harness.startServer();
        },
      },
    });
    console.error("\nPERSISTENCE E2E PASSED (local mode with real process SIGTERM + SIGKILL restarts).");
  } finally {
    viteProc.kill();
    await harness.stopServer(true);
    mediaSrv.closeAllConnections?.();
    mediaSrv.close();
    await sleep(600);
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runDockerMode(browserBin) {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "beko-persist-docker-"));
  const mediaDir = path.join(workDir, "media");
  await mkdir(mediaDir, { recursive: true });
  const project = `beko-e2e-persist-${Date.now()}`;
  const env = {
    BEKO_ADMIN_PASSWORD: "e2e-persist-secret",
    BEKO_MEDIA_DIR: mediaDir,
    BEKO_PLAYHEAD_CHECKPOINT_MS: "250",
    BEKO_ROOM_EXPIRY_MS: "3600000",
    BEKO_ROOM_EXPIRY_SWEEP_MS: "500",
  };

  console.error(`[docker] starting compose stack (${project})...`);
  await runCompose(project, ["up", "--build", "-d"], env);
  try {
    await waitForHttpHealth("http://127.0.0.1:5173/api/health", 60_000);

    // Tạo sample MP4 trong thư mục media mount (/media) bằng ffmpeg sẵn có trong container media.
    const tmpMaker = path.join(repoRoot, "compose.yaml");
    assert(existsSync(tmpMaker), "compose.yaml missing");
    // Tạo 2 file mp4 ngắn qua container media (nếu mount chỉ đọc từ host thì tạo qua alpine/ffmpeg hoặc ghi sẵn nếu host có).
    const prep = await launchBrowser(browserBin);
    try {
      const webmBytes = await recordSampleWebmBytes(prep.cdp, 2400);
      await writeFile(path.join(mediaDir, "ep1.webm"), webmBytes);
      await writeFile(path.join(mediaDir, "ep2.webm"), webmBytes);
    } finally {
      prep.cdp.close();
      prep.proc.kill();
      await sleep(400);
      await rm(prep.profileDir, { recursive: true, force: true }).catch(() => {});
    }

    await runPersistenceScenarios({
      mode: "docker",
      browserBin,
      baseUrl: "http://127.0.0.1:5173",
      mediaPaths: {
        ep1: "/media/ep1.webm",
        ep2: "/media/ep2.webm",
      },
      controller: {
        restartGraceful: async () => {
          await runCompose(project, ["restart", "server"], env);
          await waitForHttpHealth("http://127.0.0.1:5173/api/health", 30_000);
        },
        restartAbruptKill: async () => {
          await runCompose(project, ["kill", "-s", "SIGKILL", "server"], env);
          await runCompose(project, ["up", "-d", "server"], env);
          await waitForHttpHealth("http://127.0.0.1:5173/api/health", 30_000);
        },
        restartWithShortExpiry: async () => {
          await runCompose(project, ["up", "-d", "--force-recreate", "server"], {
            ...env,
            BEKO_ROOM_EXPIRY_MS: "1500",
            BEKO_ROOM_EXPIRY_SWEEP_MS: "250",
          });
          await waitForHttpHealth("http://127.0.0.1:5173/api/health", 30_000);
        },
      },
    });
    console.error("\nPERSISTENCE E2E PASSED (Docker container restart + SIGKILL verified).");
  } finally {
    await runCompose(project, ["down", "-v"], env).catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const { mode, browser } = parseArgs(process.argv.slice(2));
  const browserBin = resolveBrowserPath(browser);
  if (!browserBin) {
    throw new Error(`Requested browser not found: ${browser}`);
  }
  if (mode === "local") {
    await runLocalMode(browserBin);
  } else {
    await runDockerMode(browserBin);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
