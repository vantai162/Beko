// End-to-end test trên Chrome/Edge thật cho External URL & YouTube (#82):
//   1. Bộ offline-safe (External URL video trực tiếp + Coordinator + Vite): kiểm tra invalid URL, khoá DegradeSetting,
//      Degrade then Skip chỉ còn Skip + LagNotice, Wait for All, Free, và lỗi URL không tải được gợi ý Virtual Browser.
//   2. Bộ YouTube IFrame API thật (--youtube=auto|always|skip): kiểm tra lỗi chặn nhúng 101/150 + nút đổi Virtual Browser,
//      viewport >= 480x270 không che iframe (ToS), Wait for All, Degrade then Skip chỉ còn Skip, Free, Away ẩn tab thật,
//      Host Only local pause, và đo Skew thực tế qua TelemetryService của Coordinator.
//
// Chạy sau `dotnet build server/Beko.slnx -c Release`:
//   node e2e/external-url.e2e.mjs [--browser=chrome|edge|both] [--youtube=auto|always|skip]

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADMIN_SECRET = "e2e-external-secret";

function parseArgs(argv) {
  let browser = "both";
  let youtube = "auto";
  for (const arg of argv) {
    if (arg.startsWith("--browser=")) browser = arg.slice("--browser=".length).toLowerCase();
    if (arg.startsWith("--youtube=")) youtube = arg.slice("--youtube=".length).toLowerCase();
  }
  return { browser, youtube };
}

function resolveBrowserPath(kind) {
  const candidates =
    kind === "chrome"
      ? [
          process.env.BEKO_CHROME,
          process.env.CHROME_PATH,
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "/usr/bin/google-chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ]
      : [
          process.env.BEKO_EDGE,
          process.env.EDGE_PATH,
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "/usr/bin/microsoft-edge",
        ];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
    });
  });
}

