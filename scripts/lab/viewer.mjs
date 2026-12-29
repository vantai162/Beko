// Một Viewer của lab (#21): một Chrome riêng profile, điều khiển app thật qua CDP (không thư viện ngoài).
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Một phòng hỏng thì cả lab dừng; Chrome của phòng chạy song song không được sót lại chiếm CPU của lần đo sau.
const running = new Set();
process.on("exit", () => running.forEach((proc) => proc.kill()));

const WINDOW = { width: 480, height: 900 };

async function waitFor(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) {
      return;
    }
    await sleep(200);
  }
  throw new Error(`hết ${timeoutMs} ms chờ ${what}`);
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`không nối được CDP ${wsUrl}`));
  });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(new Error(`${p.method}: ${JSON.stringify(m.error)}`)) : p.resolve(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { method, resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { send, close: () => ws.close() };
}

// Mọi Chrome của lab giống nhau nên app chọn cùng một cách phát. forceMethod sửa yêu cầu gửi coordinator, để Viewer này đi
// đúng đường Remux hay Transcode hình như một máy khác; từ đó trở đi là code thật của app và server.
const forceMethodScript = (method) => `{
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    return send.call(this, typeof data === "string" ? data.replace('"method":"directPlay"', '"method":"${method}"') : data);
  };
}`;

// Số thứ tự frame in ở mép trên (12 ô, bit thấp bên trái, lab.sh) phải khớp mediaTime mà app dùng để đo Skew: khớp thì
// Skew theo timestamp cũng là Skew theo số frame. Đọc hình và timestamp của cùng một VideoFrame, vì rVFC có thể gọi trễ một
// vsync. Mỗi 6 frame đọc một lần cho nhẹ máy.
const frameCheckScript = (fps) => `{
  const check = (window.labFrameCheck = { checked: 0, off: 0, maxFrames: 0 });
  const CELLS = 12, CELL = 10;
  const ctx = new OffscreenCanvas(CELLS * CELL, 4).getContext("2d", { willReadFrequently: true });
  let watched = null;
  const watch = (video) => {
    let n = 0;
    const onFrame = () => {
      if (n++ % 6 === 0) {
        const frame = new VideoFrame(video);
        const mediaS = frame.timestamp / 1e6;
        ctx.drawImage(frame, 0, 0, video.videoWidth, video.videoHeight / 15, 0, 0, CELLS * CELL, 4);
        frame.close();
        const row = ctx.getImageData(0, 2, CELLS * CELL, 1).data;
        let printed = 0;
        for (let i = 0; i < CELLS; i++) if (row[(CELL * i + CELL / 2) * 4] > 127) printed |= 1 << i;
        const error = Math.abs(printed - Math.round(mediaS * ${fps}));
        check.checked++;
        if (error > 0) check.off++;
        check.maxFrames = Math.max(check.maxFrames, error);
      }
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  };
  setInterval(() => {
    const video = document.querySelector("video");
    if (video && video !== watched) watch((watched = video));
  }, 200);
}`;

const LAG_NOTICE_TEXT = `document.querySelector('[data-testid="lag-notice"]')?.innerText ?? null`;
const LAG_NOTICE = `document.querySelector('[data-testid="lag-notice"]') !== null`;

// slot: vị trí cửa sổ khi headed. mode: headless | headed. frameCheckFps: file có in số thứ tự frame.
export async function launchViewer({ chrome, mode, slot, base, invite, token, name, forceMethod, frameCheckFps }) {
  const profile = await mkdtemp(join(tmpdir(), "beko-lab-"));
  const proc = spawn(
    chrome,
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      `--window-size=${WINDOW.width},${WINDOW.height}`,
      `--window-position=${slot * (WINDOW.width + 10)},0`,
      // Như playout-lab.mjs: trên Wayland Chrome không đặt được vị trí cửa sổ, cửa sổ chồng nhau làm rVFC thưa đi.
      // Headless không mở thiết bị âm thanh thật: hàng trăm luồng của lab từng làm coreaudiod (macOS) kẹt ở ~280% CPU, và
      // video đi theo đồng hồ âm thanh nên đứng gần hết.
      ...(mode === "headless" ? ["--headless=new", "--disable-audio-output"] : process.platform === "linux" ? ["--ozone-platform=x11"] : []),
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  running.add(proc);
  proc.once("exit", () => running.delete(proc));
  let port;
  await waitFor(
    async () => (port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]),
    15_000,
    "Chrome mở cổng DevTools",
  );
  let target;
  await waitFor(
    async () =>
      (target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page")),
    15_000,
    "tab đầu tiên",
  );
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  for (const source of [forceMethod && forceMethodScript(forceMethod), frameCheckFps && frameCheckScript(frameCheckFps)]) {
    if (source) await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source });
  }
  // Không chạy `chrome --version`: trên Windows nó mở một cửa sổ Chrome thật.
  const { product } = await cdp.send("Browser.getVersion");

  const evaluate = async (expression) => {
    const res = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`lỗi trong trang: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
    }
    return res.result?.value;
  };
  const navigate = async (url) => {
    await cdp.send("Page.navigate", { url });
    await waitFor(() => evaluate(`location.href.startsWith(${JSON.stringify(url)}) && document.readyState === "complete"`), 15_000, `mở ${url}`);
  };

  const viewer = {
    name,
    chromeVersion: product.replace(/^\D+/, ""),
    evaluate,
    send: cdp.send,
    // Vào Room như một người dùng đã nhớ danh tính: token và tên trong localStorage (web/src/lib/adminAuth.ts). Source đã
    // chọn lúc tạo Room; chờ tới khi đã vào Room và video từ server đã nạp.
    // hasVideo false: server chưa cấp hình nào (quá tải, HDR), chỉ chờ vào Room.
    async enter({ hasVideo = true } = {}) {
      await navigate(`${base}/`);
      await evaluate(
        `localStorage.setItem("beko:viewer-token:v1", ${JSON.stringify(token)});` +
          `localStorage.setItem("beko:viewer-display-name:v1", ${JSON.stringify(name)}); true`,
      );
      await navigate(`${base}/rooms/${invite}`);
      await waitFor(
        () => evaluate(`!!document.querySelector('[data-testid="self-identity-badge"]')`),
        30_000,
        `${name} vào Room`,
      );
      if (hasVideo) {
        await waitFor(() => evaluate(`(document.querySelector('video')?.readyState ?? 0) >= 2`), 30_000, `${name} nạp video`);
      }
    },
    // Rời Room bằng cách đóng trang (mất kết nối SignalR), rồi vào lại cùng token sau gapMs: reconnect theo sync-policy.md
    // mục 16 (đi qua Joining, giữ tên và vai trò).
    async reconnect(gapMs) {
      await navigate("about:blank");
      await sleep(gapMs);
      await viewer.enter();
    },
    // Bóp mạng rồi nạp lại Media File, để phần đã tải lúc mạng còn nhanh không che mất việc nghẽn.
    async throttleMedia({ kbps, latencyMs }) {
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: latencyMs,
        downloadThroughput: (kbps * 1000) / 8,
        uploadThroughput: -1,
      });
      // Phát bằng MSE thì không nạp lại được từ blob: đã đóng; buffer chỉ giữ trước 30 s nên nghẽn vẫn tới trong lượt đo.
      await evaluate(`(() => { const v = document.querySelector('video'); if (!v.src.startsWith('blob:')) v.load(); return true; })()`);
      await waitFor(() => evaluate(`(document.querySelector('video')?.readyState ?? 0) >= 2`), 60_000, `${name} nạp lại video qua mạng bị bóp`);
    },
    unthrottleMedia: () =>
      cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
    async waitForLag(present, timeoutMs, what) {
      await waitFor(async () => (await evaluate(LAG_NOTICE)) === present, timeoutMs, `${name}: ${what}`);
    },
    lagNotice: () => evaluate(LAG_NOTICE_TEXT),
    // Máy yếu: Chrome chạy chậm đi rate lần (Emulation.setCPUThrottlingRate).
    slowCpu: (rate) => cdp.send("Emulation.setCPUThrottlingRate", { rate }),
    click: (testId) =>
      evaluate(`(() => { const b = document.querySelector('[data-testid="${testId}"]'); if (!b || b.disabled) return false; b.click(); return true; })()`),
    // Bấm lên thanh vị trí của phòng; sai số một pixel của thanh.
    seek: (seconds) =>
      evaluate(`(async () => {
        const bar = document.querySelector('[data-testid="seek-bar"] .ant-slider');
        const max = Number(bar?.querySelector('[role="slider"]')?.getAttribute('aria-valuemax') ?? 0);
        if (!bar || max <= 0 || bar.classList.contains('ant-slider-disabled')) return false;
        const { left, top, width, height } = bar.getBoundingClientRect();
        const at = { bubbles: true, button: 0, clientX: left + (width * ${seconds}) / max, clientY: top + height / 2 };
        bar.dispatchEvent(new MouseEvent('mousedown', at));
        // Thả tay gửi giá trị của lần render trước, nên chờ React render xong.
        await new Promise((r) => setTimeout(r, 50));
        document.dispatchEvent(new MouseEvent('mouseup', at));
        return true;
      })()`),
    // Chỉ Host: chọn Sync Policy trong Room Settings; Free nằm trong phần "Nâng cao" (sync-policy.md mục 3).
    async setSyncPolicy(policy) {
      if (policy === "free") {
        await evaluate(`(() => { const h = [...document.querySelectorAll('.ant-collapse-header')].find(e => e.innerText.includes('Nâng cao')); h?.click(); return true; })()`);
        await waitFor(() => evaluate(`!!document.querySelector('input[type=radio][value="free"]')`), 5_000, "lựa chọn Free");
      }
      await evaluate(`(() => { document.querySelector('input[type=radio][value="${policy}"]').click(); return true; })()`);
      await waitFor(() => evaluate(`document.querySelector('input[type=radio][value="${policy}"]').checked`), 10_000, `Sync Policy ${policy}`);
    },
    viewerStates: () =>
      evaluate(`[...document.querySelectorAll('[data-testid="room-viewer"]')].map(e => e.dataset.viewerState)`),
    async close() {
      cdp.close();
      proc.kill();
      await new Promise((r) => (proc.exitCode !== null || proc.signalCode !== null ? r() : proc.once("exit", r)));
      await rm(profile, { recursive: true, force: true }).catch(() => undefined);
    },
  };
  return viewer;
}
