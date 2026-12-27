// End-to-end test trên Chrome/Edge thật cho Away trong Room thật (/rooms/:inviteCode):
//   1. Route nháp /away đã bị gỡ (không còn AwayPlayerWorkspace).
//   2. Cài đặt Away hiện trong Room thật, khoá rõ lý do với External URL (không ép transcode / tách tiếng).
//   3. Ẩn tab -> chip chuyển Away (chỉ dùng thuật ngữ CONTEXT.md), Wait for All không chờ Viewer Away.
//   4. Quay về tab không báo nhầm "hình đã được giảm chất lượng" khi Beko không giảm chất lượng.
//   5. Tắt công tắc giảm hình khi Away -> ẩn tab vẫn vào trạng thái Away để Wait for All không chờ.
//
// Chạy sau `dotnet build server/Beko.slnx -c Release` (hoặc Debug):
//   node e2e/away.e2e.mjs [--browser both|chrome|edge]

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
const ADMIN_SECRET = "e2e-away-secret";

function parseArgs(argv) {
  const idx = argv.indexOf("--browser");
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1].toLowerCase();
  const eq = argv.find((a) => a.startsWith("--browser="));
  return eq ? eq.slice("--browser=".length).toLowerCase() : "both";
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

async function launchBrowser(browserBin, browserKind) {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), `beko-away-${browserKind}-`));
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

async function waitUntil(fn, timeoutMs = 15_000, label = "condition") {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last?.ok) return last;
    await sleep(100);
  }
  throw new Error(`Timeout (${timeoutMs}ms) waiting for ${label}: last=${JSON.stringify(last)}`);
}

async function recordSampleWebmBytes(cdp, durationMs = 18_000) {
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
          ctx.fillText('BEKO AWAY ' + Math.round(performance.now() - t0), 40, 140);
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
      res.end(JSON.stringify({ bootId: "e2e-away-media", version: "e2e" }));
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

async function createRoomViaApi(baseUrl, sourceTarget) {
  const res = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      adminPassword: ADMIN_SECRET,
      roomName: "Away Room E2E",
      hostDisplayName: "Minh",
      rememberAdmin: true,
      syncPolicy: "waitForAll",
      playbackControl: "everyone",
      source: "externalUrl",
      deliveryMode: "clientPlayback",
      sourceTarget,
    }),
  });
  const body = await res.json();
  assert(res.ok, `Create room failed: HTTP ${res.status} ${JSON.stringify(body)}`);
  return body;
}

async function openViewerPage(cdp, baseUrl, inviteCode, displayName, hostIdentity = null) {
  const roomUrl = `${baseUrl}/rooms/${inviteCode}`;
  const startUrl = hostIdentity ? baseUrl : roomUrl;
  const { targetId } = await cdp.send("Target.createTarget", { url: startUrl });
  await cdp.send("Target.activateTarget", { targetId });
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
        localStorage.setItem('beko:admin-session:v1', JSON.stringify(${JSON.stringify(hostIdentity.adminSession)}));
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
      `${displayName} join ready`,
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
  return { targetId, sessionId };
}

