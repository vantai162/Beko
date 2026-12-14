// End-to-end test trên Chrome/Edge thật cho story #14 (Away khi ẩn tab, mất focus không tính, miễn PiP,
// khoá lựa chọn kèm lý do, breadcrumb quay lại, Dedicated Worker không bị throttle).
// Chạy sau `npm run build`: node e2e/away.e2e.mjs [--browser both|chrome|edge]

import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const idx = argv.indexOf("--browser");
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : "both";
}

function resolveBrowserPath(name) {
  if (name === "chrome") {
    if (process.env.BEKO_CHROME) return process.env.BEKO_CHROME;
    const candidates = [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    ];
    return candidates.find((p) => existsSync(p)) ?? null;
  }
  if (process.env.BEKO_EDGE) return process.env.BEKO_EDGE;
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/microsoft-edge",
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
    srv.on("error", reject);
  });
}

async function startPreviewServer(port) {
  const logs = [];
  const proc = spawn(
    "node",
    ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    {
      cwd: webRoot,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  proc.stdout.on("data", (d) => logs.push(d.toString()));
  proc.stderr.on("data", (d) => logs.push(d.toString()));

  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      if (res.ok) return proc;
    } catch {
      await sleep(150);
    }
  }
  proc.kill();
  throw new Error(`Vite preview failed to start:\n${logs.join("")}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.ready = new Promise((resolveReady, rejectReady) => {
      this.ws.addEventListener("open", () => resolveReady(), { once: true });
      this.ws.addEventListener("error", (err) => rejectReady(new Error(`CDP WS error: ${String(err)}`)), {
        once: true,
      });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${JSON.stringify(msg.error)}`));
        else entry.resolve(msg.result);
      }
    });
  }

  async init() {
    await this.ready;
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.seq;
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCmd(new Error(`CDP timeout calling ${method}`));
      }, 15000);
      this.pending.set(id, {
        method,
        resolve: (val) => {
          clearTimeout(timer);
          resolveCmd(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          rejectCmd(err);
        },
      });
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
  while (Date.now() - start < 20000) {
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

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function waitUntil(fn, timeoutMs = 4000, label = "condition") {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last.ok) return last;
    await sleep(80);
  }
  throw new Error(`Timeout waiting for ${label}: last=${JSON.stringify(last)}`);
}

