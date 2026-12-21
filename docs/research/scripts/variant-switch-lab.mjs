// Chạy web/lab/variantSwitch.html (#54): đổi Variant giữa chừng và in thời gian đứng hình + lệch mốc thời gian ra JSON.
// Mỗi phép đo một cửa sổ Chrome riêng, headless. Không cần thư viện ngoài (Node 22+ có fetch và WebSocket).
// Dùng: node variant-switch-lab.mjs <base-url>
// Biến môi trường: CHROME (đường dẫn Chrome), HEADLESS=0 để xem bằng mắt, VARIANT_QUERY (query string cho lab,
// vd. "from=/lab/media/variant/original.mp4&to=/lab/media/variant/low.mp4&repeats=1&methods=dual-element").
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("dùng: node variant-switch-lab.mjs <base-url> (query qua biến VARIANT_QUERY)");
  process.exit(1);
}

const candidates = [
  process.env.CHROME,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "google-chrome",
].filter(Boolean);
const chrome = candidates.find((c) => c.includes("\\") || c.includes("/") ? existsSync(c) : true);
if (!chrome) {
  console.error("không tìm thấy Chrome; đặt biến CHROME");
  process.exit(1);
}
const headless = process.env.HEADLESS !== "0";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const query = new URLSearchParams(process.env.VARIANT_QUERY ?? "");
const url = `${base}/lab/variantSwitch.html?${query}`;

const profile = await mkdtemp(join(tmpdir(), "beko-variant-lab-"));
const args = [
  `--user-data-dir=${profile}`,
  "--remote-debugging-port=0",
  "--no-first-run",
  "--no-default-browser-check",
  "--autoplay-policy=no-user-gesture-required",
  "--mute-audio",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
  "--window-size=900,700",
  ...(headless ? ["--headless=new"] : []),
  url,
];
const browser = spawn(chrome, args, { stdio: "ignore" });
const cleanup = async () => {
  browser.kill();
  await sleep(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
};

let port;
for (let i = 0; i < 150 && !port; i++) {
  try {
    port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
  } catch {
    await sleep(100);
  }
}
if (!port) {
  await cleanup();
  console.error("Chrome không mở DevTools port");
  process.exit(1);
}

let page;
for (let i = 0; i < 150 && !page; i++) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  page = targets.find((t) => t.type === "page" && t.url.includes("/lab/variantSwitch"));
  if (!page) {
    await sleep(100);
  }
}
if (!page) {
  await cleanup();
  console.error("không thấy trang lab");
  process.exit(1);
}

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let nextId = 1;
const send = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    socket.addEventListener("message", function onMessage(event) {
      const message = JSON.parse(event.data);
      if (message.id !== id) {
        return;
      }
      socket.removeEventListener("message", onMessage);
      if (message.error || message.result?.exceptionDetails) {
        reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)));
      } else {
        resolve(message.result);
      }
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) =>
  (
    await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
  ).result.value;

// Trang phải đã nạp xong trước khi đánh giá: lúc đang điều hướng, context vẫn là about:blank và fetch URL tương đối lỗi.
// Chờ thêm cho qua đợt Vite tải lại trang khi tối ưu dependency lần đầu.
for (let i = 0; i < 150; i++) {
  const href = await evaluate("location.href").catch(() => "");
  if (String(href).includes("/lab/variantSwitch")) {
    break;
  }
  await sleep(100);
}
await sleep(1500);
for (let i = 0; i < 150; i++) {
  const state = await evaluate("[location.href, document.readyState].join(' ')").catch(() => "");
  if (String(state).includes("/lab/variantSwitch") && String(state).includes("complete")) {
    break;
  }
  await sleep(100);
}

let result;
try {
  // Vite tối ưu dependency lần đầu có thể tải lại trang một lần.
  for (let attempt = 1; ; attempt++) {
    try {
      result = await evaluate(
        "new Promise((resolve) => { const wait = () => globalThis.variantSwitchLab ? resolve(globalThis.variantSwitchLab) : setTimeout(wait, 100); wait(); })",
      );
      break;
    } catch (error) {
      if (attempt >= 3 || !String(error).includes("context was destroyed")) {
        throw error;
      }
      await sleep(1000);
    }
  }
} finally {
  socket.close();
  await cleanup();
}

console.log(JSON.stringify(result, null, 2));