async function runBrowserE2E(browserKind, browserBin, baseUrl, auxPort) {
  console.error(`\n== Running Room Away E2E on ${browserKind} ==`);
  const hostB = await launchBrowser(browserBin, browserKind);
  const guestB = await launchBrowser(browserBin, browserKind);
  const hostCdp = hostB.cdp;
  const guestCdp = guestB.cdp;

  try {
    // 1. Route nháp /away đã bị gỡ.
    const draftTab = await hostCdp.send("Target.createTarget", { url: `${baseUrl}/away` });
    const { sessionId: draftSid } = await hostCdp.send("Target.attachToTarget", {
      targetId: draftTab.targetId,
      flatten: true,
    });
    await sleep(600);
    const draftCheck = await hostCdp.evalIn(
      draftSid,
      `({
        hasDraftBtn: Boolean(document.querySelector('[data-testid="away-play-btn"]')),
        hasDraftSelect: Boolean(document.querySelector('[data-testid="delivery-preset-select"]')),
        text: document.body?.textContent ?? '',
      })`,
    );
    assert(
      !draftCheck.hasDraftBtn &&
        !draftCheck.hasDraftSelect &&
        !draftCheck.text.includes("Đang hồi phục") &&
        !draftCheck.text.includes("Chờ Away"),
      `[${browserKind}] draft /away page should be removed: ${JSON.stringify(draftCheck)}`,
    );
    await hostCdp.send("Target.closeTarget", { targetId: draftTab.targetId });
    console.error(`  [pass] 1. Draft /away route removed`);

    // 2. Mở Room thật /rooms/:inviteCode với Wait for All và External URL direct video.
    const created = await createRoomViaApi(baseUrl, `http://127.0.0.1:${auxPort}/external/clip.webm`);
    const host = await openViewerPage(hostCdp, baseUrl, created.room.inviteCode, "Minh", {
      viewerToken: created.hostToken,
      adminSession: created.adminSession,
    });
    const guest = await openViewerPage(guestCdp, baseUrl, created.room.inviteCode, "Lan", null);

    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `Boolean(document.querySelector('[data-testid="away-settings-card"]') && document.querySelector('video')?.readyState >= 2)`,
        ),
      }),
      15_000,
      "Room Away settings card and video ready",
    );

    const cardSnap = await guestCdp.evalIn(
      guest.sessionId,
      `(() => {
        const text = (id) => document.querySelector('[data-testid="' + id + '"]')?.textContent?.trim() ?? '';
        const radioDisabled = (id) => {
          const el = document.querySelector('[data-testid="' + id + '"]');
          const inp = el?.matches?.('input') ? el : el?.querySelector?.('input');
          return Boolean(inp?.disabled || el?.closest?.('.ant-radio-wrapper-disabled'));
        };
        return {
          lowestDisabled: radioDisabled('away-mode-lowestVariant'),
          lowestReason: text('away-lock-reason-lowestVariant'),
          audioDisabled: radioDisabled('away-mode-audioOnly'),
          audioReason: text('away-lock-reason-audioOnly'),
          bodyText: document.body.textContent ?? '',
        };
      })()`,
    );
    assert(
      cardSnap.lowestDisabled && cardSnap.lowestReason.includes("External URL"),
      `Expected locked lowestVariant: ${JSON.stringify(cardSnap)}`,
    );
    assert(
      cardSnap.audioDisabled && cardSnap.audioReason.includes("External URL"),
      `Expected locked audioOnly: ${JSON.stringify(cardSnap)}`,
    );
    assert(
      !cardSnap.bodyText.includes("Đang hồi phục") && !cardSnap.bodyText.includes("Chờ Away"),
      "Non-glossary Away label appeared in Room",
    );
    console.error(`  [pass] 2. Away settings wired into real Room with locked reasons and glossary labels`);

    // 3. Bật phát, ẩn tab Guest -> chip Away, Wait for All không chờ Away; quay lại không báo nhầm breadcrumb.
    await hostCdp.evalIn(host.sessionId, `document.querySelector('[data-testid="play"]').click()`, true);
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `Boolean(document.querySelector('video') && !document.querySelector('video').paused)`,
        ),
      }),
      10_000,
      "Guest video playing",
    );

    const coverTab = await guestCdp.send("Target.createTarget", { url: "about:blank" });
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(
          host.sessionId,
          `(document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '').includes('Away')`,
        ),
      }),
      8_000,
      "Host sees Guest as Away when tab is hidden",
    );
    await sleep(1_200);
    const awayHostSnap = await hostCdp.evalIn(
      host.sessionId,
      `({
        hasWait: Boolean(document.querySelector('[data-testid="wait-banner"]')),
        chips: document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '',
      })`,
    );
    assert(!awayHostSnap.hasWait, `Wait for All must not wait for Away viewer: ${JSON.stringify(awayHostSnap)}`);

    await guestCdp.send("Target.closeTarget", { targetId: coverTab.targetId });
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(guest.sessionId, `document.visibilityState === 'visible'`),
      }),
      5_000,
      "Guest tab visible again",
    );
    await sleep(400);
    const returnSnap = await guestCdp.evalIn(
      guest.sessionId,
      `({
        hasBreadcrumb: Boolean(document.querySelector('[data-testid="away-return-breadcrumb"]')),
        bodyText: document.body.textContent ?? '',
      })`,
    );
    assert(!returnSnap.hasBreadcrumb, `Client Playback without reduction must NOT show reduced-quality breadcrumb`);
    assert(
      !returnSnap.bodyText.includes("Đang hồi phục") && !returnSnap.bodyText.includes("Chờ Away"),
      "Non-glossary label on return",
    );
    console.error(`  [pass] 3. Hidden tab -> Away, Wait for All never waits, no false return breadcrumb`);

    // 4. Tắt công tắc giảm hình khi Away -> ẩn tab vẫn ở trạng thái Away và Wait for All vẫn không chờ.
    await guestCdp.evalIn(
      guest.sessionId,
      `document.querySelector('[data-testid="away-feature-switch"]').click()`,
      true,
    );
    await waitUntil(
      async () => ({
        ok: await guestCdp.evalIn(
          guest.sessionId,
          `document.querySelector('[data-testid="away-feature-switch"]')?.getAttribute('aria-checked') === 'false'`,
        ),
      }),
      5_000,
      "Away reduction switch disabled",
    );
    const coverTab2 = await guestCdp.send("Target.createTarget", { url: "about:blank" });
    await waitUntil(
      async () => ({
        ok: await hostCdp.evalIn(
          host.sessionId,
          `(document.querySelector('[data-testid="room-viewers-card"]')?.textContent ?? '').includes('Away')`,
        ),
      }),
      8_000,
      "Host still sees Guest as Away when reduction switch is off",
    );
    await sleep(1_200);
    const disabledWaitSnap = await hostCdp.evalIn(
      host.sessionId,
      `Boolean(document.querySelector('[data-testid="wait-banner"]'))`,
    );
    assert(!disabledWaitSnap, "Wait for All must not wait for Away viewer even when reduction is disabled");
    await guestCdp.send("Target.closeTarget", { targetId: coverTab2.targetId });
    console.error(`  [pass] 4. Disabling Away reduction still marks hidden tab Away (no Wait)`);
  } finally {
    await closeBrowser(hostB);
    await closeBrowser(guestB);
  }
}