const WIN32_HELPER_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class BekoRaise {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int ht, uint f);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  private static IntPtr FindChromeWindow(string hint) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var cls = new StringBuilder(128);
      GetClassName(h, cls, cls.Capacity);
      if (cls.ToString() != "Chrome_WidgetWin_1") return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, sb.Capacity);
      if (sb.ToString().Contains(hint)) {
        found = h;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  private static void PinTopMostNoActivate(IntPtr h) {
    if (h == IntPtr.Zero) return;
    ShowWindow(h, 9);
    // Giữ cửa sổ test nổi trên các ứng dụng nền khác trong lúc chạy E2E để Win32 native occlusion không làm kẹt visibilityState.
    SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0013);
  }
  private static void FocusHandle(IntPtr h) {
    if (h == IntPtr.Zero) return;
    ShowWindow(h, 9);
    SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0043);
    IntPtr fg = GetForegroundWindow();
    uint dummy;
    uint fgT = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
    uint tgtT = GetWindowThreadProcessId(h, out dummy);
    uint curT = GetCurrentThreadId();
    bool a1 = fgT != 0 && fgT != curT && AttachThreadInput(curT, fgT, true);
    bool a2 = tgtT != 0 && tgtT != curT && tgtT != fgT && AttachThreadInput(curT, tgtT, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (a2) AttachThreadInput(curT, tgtT, false);
    if (a1) AttachThreadInput(curT, fgT, false);
  }
  public static void Raise(string hint) {
    IntPtr h = FindChromeWindow(hint);
    PinTopMostNoActivate(h);
    FocusHandle(h);
  }
  public static void ArrangeSideBySide(string mainHint, string otherHint) {
    PinTopMostNoActivate(FindChromeWindow(mainHint));
    FocusHandle(FindChromeWindow(otherHint));
  }
}
`;

function runWin32Ps(actionExpr) {
  if (process.platform !== "win32") return;
  const ps = `Add-Type @"\n${WIN32_HELPER_CS}\n"@\n${actionExpr}`;
  execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], {
    stdio: "ignore",
  });
}

function raiseWindowWin32(titleHint) {
  const escaped = titleHint.replaceAll("'", "''");
  runWin32Ps(`[BekoRaise]::Raise('${escaped}')`);
}

function arrangeSideWindowsWin32(mainHint, otherHint) {
  const escMain = mainHint.replaceAll("'", "''");
  const escOther = otherHint.replaceAll("'", "''");
  runWin32Ps(`[BekoRaise]::ArrangeSideBySide('${escMain}', '${escOther}')`);
}

async function runBrowserE2E(browserName, browserPath, baseUrl) {
  console.error(`\n== Running Away E2E on ${browserName} (${browserPath}) ==`);
  const profileDir = await mkdtemp(join(tmpdir(), `beko-away-e2e-${browserName}-`));
  await writeFile(join(profileDir, "First Run"), "");

  const extraFlags = browserName === "edge" ? ["--disable-features=msEdgeFirstRunExperiences"] : [];
  const stderrChunks = [];
  const proc = spawn(
    browserPath,
    [
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-popup-blocking",
      "--window-position=40,40",
      "--window-size=920,760",
      ...extraFlags,
      baseUrl,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  proc.stderr.on("data", (d) => stderrChunks.push(d.toString()));

  let cdp = null;
  try {
    const browserWsUrl = await waitForDevToolsWs(proc, stderrChunks);
    cdp = new CdpClient(browserWsUrl);
    await cdp.init();

    const targetsRes = await cdp.send("Target.getTargets");
    const pageTargets = targetsRes.targetInfos.filter((t) => t.type === "page");
    const mainTarget = pageTargets[0];
    assert(Boolean(mainTarget), `[${browserName}] missing initial page target`);

    const { sessionId } = await cdp.send("Target.attachToTarget", {
      targetId: mainTarget.targetId,
      flatten: true,
    });
    await cdp.send("Runtime.enable", {}, sessionId);

    const readSnap = () =>
      cdp.evalIn(
        sessionId,
        `(() => {
          const text = (id) => document.querySelector('[data-testid="' + id + '"]')?.textContent?.trim() ?? null;
          const exists = (id) => Boolean(document.querySelector('[data-testid="' + id + '"]'));
          const video = document.querySelector('[data-testid="away-video"]');
          const stream = video && video.srcObject;
          const vTrack = stream && typeof stream.getVideoTracks === "function" ? stream.getVideoTracks()[0] : null;
          const aTrack = stream && typeof stream.getAudioTracks === "function" ? stream.getAudioTracks()[0] : null;
          const lowestNode = document.querySelector('[data-testid="away-mode-lowestVariant"]');
          const lowestRadio = lowestNode?.matches?.("input") ? lowestNode : lowestNode?.querySelector?.("input");
          const featureSwitch = document.querySelector('[data-testid="away-feature-switch"]');
          return {
            pathname: location.pathname,
            visibilityState: document.visibilityState,
            hasFocus: document.hasFocus(),
            inPip: document.pictureInPictureElement !== null,
            phaseBadge: text("away-phase-badge"),
            roomWaitTag: text("room-wait-tag"),
            laggingTag: text("lagging-exempt-tag"),
            visualMode: text("active-visual-mode"),
            workerTicks: text("worker-tick-count"),
            lastRecovery: text("last-recovery-ms"),
            recoveryStage: text("away-recovery-stage"),
            breadcrumb: text("away-return-breadcrumb"),
            hasDisableBtn: exists("away-disable-btn"),
            hasSettingsBtn: exists("away-settings-btn"),
            hasDontRemindBtn: exists("away-dont-remind-btn"),
            lowestDisabled: Boolean(
              (lowestRadio && lowestRadio.disabled) ||
              lowestNode?.closest?.(".ant-radio-wrapper-disabled") ||
              lowestNode?.classList?.contains("ant-radio-wrapper-disabled"),
            ),
            lowestLockReason: text("away-lock-reason-lowestVariant"),
            featureChecked: featureSwitch?.getAttribute("aria-checked") ?? null,
            videoPaused: video ? video.paused : null,
            videoMuted: video ? video.muted : null,
            videoWidth: video ? video.videoWidth : 0,
            videoHeight: video ? video.videoHeight : 0,
            videoTrackEnabled: vTrack ? vTrack.enabled : null,
            audioTrackEnabled: aTrack ? aTrack.enabled : null,
          };
        })()`,
      );

    const parseWorkerCount = (txt) => {
      const m = String(txt ?? "").match(/^(\d+)\s+ticks\s+\(([^)]+)\)/);
      return m ? { count: Number(m[1]), mode: m[2] } : { count: 0, mode: "unknown" };
    };

    // 1. Điều hướng từ HomePage sang /away và bật phát media + Worker ticker.
    await waitUntil(
      async () => {
        const hasLink = await cdp.evalIn(sessionId, `Boolean(document.querySelector('[data-testid="nav-away-link"]'))`);
        return { ok: Boolean(hasLink), hasLink };
      },
      5000,
      "HomePage nav link",
    );

    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="nav-away-link"]').click()`, true);
    await waitUntil(
      async () => {
        const s = await readSnap();
        return { ok: s.pathname === "/away" && Boolean(s.phaseBadge), s };
      },
      5000,
      "/away route mount",
    );

    // Tạo tab thứ 2 để chuyển tab thật khi test ẩn tab, sau đó kích hoạt lại tab /away và bảo đảm cửa sổ không bị che nền.
    const winToken = `BekoAway-${Date.now()}`;
    const { targetId: bgTargetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    await cdp.send("Target.activateTarget", { targetId: mainTarget.targetId });
    await cdp.evalIn(sessionId, `document.title = ${JSON.stringify(winToken)}`);
    await sleep(180);
    raiseWindowWin32(winToken);
    await waitUntil(
      async () => {
        const s = await readSnap();
        if (s.visibilityState === "visible") return { ok: true, s };
        raiseWindowWin32(winToken);
        return { ok: false, s };
      },
      4000,
      "visible main window",
    );

    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="away-play-btn"]').click()`, true);
    const playReady = await waitUntil(
      async () => {
        const s = await readSnap();
        const wt = parseWorkerCount(s.workerTicks);
        return {
          ok:
            s.visibilityState === "visible" &&
            s.videoPaused === false &&
            s.videoWidth === 1280 &&
            wt.count >= 2 &&
            wt.mode === "worker",
          s,
        };
      },
      5000,
      "video playback & Dedicated Worker startup",
    );
    assert(playReady.s.videoMuted === false, `[${browserName}] video must not start with element.muted=true`);
    console.error(`  [pass] 1. Home -> /away navigation, Web Worker (${playReady.s.workerTicks}), and video playback`);

    // 2. Mở cửa sổ mới đặt cạnh bên lấy focus khỏi cửa sổ chính (unfocused nhưng KHÔNG bị ẩn) -> KHÔNG được vào Away.
    const otherToken = `${winToken}-Side`;
    const { windowId: mainWinId } = await cdp.send("Browser.getWindowForTarget", { targetId: mainTarget.targetId });
    await cdp.send("Browser.setWindowBounds", {
      windowId: mainWinId,
      bounds: { left: 40, top: 40, width: 660, height: 640, windowState: "normal" },
    });
    const { targetId: otherWinTargetId } = await cdp.send("Target.createTarget", {
      url: "about:blank",
      newWindow: true,
    });
    const { sessionId: otherSessionId } = await cdp.send("Target.attachToTarget", {
      targetId: otherWinTargetId,
      flatten: true,
    });
    await cdp.send("Runtime.enable", {}, otherSessionId);
    await cdp.evalIn(otherSessionId, `document.title = ${JSON.stringify(otherToken)}`);
    const { windowId: otherWinId } = await cdp.send("Browser.getWindowForTarget", { targetId: otherWinTargetId });
    await cdp.send("Browser.setWindowBounds", {
      windowId: otherWinId,
      bounds: { left: 740, top: 40, width: 560, height: 480, windowState: "normal" },
    });
    arrangeSideWindowsWin32(winToken, otherToken);
    await cdp.send("Target.activateTarget", { targetId: otherWinTargetId });
    try {
      await waitUntil(
        async () => {
          const s = await readSnap();
          if (s.visibilityState === "visible" && s.hasFocus === false) {
            return { ok: true, s };
          }
          arrangeSideWindowsWin32(winToken, otherToken);
          await cdp.send("Target.activateTarget", { targetId: otherWinTargetId });
          return { ok: false, s };
        },
        3000,
        "unfocused side window visible state",
      );
    } catch (err) {
      const mb = await cdp.send("Browser.getWindowBounds", { windowId: mainWinId }).catch(() => null);
      const ob = await cdp.send("Browser.getWindowBounds", { windowId: otherWinId }).catch(() => null);
      throw new Error(`${err.message} mainBounds=${JSON.stringify(mb)} otherBounds=${JSON.stringify(ob)}`);
    }
    await sleep(1350);

    const unfocusSnap = await readSnap();
    assert(unfocusSnap.visibilityState === "visible", `[${browserName}] unfocused side window should remain visible`);
    assert(unfocusSnap.hasFocus === false, `[${browserName}] unfocused side window should report hasFocus=false`);
    assert(
      unfocusSnap.phaseBadge?.includes("Đang xem"),
      `[${browserName}] losing focus must NOT trigger Away, got ${unfocusSnap.phaseBadge}`,
    );
    assert(!unfocusSnap.breadcrumb, `[${browserName}] unfocused window must not trigger return breadcrumb`);

    await cdp.send("Target.closeTarget", { targetId: otherWinTargetId });
    await cdp.send("Target.activateTarget", { targetId: mainTarget.targetId });
    await waitUntil(
      async () => {
        const s = await readSnap();
        if (s.visibilityState === "visible") return { ok: true, s };
        raiseWindowWin32(winToken);
        return { ok: false, s };
      },
      3000,
      "restore main window visibility after closing side window",
    );
    console.error(`  [pass] 2. Focus loss stays Đang xem (hasFocus=false, visibilityState=visible)`);

    // 3. Chuyển sang tab nền -> vào Away sau 1s, phòng không chờ, miễn Lagging, Worker vẫn chạy, về tab hiện breadcrumb.
    const beforeTicks = parseWorkerCount((await readSnap()).workerTicks).count;
    await cdp.send("Target.activateTarget", { targetId: bgTargetId });
    await sleep(1500);

    const awaySnap = await readSnap();
    const duringTicks = parseWorkerCount(awaySnap.workerTicks).count;
    assert(awaySnap.visibilityState === "hidden", `[${browserName}] bg tab switch should make visibilityState=hidden`);
    assert(awaySnap.phaseBadge === "Away", `[${browserName}] expected phaseBadge=Away, got ${awaySnap.phaseBadge}`);
    assert(
      awaySnap.roomWaitTag === "Phòng không chờ Viewer Away",
      `[${browserName}] unexpected roomWaitTag: ${awaySnap.roomWaitTag}`,
    );
    assert(
      awaySnap.laggingTag === "Miễn tính Lagging Viewer",
      `[${browserName}] unexpected laggingTag: ${awaySnap.laggingTag}`,
    );
    assert(
      awaySnap.visualMode?.includes("180p"),
      `[${browserName}] expected downgraded 180p Variant while Away, got ${awaySnap.visualMode}`,
    );
    assert(awaySnap.videoPaused === false, `[${browserName}] audio/video playhead must not pause while Away`);
    assert(
      duringTicks - beforeTicks >= 4,
      `[${browserName}] Dedicated Worker stalled while hidden: ${beforeTicks}->${duringTicks}`,
    );

    await cdp.send("Target.activateTarget", { targetId: mainTarget.targetId });
    const backSnap = await waitUntil(
      async () => {
        const s = await readSnap();
        return {
          ok: Boolean(s.phaseBadge?.includes("Đang xem")) && Boolean(s.breadcrumb) && s.lastRecovery !== "chưa đo",
          s,
        };
      },
      3000,
      "return recovery & breadcrumb",
    );
    assert(
      backSnap.s.breadcrumb?.includes("Lúc bạn ở tab khác, hình đã được giảm chất lượng"),
      `[${browserName}] unexpected breadcrumb text: ${backSnap.s.breadcrumb}`,
    );
    assert(
      backSnap.s.hasDisableBtn && backSnap.s.hasSettingsBtn && backSnap.s.hasDontRemindBtn,
      `[${browserName}] missing breadcrumb action buttons`,
    );
    console.error(
      `  [pass] 3. Tab hidden -> Away (180p, no wait, no Lagging, Worker +${duringTicks - beforeTicks} ticks) -> return (${backSnap.s.lastRecovery}) + breadcrumb`,
    );

    // 4. Picture-in-Picture được miễn khi ẩn tab.
    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="away-pip-btn"]').click()`, true);
    await waitUntil(
      async () => {
        const s = await readSnap();
        return { ok: s.inPip === true, s };
      },
      4000,
      "enter PiP",
    );

    await cdp.send("Target.activateTarget", { targetId: bgTargetId });
    await sleep(1500);
    const pipHiddenSnap = await readSnap();
    assert(pipHiddenSnap.visibilityState === "hidden", `[${browserName}] tab should be hidden while PiP active`);
    assert(pipHiddenSnap.inPip === true, `[${browserName}] PiP should remain active while hidden`);
    assert(
      pipHiddenSnap.phaseBadge?.includes("Đang xem"),
      `[${browserName}] PiP must exempt Viewer from Away, got ${pipHiddenSnap.phaseBadge}`,
    );

    await cdp.send("Target.activateTarget", { targetId: mainTarget.targetId });
    await sleep(200);
    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="away-pip-btn"]').click()`, true);
    await waitUntil(
      async () => {
        const s = await readSnap();
        return { ok: s.inPip === false, s };
      },
      4000,
      "exit PiP",
    );
    console.error(`  [pass] 4. PiP exempts Viewer when tab is hidden`);

    // 5. Client Playback (chỉ có bản gốc): khoá Mức thấp nhất hiện có kèm lý do; chế độ Chỉ âm thanh.
    await cdp.evalIn(
      sessionId,
      `document.querySelector('[data-testid="delivery-preset-select"] .ant-select-selector, [data-testid="delivery-preset-select"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`,
      true,
    );
    await waitUntil(
      async () => {
        const clicked = await cdp.evalIn(
          sessionId,
          `(() => {
          const item = Array.from(document.querySelectorAll('.ant-select-item-option')).find(el => el.textContent && el.textContent.includes('Client Playback (chỉ có bản gốc)'));
          if (!item) return false;
          item.click();
          return true;
        })()`,
          true,
        );
        return { ok: Boolean(clicked) };
      },
      3000,
      "select Client Playback original-only option",
    );

    const clientLockSnap = await waitUntil(
      async () => {
        const s = await readSnap();
        return { ok: s.lowestDisabled === true && Boolean(s.lowestLockReason), s };
      },
      3000,
      "locked lowestVariant reason",
    );
    assert(
      clientLockSnap.s.lowestLockReason?.includes("chỉ có bản gốc; trình duyệt sẽ tự tiết kiệm khi tab ẩn"),
      `[${browserName}] unexpected lock reason: ${clientLockSnap.s.lowestLockReason}`,
    );

    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="away-mode-audioOnly"]').click()`, true);
    await cdp.send("Target.activateTarget", { targetId: bgTargetId });
    await sleep(1500);
    const audioOnlySnap = await readSnap();
    assert(
      audioOnlySnap.visualMode === "Chỉ âm thanh (giữ tiếng)",
      `[${browserName}] expected audio-only visual status, got ${audioOnlySnap.visualMode}`,
    );
    assert(audioOnlySnap.videoTrackEnabled === false, `[${browserName}] videoTrack should disable in audioOnly`);
    assert(audioOnlySnap.audioTrackEnabled === true, `[${browserName}] audioTrack must stay enabled in audioOnly`);

    await cdp.send("Target.activateTarget", { targetId: mainTarget.targetId });
    await waitUntil(
      async () => {
        const s = await readSnap();
        return { ok: s.videoTrackEnabled === true && Boolean(s.breadcrumb), s };
      },
      3000,
      "restore video track from audioOnly",
    );

    // 6. Test [Đừng nhắc lại] và [Tắt tính năng này].
    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="away-dont-remind-btn"]').click()`, true);
    await waitUntil(
      async () => {
        const s = await readSnap();
        return { ok: !s.breadcrumb, s };
      },
      3000,
      "dismiss breadcrumb with Đừng nhắc lại",
    );

    await cdp.send("Target.activateTarget", { targetId: bgTargetId });
    await waitUntil(
      async () => ({ ok: (await readSnap()).phaseBadge === "Away" }),
      3000,
      "enter Away after dontRemind",
    );
    await cdp.send("Target.activateTarget", { targetId: mainTarget.targetId });
    await waitUntil(
      async () => ({ ok: (await readSnap()).phaseBadge?.includes("Đang xem") }),
      3000,
      "return after dontRemind",
    );
    assert(!(await readSnap()).breadcrumb, `[${browserName}] breadcrumb must stay hidden after Đừng nhắc lại`);

    // Bật lại nhắc nhở, ẩn/hiện lại rồi test [Tắt tính năng này].
    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="away-reminder-switch"]').click()`, true);
    await waitUntil(
      async () => ({
        ok:
          (await cdp.evalIn(
            sessionId,
            `document.querySelector('[data-testid="away-reminder-switch"]')?.getAttribute("aria-checked")`,
          )) === "true",
      }),
      2000,
      "reminder switch checked",
    );
    await cdp.send("Target.activateTarget", { targetId: bgTargetId });
    await waitUntil(
      async () => ({ ok: (await readSnap()).phaseBadge === "Away" }),
      3000,
      "enter Away before return breadcrumb",
    );
    await cdp.send("Target.activateTarget", { targetId: mainTarget.targetId });
    await waitUntil(async () => ({ ok: Boolean((await readSnap()).breadcrumb) }), 3000, "breadcrumb re-enabled");

    await cdp.evalIn(sessionId, `document.querySelector('[data-testid="away-disable-btn"]').click()`, true);
    await waitUntil(
      async () => {
        const s = await readSnap();
        return { ok: s.featureChecked === "false" && !s.breadcrumb, s };
      },
      3000,
      "disable Away feature from breadcrumb",
    );

    await cdp.send("Target.activateTarget", { targetId: bgTargetId });
    await sleep(1300);
    const disabledAwaySnap = await readSnap();
    assert(
      disabledAwaySnap.phaseBadge?.includes("Đang xem"),
      `[${browserName}] disabled Away feature must keep phase Watching, got ${disabledAwaySnap.phaseBadge}`,
    );
    console.error(`  [pass] 5-6. Locked option reason, audioOnly, Đừng nhắc lại, and Tắt tính năng này`);
  } finally {
    cdp?.close();
    proc.kill();
    await sleep(700);
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const requested = parseArgs(process.argv.slice(2));
  const candidates = requested === "both" ? ["chrome", "edge"] : [requested];
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}/`;
  const previewProc = await startPreviewServer(port);

  try {
    let ran = 0;
    for (const b of candidates) {
      const bin = resolveBrowserPath(b);
      if (!bin) {
        if (requested !== "both") {
          throw new Error(`Requested browser not found: ${b}`);
        }
        console.error(`[skip] ${b} binary not found on this machine`);
        continue;
      }
      await runBrowserE2E(b, bin, baseUrl);
      ran += 1;
    }
    if (ran === 0) {
      throw new Error("No supported browser (Chrome/Edge) found to run E2E tests.");
    }
    console.error(`\nAWAY E2E PASSED (${ran} browser(s) verified).`);
  } finally {
    previewProc.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