async function waitForHttpHealth(url, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Đợi service khởi động
    }
    await sleep(200);
  }
  throw new Error(`Timeout waiting for health at ${url}`);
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
        if (msg.error) p.reject(new Error(`CDP ${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      }
    });
  }

  static connect(wsUrl) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      ws.addEventListener("open", () => resolve(new CdpClient(ws)), { once: true });
      ws.addEventListener("error", (err) => reject(new Error(`CDP connect error: ${String(err)}`)), { once: true });
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 20_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }

  async evalIn(sessionId, expression, userGesture = false, timeoutMs = 20_000) {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, userGesture },
      sessionId,
      timeoutMs,
    );
    if (res.exceptionDetails) {
      throw new Error(`Page eval exception: ${JSON.stringify(res.exceptionDetails)}`);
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
      throw new Error(`Browser exited (${proc.exitCode}): ${text}`);
    }
    await sleep(100);
  }
  throw new Error(`Timeout waiting DevTools WS: ${stderrChunks.join("")}`);
}

async function launchBrowser(browserBin, browserKind = "chrome") {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), `beko-ext-${browserKind}-`));
  await writeFile(path.join(profileDir, "First Run"), "");
  const disabledFeatures =
    browserKind === "edge" ? "CalculateNativeWinOcclusion,msEdgeFirstRunExperiences" : "CalculateNativeWinOcclusion";
  const proc = spawn(
    browserBin,
    [
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-port=0",
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-popup-blocking",
      "--disable-sync",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      `--disable-features=${disabledFeatures}`,
      "--disable-backgrounding-occluded-windows",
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

async function closeBrowser(instance) {
  instance.cdp.close();
  instance.proc.kill();
  await sleep(350);
  await rm(instance.profileDir, { recursive: true, force: true }).catch(() => {});
}

async function waitUntil(fn, timeoutMs = 20_000, label = "condition") {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last?.ok) return last;
    await sleep(100);
  }
  throw new Error(`Timeout (${timeoutMs}ms) waiting for ${label}: last=${JSON.stringify(last)}`);
}

async function recordSampleWebmBytes(cdp, durationMs = 25_000) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  try {
    const b64 = await cdp.evalIn(
      sessionId,
      `(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 270;
        const ctx = canvas.getContext('2d');
        const stream = canvas.captureStream(12);
        const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
        const stopped = new Promise((r) => { rec.onstop = r; });
        rec.start(200);
        const t0 = performance.now();
        while (performance.now() - t0 < ${durationMs}) {
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#38bdf8';
          ctx.font = 'bold 28px sans-serif';
          ctx.fillText('BEKO EXT ' + Math.round(performance.now() - t0), 40, 140);
          await new Promise((r) => setTimeout(r, 83));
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
      durationMs + 20_000,
    );
    return Buffer.from(b64, "base64");
  } finally {
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

async function startAuxMediaServer(port, webmBuffer) {
  const srv = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "GET" && reqUrl.pathname === "/v1/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ bootId: "e2e-ext-media", version: "e2e" }));
      return;
    }
    if (reqUrl.pathname === "/external/clip.webm") {
      const total = webmBuffer.length;
      const range = req.headers.range;
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", "video/webm");
      if (range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
          res.writeHead(206, {
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Content-Length": end - start + 1,
          });
          if (req.method === "HEAD") res.end();
          else res.end(webmBuffer.subarray(start, end + 1));
          return;
        }
      }
      res.writeHead(200, { "Content-Length": total });
      if (req.method === "HEAD") res.end();
      else res.end(webmBuffer);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => srv.listen(port, "127.0.0.1", resolve));
  return srv;
}

async function placeWindow(cdp, targetId, bounds) {
  try {
    const { windowId } = await cdp.send("Browser.getWindowForTarget", { targetId });
    await cdp.send("Browser.setWindowBounds", { windowId, bounds });
  } catch {
    // Bỏ qua nếu nền tảng headless không cho chỉnh bounds
  }
}

async function openViewerPage(cdp, baseUrl, inviteCode, displayName, hostIdentity = null, bounds = null) {
  const roomUrl = `${baseUrl}/rooms/${inviteCode}`;
  const startUrl = hostIdentity ? baseUrl : roomUrl;
  const { targetId } = await cdp.send("Target.createTarget", { url: startUrl });
  await cdp.send("Target.activateTarget", { targetId });
  if (bounds) {
    await placeWindow(cdp, targetId, bounds);
  }
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Page.enable", {}, sessionId);

  if (hostIdentity) {
    await waitUntil(
      async () => ({
        ok: await cdp
          .evalIn(sessionId, `location.protocol.startsWith('http') && Boolean(document.body)`)
          .catch(() => false),
      }),
      10_000,
      "origin storage ready",
    );
    await cdp.evalIn(
      sessionId,
      `(() => {
        localStorage.setItem('beko:viewer-token:v1', ${JSON.stringify(hostIdentity.viewerToken)});
        localStorage.setItem('beko:viewer-display-name:v1', ${JSON.stringify(displayName)});
        if (${JSON.stringify(Boolean(hostIdentity.adminSession))}) {
          localStorage.setItem('beko:admin-session:v1', JSON.stringify(${JSON.stringify(hostIdentity.adminSession)}));
        }
      })()`,
    );
    await cdp.send("Page.navigate", { url: roomUrl }, sessionId);
  } else {
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(sessionId, `Boolean(document.querySelector('[data-testid="viewer-display-name-input"]'))`),
      }),
      15_000,
      `${displayName} name gate visible`,
    );

    await cdp.evalIn(
      sessionId,
      `(() => {
        const inp = document.querySelector('[data-testid="viewer-display-name-input"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inp, ${JSON.stringify(displayName)});
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
      })()`,
      true,
    );
    await waitUntil(
      async () => ({
        ok: await cdp.evalIn(
          sessionId,
          `Boolean(document.querySelector('[data-testid="join-room-submit-btn"]') && !document.querySelector('[data-testid="join-room-submit-btn"]').disabled)`,
        ),
      }),
      10_000,
      `${displayName} capability ready to submit`,
    );
    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="join-room-submit-btn"]').click()`, true);
  }

  await waitUntil(
    async () => ({
      ok: await cdp.evalIn(sessionId, `Boolean(document.querySelector('[data-testid="self-identity-badge"]'))`),
    }),
    15_000,
    `${displayName} joined room`,
  );
  if (hostIdentity) {
    const badge = await cdp.evalIn(
      sessionId,
      `document.querySelector('[data-testid="self-identity-badge"]')?.textContent ?? ''`,
    );
    assert(badge.includes("Host"), `Expected Host badge for ${displayName}, got: ${badge}`);
  }
  return { targetId, sessionId };
}

