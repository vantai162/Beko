// Đo trên app thật (không phải trang lab): mở 2–3 Chrome vào cùng một Room qua Vite dev, điều khiển bằng CDP, rồi lưu
// timeline Skew (#20) của Room để phân tích bằng scripts/skew-report.sh.
//
// Script của lần đo cũ: cần ô chọn file trên máy, đã bỏ khi phát từ server (#47). Chạy lại thì checkout 7ffe1ba; lab hiện
// tại là scripts/lab.sh.
//
// Kịch bản:
//   wait  (#10) Host và Bình; Bình tải Media File qua HTTP bị giới hạn THROTTLE_KBPS (mặc định 500, dưới bitrate ~900
//         kbit/s của bản gốc) nên đứng hình thật; phát RUN_S giây và in mọi lần đổi màn chờ, video, chip trạng thái.
//         CLICK=force|withdraw: bấm "Chạy luôn" (Host) hoặc "Đừng chờ tôi" (Bình) 1,5 s sau khi đợt chờ mở.
//   seek  (#15) Host, Bình phát file trên máy, Chi phát qua HTTP giới hạn THROTTLE_KBPS (mặc định không giới hạn); Host
//         seek 6 lần cách nhau 8 s. Thời gian hồi phục: mục `recovery` của skew-report.
//
// Cần: coordinator có BEKO_ADMIN_PASSWORD (API_URL, mặc định http://127.0.0.1:5080), Vite dev phục vụ web/ (BASE_URL,
// mặc định http://localhost:5173), Chrome, Node 22+. Cửa sổ Chrome bị che thì rVFC thưa đi: đừng che khi đang đo.
// Dùng: BEKO_ADMIN_PASSWORD=... node docs/research/scripts/app-lab.mjs wait|seek <timeline.ndjson>
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [scenario, out] = process.argv.slice(2);
if (!["wait", "seek"].includes(scenario) || !out) {
  console.error("dùng: app-lab.mjs wait|seek <timeline.ndjson>");
  process.exit(1);
}
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const base = process.env.BASE_URL ?? "http://localhost:5173";
const api = process.env.API_URL ?? "http://127.0.0.1:5080";
const mediaPath = "lab/media/playout/original.mp4";
const media = join(repo, "web", mediaPath);
const throttleKbps = Number(process.env.THROTTLE_KBPS ?? (scenario === "wait" ? 500 : 0));
const runS = Number(process.env.RUN_S ?? 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browsers = [];

const created = await (
  await fetch(`${api}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      adminPassword: process.env.BEKO_ADMIN_PASSWORD,
      roomName: `app-lab ${scenario}`,
      rememberAdmin: true,
      waitTimeoutMs: Number(process.env.WAIT_TIMEOUT_MS ?? 15_000),
    }),
  })
).json();
if (!created.room) {
  throw new Error(`không tạo được Room: ${JSON.stringify(created)}`);
}
const invite = created.room.inviteCode;

async function launch(slot, token, name) {
  const profile = await mkdtemp(join(tmpdir(), "beko-app-lab-"));
  const browser = spawn(
    "google-chrome",
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--window-size=640,1000",
      `--window-position=${slot * 660},0`,
      // Như playout-lab.mjs: trên Wayland Chrome không đặt được vị trí cửa sổ, các cửa sổ chồng nhau làm rVFC thưa đi.
      ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
      `${base}/`,
    ],
    { stdio: "ignore" },
  );
  browsers.push(browser);
  let port;
  while (!port) {
    try {
      port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
    } catch {
      await sleep(100);
    }
  }
  let page;
  while (!page) {
    try {
      page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
    } catch {
      // Chrome chưa mở cổng debug.
    }
    if (!page) await sleep(100);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const my = ++id;
      ws.addEventListener("message", function on(e) {
        const m = JSON.parse(e.data);
        if (m.id !== my) return;
        ws.removeEventListener("message", on);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      });
      ws.send(JSON.stringify({ id: my, method, params }));
    });
  const evaluate = async (expression) =>
    (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.value;
  while (!(await evaluate(`location.origin === "${base}" && document.readyState === "complete"`).catch(() => false))) {
    await sleep(100);
  }
  // Danh tính của Viewer nằm trong localStorage (token ≥ 16 ký tự giữ tên và vai trò; token Host lúc tạo Room là Host).
  await evaluate(
    `localStorage.setItem("beko:viewer-token:v1", ${JSON.stringify(token)});` +
      `localStorage.setItem("beko:viewer-display-name:v1", ${JSON.stringify(name)}); true`,
  );
  await send("Page.navigate", { url: `${base}/rooms/${invite}` });
  await sleep(1500);
  while (!(await evaluate("!!document.querySelector('input[type=file]')").catch(() => false))) await sleep(200);
  const { root } = await send("DOM.getDocument");
  const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "input[type=file]" });
  await send("DOM.setFileInputFiles", { nodeId, files: [media] });
  return { send, evaluate, name };
}

// Chuyển Viewer sang tải Media File qua HTTP (như phát từ server), giới hạn băng thông nếu kbps > 0.
async function overHttp(viewer, kbps) {
  await viewer.send("Network.enable", {});
  await viewer.send("Network.setCacheDisabled", { cacheDisabled: true });
  if (kbps > 0) {
    await viewer.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: (kbps * 1000) / 8,
      uploadThroughput: -1,
    });
  }
  await viewer.evaluate(`document.querySelector('video').src = "${base}/${mediaPath}"`);
}

const click = (viewer, label) =>
  viewer.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === ${JSON.stringify(label)})?.click()`);

const chips = (viewer) =>
  viewer.evaluate(`[...document.querySelectorAll('.ant-list-item')].map(e => e.innerText.replace(/\\n/g, ' ')).join(' | ')`);

const snapshot = (viewer) =>
  viewer.evaluate(`(() => {
    const v = document.querySelector('video');
    const banner = [...document.querySelectorAll('.ant-alert-title')].map(e => e.innerText).find(t => /chờ/.test(t)) ?? '';
    return { banner: banner.replace(/còn \\d+ s/, 'còn N s'), paused: v.paused, t: v.currentTime,
      toasts: [...document.querySelectorAll('.ant-message-notice')].map(n => n.innerText) };
  })()`);

async function runWait() {
  const host = await launch(0, created.hostToken, "Host");
  const guest = await launch(1, "app-lab-guest-token-0001", "Bình");
  await sleep(3000);
  await overHttp(guest, throttleKbps);
  for (let i = 0; i < 60 && !(await chips(host)).includes("Bình In sync"); i++) await sleep(500);
  await click(host, "Play");
  const t0 = Date.now();
  const at = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s`;
  let last = "";
  let clicked = false;
  const toasts = new Set();
  while (Date.now() - t0 < runS * 1000) {
    const [a, b] = await Promise.all([snapshot(host), snapshot(guest)]);
    for (const t of [...a.toasts, ...b.toasts].filter((t) => !toasts.has(t))) {
      toasts.add(t);
      console.log(`${at()}  thông báo: ${t}`);
    }
    if (process.env.CLICK && !clicked && a.banner.startsWith("Đang chờ")) {
      clicked = true;
      await sleep(1500);
      const [who, label] = process.env.CLICK === "force" ? [host, "Chạy luôn"] : [guest, "Đừng chờ tôi"];
      await click(who, label);
      console.log(`${at()}  ${who.name} bấm "${label}"`);
    }
    const key = JSON.stringify([a.banner, a.paused, b.banner, b.paused]);
    if (key !== last) {
      last = key;
      console.log(
        `${at()}  Host ${a.paused ? "dừng" : "phát"} ${a.t.toFixed(2)} | Bình ${b.paused ? "dừng" : "phát"} ${b.t.toFixed(2)}` +
          ` | Host thấy: ${a.banner || "-"} | Bình thấy: ${b.banner || "-"} | ${await chips(host)}`,
      );
    }
    await sleep(200);
  }
}

async function runSeek() {
  const host = await launch(0, created.hostToken, "Host");
  await launch(1, "app-lab-guest-token-0001", "Bình");
  const http = await launch(2, "app-lab-guest-token-0002", "Chi");
  await overHttp(http, throttleKbps);
  await sleep(8000);
  await click(host, "Play");
  await sleep(8000);
  for (const seconds of [40, 15, 70, 5, 55, 30]) {
    await host.evaluate(`(async () => {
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
    })()`);
    console.log(`seek tới ${seconds} s`);
    await sleep(8000);
  }
}

try {
  await (scenario === "wait" ? runWait() : runSeek());
  // TelemetryWriter ghi xuống theo lô; chờ một nhịp để timeline đủ.
  await sleep(1500);
  const timeline = await fetch(`${api}/api/rooms/${created.room.roomId}/telemetry`, {
    headers: { "X-Beko-Admin-Token": created.adminSession.token },
  });
  await writeFile(out, await timeline.text());
  console.log(`timeline: ${out} (scripts/skew-report.sh ${out})`);
} finally {
  for (const browser of browsers) browser.kill();
}