async function main() {
  const requested = parseArgs(process.argv.slice(2));
  const browsers =
    requested === "both" ? ["chrome", "edge"] : requested === "chrome" || requested === "edge" ? [requested] : [];
  assert(browsers.length > 0, `Unsupported --browser=${requested}`);

  const releaseDll = path.join(repoRoot, "server", "Beko.Server", "bin", "Release", "net10.0", "Beko.Server.dll");
  const debugDll = path.join(repoRoot, "server", "Beko.Server", "bin", "Debug", "net10.0", "Beko.Server.dll");
  const serverDll = existsSync(releaseDll) ? releaseDll : existsSync(debugDll) ? debugDll : null;
  if (!serverDll) {
    throw new Error("Missing built Beko.Server.dll. Run: dotnet build server/Beko.slnx -c Release");
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), "beko-away-e2e-"));
  const dbPath = path.join(workDir, "beko.db");
  const auxPort = await getFreePort();
  const serverPort = await getFreePort();
  const webPort = await getFreePort();

  const firstKind = browsers.find((k) => resolveBrowserPath(k));
  const firstBin = firstKind ? resolveBrowserPath(firstKind) : null;
  assert(firstBin, "No Chrome/Edge binary found for Away E2E test");
  const prep = await launchBrowser(firstBin, firstKind);
  let sampleWebm;
  try {
    sampleWebm = await recordSampleWebmBytes(prep.cdp, 18_000);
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

  try {
    let ran = 0;
    for (const kind of browsers) {
      const bin = resolveBrowserPath(kind);
      if (!bin) {
        console.error(`[skip] ${kind} binary not found`);
        continue;
      }
      await runBrowserE2E(kind, bin, baseUrl, auxPort);
      ran += 1;
    }
    assert(ran > 0, "No supported browser found to run Away E2E.");
    console.error(`\nROOM AWAY E2E PASSED (${ran} browser(s) verified).`);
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