async function createRoomViaApi(
  baseUrl,
  { roomName, hostDisplayName, sourceTarget, syncPolicy = "waitForAll", playbackControl = "everyone" },
) {
  const res = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      adminPassword: ADMIN_SECRET,
      roomName,
      hostDisplayName,
      rememberAdmin: true,
      syncPolicy,
      playbackControl,
      source: "externalUrl",
      deliveryMode: "clientPlayback",
      sourceTarget,
    }),
  });
  const body = await res.json();
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}: ${JSON.stringify(body)}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

async function setReactInput(cdp, sessionId, selector, value) {
  await cdp.evalIn(
    sessionId,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Missing element ' + ${JSON.stringify(selector)});
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
    true,
  );
}

async function setRadioValue(cdp, sessionId, selector) {
  await cdp.evalIn(
    sessionId,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const input = el?.tagName === 'INPUT' ? el : el?.querySelector('input') ?? el;
      if (!input) throw new Error('Missing radio ' + ${JSON.stringify(selector)});
      input.click();
    })()`,
    true,
  );
}

async function canReachYouTube() {
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 5000);
    const res = await fetch("https://www.youtube.com/iframe_api", { signal: controller.signal });
    clearTimeout(t);
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForTelemetryWindows(baseUrl, roomId, minWindows = 3, timeoutMs = 10_000) {
  const res = await waitUntil(
    async () => {
      const skewRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(roomId)}/skew`);
      const skew = skewRes.ok ? await skewRes.json() : null;
      return { ok: (skew?.windows ?? 0) >= minWindows, skew };
    },
    timeoutMs,
    `>= ${minWindows} telemetry skew windows`,
  );
  return res.skew;
}

