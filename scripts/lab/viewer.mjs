// Một Viewer của lab (#21): một Chrome riêng profile, điều khiển app thật qua CDP (không thư viện ngoài).
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// slot: vị trí cửa sổ khi headed. mode: headless | headed.
export async function launchViewer({ chrome, mode, slot, base, invite, token, name, mediaFile }) {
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
    evaluate,
    send: cdp.send,
    // Vào Room như một người dùng đã nhớ danh tính: token và tên trong localStorage (web/src/lib/adminAuth.ts), rồi chọn
    // Media File trên máy. Chờ tới khi đã vào Room và video đã nạp.
    async enter() {
      await navigate(`${base}/`);
      await evaluate(
        `localStorage.setItem("beko:viewer-token:v1", ${JSON.stringify(token)});` +
          `localStorage.setItem("beko:viewer-display-name:v1", ${JSON.stringify(name)}); true`,
      );
      await navigate(`${base}/rooms/${invite}`);
      await waitFor(
        () => evaluate(`!!document.querySelector('[data-testid="self-identity-badge"]') && !!document.querySelector('input[type=file]')`),
        30_000,
        `${name} vào Room`,
      );
      const { root } = await cdp.send("DOM.getDocument");
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "input[type=file]" });
      await cdp.send("DOM.setFileInputFiles", { nodeId, files: [mediaFile] });
      await waitFor(() => evaluate(`(document.querySelector('video')?.readyState ?? 0) >= 2`), 30_000, `${name} nạp video`);
    },
    // Rời Room bằng cách đóng trang (mất kết nối SignalR), rồi vào lại cùng token sau gapMs: reconnect theo sync-policy.md
    // mục 16 (đi qua Joining, giữ tên và vai trò).
    async reconnect(gapMs) {
      await navigate("about:blank");
      await sleep(gapMs);
      await viewer.enter();
    },
    // Tải Media File qua HTTP từ Vite thay vì file trên máy, để bóp được băng thông và độ trễ bằng CDP.
    async throttleMedia({ url, kbps, latencyMs }) {
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: latencyMs,
        downloadThroughput: (kbps * 1000) / 8,
        uploadThroughput: -1,
      });
      await evaluate(`(() => { const v = document.querySelector('video'); v.src = ${JSON.stringify(url)}; v.load(); return true; })()`);
      await waitFor(() => evaluate(`(document.querySelector('video')?.readyState ?? 0) >= 2`), 60_000, `${name} nạp video qua HTTP`);
    },
    // Máy yếu: Chrome chạy chậm đi rate lần (Emulation.setCPUThrottlingRate).
    slowCpu: (rate) => cdp.send("Emulation.setCPUThrottlingRate", { rate }),
    click: (testId) =>
      evaluate(`(() => { const b = document.querySelector('[data-testid="${testId}"]'); if (!b || b.disabled) return false; b.click(); return true; })()`),
    async seek(seconds) {
      await evaluate(`(() => {
        const input = document.querySelector('input[aria-label="Vị trí seek (giây)"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${seconds}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await sleep(100);
      return evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Seek'); if (!b || b.disabled) return false; b.click(); return true; })()`);
    },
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