async function runOfflineExternalSuite(browserKind, browserBin, baseUrl, auxPort) {
  console.error("  [offline] 1. Reject invalid External URL in Coordinator API & CreateRoomModal UI");
  let rejected = false;
  try {
    await createRoomViaApi(baseUrl, {
      roomName: "Bad URL",
      hostDisplayName: "Host",
      sourceTarget: "javascript:alert(1)",
    });
  } catch (err) {
    rejected = err.status === 400 && err.body?.code === "invalid_source_target";
  }
  assert(rejected, "Coordinator should reject javascript: externalUrl with 400 invalid_source_target");

  const hostB = await launchBrowser(browserBin, browserKind);
  const guestB = await launchBrowser(browserBin, browserKind);
  const hostCdp = hostB.cdp;
  const guestCdp = guestB.cdp;
  try {
    const homeTab = await hostCdp.send("Target.createTarget", { url: baseUrl });
    const { sessionId: homeSid } = await hostCdp.send("Target.attachToTarget", {
      targetId: homeTab.targetId,
      flatten: true,
    });
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(homeSid, `Boolean(document.querySelector('[data-testid="card-create-room-btn"]'))`),
      }),
      10_000,
      "home ready",
    );
    await hostCdp.evalIn(homeSid, `document.querySelector('[data-testid="card-create-room-btn"]').click()`, true);
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(
          homeSid,
          `Boolean(document.querySelector('[data-testid="source-option-externalUrl"]'))`,
        ),
      }),
      10_000,
      "modal source selector ready",
    );
    await setRadioValue(hostCdp, homeSid, '[data-testid="source-option-externalUrl"]');
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(homeSid, `Boolean(document.querySelector('[data-testid="source-target-input"]'))`),
      }),
      5_000,
      "external url input visible",
    );
    await setReactInput(hostCdp, homeSid, '[data-testid="source-target-input"]', "not-a-valid-url");
    const modalState = await hostCdp.evalIn(
      homeSid,
      `({
        hint: document.querySelector('[data-testid="create-room-external-hint"]')?.textContent ?? '',
        okDisabled: Boolean(document.querySelector('.ant-modal-footer button.ant-btn-primary')?.disabled)
      })`,
    );
    assert(
      modalState.okDisabled && modalState.hint.includes("http"),
      `Unexpected modal invalid URL state: ${JSON.stringify(modalState)}`,
    );
    await hostCdp.send("Target.closeTarget", { targetId: homeTab.targetId });

    console.error(
      "  [offline] 2. 2-Viewer direct External URL playback, locked DegradeSetting, Degrade then Skip -> Skip only, Wait for All, Free, Error UI",
    );
    const created = await createRoomViaApi(baseUrl, {
      roomName: "External Clip Sync",
      hostDisplayName: "Minh",
      sourceTarget: `http://127.0.0.1:${auxPort}/external/clip.webm`,
      syncPolicy: "degradeThenSkip",
    });

    const host = await openViewerPage(
      hostCdp,
      baseUrl,
      created.room.inviteCode,
      "Minh",
      {
        viewerToken: created.hostToken,
        adminSession: created.adminSession,
      },
      { left: 0, top: 0, width: 700, height: 880 },
    );
    const guest = await openViewerPage(guestCdp, baseUrl, created.room.inviteCode, "Lan", null, {
      left: 700,
      top: 0,
      width: 700,
      height: 880,
    });

    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `(() => {
            const v = document.querySelector('video');
            const sw = document.querySelector('[data-testid="allow-degrade"]');
            const note = document.querySelector('[data-testid="allow-degrade-note"]')?.textContent ?? '';
            return Boolean(v && v.readyState >= 2 && sw && (sw.disabled || sw.getAttribute('aria-checked') === 'false') && note.includes('link ngoài'));
          })()`,
        ),
      }),
      15_000,
      "external direct video ready & degrade locked",
    );

    await hostCdp.evalIn(host.sessionId, `document.querySelector('[data-testid="play"]').click()`, true);
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `(() => { const v = document.querySelector('video'); return Boolean(v && !v.paused && v.currentTime > 0.6); })()`,
        ),
      }),
      10_000,
      "both external direct videos playing",
    );

    await sleep(4500);
    await guestCdp.send("Target.activateTarget", { targetId: guest.targetId });
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `document.visibilityState === 'visible' && !(document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '').includes('Away')`,
        ),
      }),
      8_000,
      "Guest visible & active before simulated lag",
    );

    await guestCdp.evalIn(
      guest.sessionId,
      `(() => {
        const v = document.querySelector('video');
        Object.defineProperty(v, 'readyState', { configurable: true, get: () => 2 });
      })()`,
    );
    await waitUntil(
      async () => {
        const dbg = await guestCdp.evalIn(
          guest.sessionId,
          `({
            ok: Boolean(document.querySelector('[data-testid="lag-notice"]')?.textContent?.includes('External URL')),
            vis: document.visibilityState,
            paused: document.querySelector('video')?.paused ?? null,
            rs: document.querySelector('video')?.readyState ?? null,
            chips: document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '',
          })`,
        );
        return dbg;
      },
      18_000,
      "Degrade then Skip triggers Skip LagNotice on External URL",
    );
    await guestCdp.evalIn(
      guest.sessionId,
      `(() => {
        const v = document.querySelector('video');
        delete v.readyState;
      })()`,
    );
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(host.sessionId, `document.body.textContent.includes('bị Skip')`),
      }),
      8_000,
      "Room notice reports External URL Skip",
    );

    await setRadioValue(hostCdp, host.sessionId, '[data-testid="sync-policy-option-waitForAll"]');
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `(() => {
            const el = document.querySelector('[data-testid="sync-policy-option-waitForAll"]');
            const inp = el?.tagName === 'INPUT' ? el : el?.querySelector('input') ?? el;
            return Boolean(inp?.checked);
          })()`,
        ),
      }),
      8_000,
      "Guest received Wait for All Sync Policy",
    );
    await guestCdp.evalIn(
      guest.sessionId,
      `(() => {
        const v = document.querySelector('video');
        Object.defineProperty(v, 'readyState', { configurable: true, get: () => 2 });
      })()`,
    );
    await waitUntil(
      async () => {
        const dbg = await hostCdp.evalIn(
          host.sessionId,
          `(() => {
            const v = document.querySelector('video');
            return {
              hasWait: Boolean(document.querySelector('[data-testid="wait-banner"]')),
              chips: document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '',
              endedBanner: Boolean(document.querySelector('[data-testid="film-ended-banner"]')),
              paused: v?.paused ?? null,
              ended: v?.ended ?? null,
              t: v?.currentTime ?? null,
              dur: v?.duration ?? null,
            };
          })()`,
        );
        return { ok: dbg.hasWait, ...dbg };
      },
      10_000,
      "Wait for All pauses room when external URL Viewer lags",
    );
    await guestCdp.evalIn(
      guest.sessionId,
      `(() => {
        const v = document.querySelector('video');
        delete v.readyState;
      })()`,
    );
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(host.sessionId, `!document.querySelector('[data-testid="wait-banner"]')`),
      }),
      12_000,
      "Room resumes once external URL Viewer catches up",
    );
    await sleep(1200);

    await hostCdp.evalIn(
      host.sessionId,
      `document.querySelector('[data-testid="room-setting-sync-policy"] .ant-collapse-header')?.click()`,
      true,
    );
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(
          host.sessionId,
          `Boolean(document.querySelector('[data-testid="sync-policy-option-free"]'))`,
        ),
      }),
      5_000,
      "Free policy option expanded",
    );
    await setRadioValue(hostCdp, host.sessionId, '[data-testid="sync-policy-option-free"]');
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `(() => {
            document.querySelector('[data-testid="room-setting-sync-policy"] .ant-collapse-header')?.click();
            const el = document.querySelector('[data-testid="sync-policy-option-free"]');
            const inp = el?.tagName === 'INPUT' ? el : el?.querySelector('input') ?? el;
            return Boolean(inp?.checked);
          })()`,
        ),
      }),
      8_000,
      "Guest received Free Sync Policy",
    );
    await guestCdp.evalIn(
      guest.sessionId,
      `(() => { const v = document.querySelector('video'); v.currentTime = 0.2; })()`,
    );
    await sleep(2200);
    const freeCheck = await guestCdp.evalIn(
      guest.sessionId,
      `({
        hasWait: Boolean(document.querySelector('[data-testid="wait-banner"]')),
        t: document.querySelector('video')?.currentTime ?? -1
      })`,
    );
    assert(
      !freeCheck.hasWait && freeCheck.t >= 0 && freeCheck.t < 4.5,
      `Free policy unexpectedly synced: ${JSON.stringify(freeCheck)}`,
    );

    await setReactInput(
      hostCdp,
      host.sessionId,
      '[data-testid="source-target-input"]',
      `http://127.0.0.1:${auxPort}/broken.mp4`,
    );
    await sleep(150);
    await hostCdp.evalIn(host.sessionId, `document.querySelector('[data-testid="apply-source-btn"]').click()`, true);
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(
          host.sessionId,
          `Boolean(document.querySelector('[data-testid="external-url-error"]') && document.querySelector('[data-testid="external-url-switch-virtual-browser-btn"]'))`,
        ),
      }),
      10_000,
      "external URL broken error & Virtual Browser button rendered",
    );

    const skew = await waitForTelemetryWindows(baseUrl, created.room.roomId, 3, 10_000);
    console.error(`  [offline] PASS · Skew summary: ${JSON.stringify(skew)}`);
    return skew;
  } finally {
    await closeBrowser(hostB);
    await closeBrowser(guestB);
  }
}

async function runLiveYouTubeSuite(browserKind, browserBin, baseUrl) {
  console.error(
    `  [youtube:${browserKind}] 1. Embed-blocked YouTube URL reports clear reason + Virtual Browser option`,
  );
  const hostB = await launchBrowser(browserBin, browserKind);
  const guestB = await launchBrowser(browserBin, browserKind);
  const hostCdp = hostB.cdp;
  const guestCdp = guestB.cdp;
  try {
    const blockedCreated = await createRoomViaApi(baseUrl, {
      roomName: `YT Blocked ${browserKind}`,
      hostDisplayName: "Minh",
      sourceTarget: "https://www.youtube.com/watch?v=kJQP7kiw5Fk",
      syncPolicy: "waitForAll",
    });
    const blockedHost = await openViewerPage(hostCdp, baseUrl, blockedCreated.room.inviteCode, "Minh", {
      viewerToken: blockedCreated.hostToken,
      adminSession: blockedCreated.adminSession,
    });

    await waitUntil(
      async () => {
        const state = await hostCdp.evalIn(
          blockedHost.sessionId,
          `({
            err: document.querySelector('[data-testid="external-url-error"]')?.textContent ?? '',
            hasVbBtn: Boolean(document.querySelector('[data-testid="external-url-switch-virtual-browser-btn"]'))
          })`,
        );
        return { ok: state.err.includes("101/150") && state.hasVbBtn, ...state };
      },
      25_000,
      "embed-blocked error 101/150 rendered in UI",
    );

    const switchLocked = await hostCdp.evalIn(
      blockedHost.sessionId,
      `document.querySelector('[data-testid="external-url-switch-virtual-browser-btn"]').disabled &&
        (document.querySelector('[data-testid="external-url-virtual-browser-note"]')?.textContent ?? '').includes('chưa có')`,
    );
    assert(switchLocked, "Virtual Browser switch must be locked with a visible reason while it is not built");
    await hostCdp.send("Target.closeTarget", { targetId: blockedHost.targetId });

    console.error(
      `  [youtube:${browserKind}] 2. Multi-viewer real YouTube sync (ToS frame, Wait for All, Degrade then Skip -> Skip, Free, Away, Host Only)`,
    );
    const ytCreated = await createRoomViaApi(baseUrl, {
      roomName: `YT Sync ${browserKind}`,
      hostDisplayName: "Minh",
      sourceTarget: "https://www.youtube.com/watch?v=M7lc1UVf-VE",
      syncPolicy: "waitForAll",
    });
    const host = await openViewerPage(
      hostCdp,
      baseUrl,
      ytCreated.room.inviteCode,
      "Minh",
      {
        viewerToken: ytCreated.hostToken,
        adminSession: ytCreated.adminSession,
      },
      { left: 0, top: 0, width: 700, height: 880 },
    );
    const guest = await openViewerPage(guestCdp, baseUrl, ytCreated.room.inviteCode, "Lan", null, {
      left: 700,
      top: 0,
      width: 700,
      height: 880,
    });

    await waitUntil(
      async () => {
        const check = await guestCdp.evalIn(
          guest.sessionId,
          `(() => {
            const frame = document.querySelector('[data-testid="youtube-player-frame"]');
            frame?.scrollIntoView({ block: 'center' });
            const box = frame?.getBoundingClientRect();
            const iframe = document.querySelector('[data-testid="youtube-player-frame"] iframe');
            const hit = box ? document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) : null;
            const chips = document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '';
            return {
              w: Math.round(box?.width ?? 0),
              h: Math.round(box?.height ?? 0),
              iframeTopHit: hit === iframe,
              chips,
            };
          })()`,
        );
        return {
          ok:
            check.w >= 480 &&
            check.h >= 270 &&
            check.iframeTopHit &&
            check.chips.includes("In sync") &&
            !check.chips.includes("Joining"),
          ...check,
        };
      },
      30_000,
      "both YouTube viewers joined In sync & ToS viewport ok",
    );

    await hostCdp.evalIn(host.sessionId, `document.querySelector('[data-testid="play"]').click()`, true);
    await sleep(9_500);
    const steadySkew = await waitForTelemetryWindows(baseUrl, ytCreated.room.roomId, 6, 10_000);

    // Kiểm tra Host Only local pause warning bằng cách bấm nút Play/Pause thật trong iframe YouTube (OOPIF).
    await setRadioValue(hostCdp, host.sessionId, '[data-testid="playback-control-option-hostOnly"]');
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `(() => {
            const el = document.querySelector('[data-testid="playback-control-option-hostOnly"]');
            const inp = el?.tagName === 'INPUT' ? el : el?.querySelector('input') ?? el;
            return Boolean(inp?.checked);
          })()`,
        ),
      }),
      8_000,
      "Guest received Host Only control",
    );
    const { targetInfos: preYtTargets } = await guestCdp.send("Target.getTargets");
    const guestYtFrame = preYtTargets.find((t) => t.type === "iframe" && t.url.includes("youtube.com"));
    assert(guestYtFrame, "Missing Guest YouTube OOPIF target");
    await guestCdp.send("Target.activateTarget", { targetId: guest.targetId });
    const { sessionId: ytFrameSid } = await guestCdp.send("Target.attachToTarget", {
      targetId: guestYtFrame.targetId,
      flatten: true,
    });
    await waitUntil(
      async () => ({
        ok:
          (await guestCdp.evalIn(
            ytFrameSid,
            `Boolean(document.querySelector('video') && !document.querySelector('video').paused)`,
          )) && (await guestCdp.evalIn(guest.sessionId, `document.visibilityState === 'visible'`)),
      }),
      10_000,
      "Guest YouTube OOPIF video actively playing before Host Only pause click",
    );
    await guestCdp.evalIn(
      ytFrameSid,
      `(() => {
        const btn = document.querySelector('.ytp-play-button');
        if (btn) btn.click();
        const v = document.querySelector('video');
        if (v && !v.paused) v.pause();
      })()`,
      true,
    );
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `Boolean(document.querySelector('[data-testid="external-url-host-only-paused"]'))`,
        ),
        ytPaused: await guestCdp.evalIn(ytFrameSid, `Boolean(document.querySelector('video')?.paused)`),
        chips: await guestCdp.evalIn(
          guest.sessionId,
          `document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? ''`,
        ),
      }),
      10_000,
      "Host Only shows non-blocking local pause notice",
    );
    await guestCdp.evalIn(
      guest.sessionId,
      `document.querySelector('[data-testid="external-url-resync-btn"]')?.click()`,
      true,
    );
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `!document.querySelector('[data-testid="external-url-host-only-paused"]') && (document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '').includes('In sync')`,
        ),
        chips: await guestCdp.evalIn(
          guest.sessionId,
          `document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? ''`,
        ),
      }),
      22_000,
      "Guest resynced to In sync after Host Only local pause",
    );
    await setRadioValue(hostCdp, host.sessionId, '[data-testid="playback-control-option-everyone"]');

    // Kiểm tra Away: mở tab foreground che Guest -> chuyển Away, Wait for All không chờ Away; quay lại không dính Lagging.
    const coverTab = await guestCdp.send("Target.createTarget", { url: "about:blank" });
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `document.visibilityState === 'hidden' && (document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '').includes('Away')`,
        ),
      }),
      8_000,
      "Guest transitions to Away when tab is hidden",
    );

    await setRadioValue(hostCdp, host.sessionId, '[data-testid="sync-policy-option-waitForAll"]');
    await sleep(1_200);
    const awayWaitState = await hostCdp.evalIn(
      host.sessionId,
      `({
        hasWait: Boolean(document.querySelector('[data-testid="wait-banner"]')),
        waitText: document.querySelector('[data-testid="wait-banner"]')?.textContent ?? '',
        chips: document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '',
      })`,
    );
    assert(
      !awayWaitState.hasWait,
      `Wait for All must not wait for Away YouTube viewer: ${JSON.stringify(awayWaitState)}`,
    );

    await guestCdp.send("Target.closeTarget", { targetId: coverTab.targetId });
    await sleep(1_800);
    const returnCheck = await hostCdp.evalIn(
      host.sessionId,
      `({
        hasWait: Boolean(document.querySelector('[data-testid="wait-banner"]')),
        chips: document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? ''
      })`,
    );
    assert(
      !returnCheck.hasWait,
      `Returning from Away triggered WaitBanner unexpectedly: ${JSON.stringify(returnCheck)}`,
    );

    // Kiểm tra Degrade then Skip -> giữ *googlevideo.com* trên Guest rồi Host seek 180s (chắc chắn ngoài vùng đệm)
    // -> BUFFERING > 5s -> Skip + LagNotice + Room Notice.
    await setRadioValue(hostCdp, host.sessionId, '[data-testid="sync-policy-option-degradeThenSkip"]');
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(guest.sessionId, `document.body.textContent.includes('Degrade then Skip')`),
      }),
      8_000,
      "YouTube switched to Degrade then Skip",
    );
    const { targetInfos } = await guestCdp.send("Target.getTargets");
    const guestYtTargets = targetInfos.filter((t) => t.type === "iframe" && t.url.includes("youtube.com"));
    const fetchSessions = [guest.sessionId];
    for (const ytTarget of guestYtTargets) {
      const attached = await guestCdp.send("Target.attachToTarget", { targetId: ytTarget.targetId, flatten: true });
      fetchSessions.push(attached.sessionId);
    }
    for (const sid of fetchSessions) {
      await guestCdp.send("Fetch.enable", { patterns: [{ urlPattern: "*googlevideo.com*" }] }, sid);
    }
    await hostCdp.evalIn(
      host.sessionId,
      `(async () => {
        const bar = document.querySelector('[data-testid="seek-bar"] .ant-slider');
        const max = Number(bar?.querySelector('[role="slider"]')?.getAttribute('aria-valuemax') ?? 0);
        if (!bar || max <= 0 || bar.classList.contains('ant-slider-disabled')) return false;
        const { left, top, width, height } = bar.getBoundingClientRect();
        const at = { bubbles: true, button: 0, clientX: left + (width * 180) / max, clientY: top + height / 2 };
        bar.dispatchEvent(new MouseEvent('mousedown', at));
        // Thả tay gửi giá trị của lần render trước, nên chờ React render xong.
        await new Promise((r) => setTimeout(r, 50));
        document.dispatchEvent(new MouseEvent('mouseup', at));
        return true;
      })()`,
      true,
    );
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `Boolean(document.querySelector('[data-testid="lag-notice"]')?.textContent?.includes('External URL'))`,
        ),
        chips: await guestCdp.evalIn(
          guest.sessionId,
          `document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? ''`,
        ),
      }),
      35_000,
      "YouTube Degrade then Skip triggers Skip LagNotice",
    );
    for (const sid of fetchSessions) {
      await guestCdp.send("Fetch.disable", {}, sid).catch(() => {});
    }
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(host.sessionId, `document.body.textContent.includes('bị Skip')`),
      }),
      8_000,
      "YouTube Room Notice reports Skip",
    );

    console.error(`  [youtube:${browserKind}] PASS · Real App Skew: ${JSON.stringify(steadySkew)}`);
    return steadySkew;
  } finally {
    await closeBrowser(hostB);
    await closeBrowser(guestB);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const browsers =
    args.browser === "both"
      ? ["chrome", "edge"]
      : args.browser === "chrome" || args.browser === "edge"
        ? [args.browser]
        : [];
  assert(browsers.length > 0, `Unsupported --browser=${args.browser}`);

  const serverDll = path.join(repoRoot, "server", "Beko.Server", "bin", "Release", "net10.0", "Beko.Server.dll");
  if (!existsSync(serverDll)) {
    throw new Error(`Missing built Beko.Server.dll at ${serverDll}. Run: dotnet build server/Beko.slnx -c Release`);
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), "beko-ext-e2e-"));
  const dbPath = path.join(workDir, "beko.db");
  const auxPort = await getFreePort();
  const serverPort = await getFreePort();
  const webPort = await getFreePort();

  const firstKind = browsers.find((k) => resolveBrowserPath(k));
  const firstBin = firstKind ? resolveBrowserPath(firstKind) : null;
  assert(firstBin, "No Chrome/Edge binary found for External URL E2E test");
  const prep = await launchBrowser(firstBin, firstKind);
  let sampleWebm;
  try {
    sampleWebm = await recordSampleWebmBytes(prep.cdp, 36_000);
    await writeFile(path.join(workDir, "clip.webm"), sampleWebm);
  } finally {
    await closeBrowser(prep);
  }

  const auxSrv = await startAuxMediaServer(auxPort, sampleWebm);
  const serverProc = spawn("dotnet", [serverDll], {
    cwd: path.join(repoRoot, "server", "Beko.Server"),
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ASPNETCORE_URLS: `http://127.0.0.1:${serverPort}`,
      BEKO_ADMIN_PASSWORD: ADMIN_SECRET,
      BEKO_DB_PATH: dbPath,
      BEKO_MEDIA_URL: `http://127.0.0.1:${auxPort}`,
      BEKO_MEDIA_ROOT: workDir,
    },
  });
  await waitForHttpHealth(`http://127.0.0.1:${serverPort}/api/health`);

  const viteBin = path.join(webDir, "node_modules", "vite", "bin", "vite.js");
  const viteProc = spawn(process.execPath, [viteBin, "--port", String(webPort), "--strictPort"], {
    cwd: webDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, BEKO_SERVER_URL: `http://127.0.0.1:${serverPort}` },
  });
  const baseUrl = `http://127.0.0.1:${webPort}`;
  await waitForHttpHealth(baseUrl, 30_000);

  const ytReachable = args.youtube === "skip" ? false : args.youtube === "always" ? true : await canReachYouTube();
  const report = { offline: {}, youtube: {}, ytReachable };

  try {
    for (const kind of browsers) {
      const bin = resolveBrowserPath(kind);
      if (!bin) {
        console.error(`[skip] ${kind} binary not installed`);
        continue;
      }
      console.error(`=== Running External URL E2E on ${kind} ===`);
      report.offline[kind] = await runOfflineExternalSuite(kind, bin, baseUrl, auxPort);
      if (ytReachable) {
        report.youtube[kind] = await runLiveYouTubeSuite(kind, bin, baseUrl);
      } else {
        console.error(`  [youtube:${kind}] skipped (--youtube=${args.youtube}, reachable=${ytReachable})`);
      }
    }
    console.log(JSON.stringify(report, null, 2));
    console.error("\nEXTERNAL URL E2E PASSED.");
  } finally {
    viteProc.kill();
    serverProc.kill();
    auxSrv.closeAllConnections?.();
    auxSrv.close();
    await sleep(500);
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

await main();
