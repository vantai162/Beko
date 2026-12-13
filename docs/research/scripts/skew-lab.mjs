// Mở web/lab/skew.html trong Chrome qua DevTools Protocol, chờ thí nghiệm xong, in JSON kết quả ra stdout và bảng
// tóm tắt ra stderr. Không cần thư viện ngoài (Node 22+ có fetch và WebSocket).
// Dùng: node skew-lab.mjs <url> [headless|headed] [chrome=google-chrome]
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, mode = "headless", chrome = "google-chrome"] =
  process.argv.slice(2);
if (!url) {
  console.error("dùng: node skew-lab.mjs <url> [headless|headed] [chrome]");
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = await mkdtemp(join(tmpdir(), "beko-skew-lab-"));
const args = [
  `--user-data-dir=${profile}`,
  "--remote-debugging-port=0",
  "--no-first-run",
  "--no-default-browser-check",
  "--autoplay-policy=no-user-gesture-required",
  // Cửa sổ bị che hay ở nền thì Chrome giảm render, rVFC thưa đi.
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
  "--window-size=1400,900",
  // Trên Wayland, Chrome bỏ qua --disable-backgrounding-occluded-windows; chạy qua X11 (XWayland) để cờ có tác dụng.
  ...(mode === "headless" ? ["--headless=new"] : ["--ozone-platform=x11"]),
  url,
];
const browser = spawn(chrome, args, { stdio: "ignore" });

async function devtoolsPort() {
  for (let i = 0; i < 100; i++) {
    try {
      return (
        await readFile(join(profile, "DevToolsActivePort"), "utf8")
      ).split("\n")[0];
    } catch {
      await sleep(100);
    }
  }
  throw new Error("Chrome không mở DevTools port");
}

async function labPage(port) {
  for (let i = 0; i < 100; i++) {
    const targets = await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json();
    const page = targets.find(
      (t) => t.type === "page" && t.url.includes("/lab/skew"),
    );
    if (page) {
      return page;
    }
    await sleep(100);
  }
  throw new Error("không thấy trang lab");
}

function evaluate(socket, expression) {
  return new Promise((resolve, reject) => {
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== 1) {
        return;
      }
      if (message.error || message.result.exceptionDetails) {
        reject(
          new Error(
            JSON.stringify(message.error ?? message.result.exceptionDetails),
          ),
        );
      } else {
        resolve(message.result.result.value);
      }
    };
    socket.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
  });
}

const f = (v) => (Number.isFinite(v) ? v.toFixed(2) : "-");

try {
  const page = await labPage(await devtoolsPort());
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let result;
  // Vite có thể tải lại trang một lần khi tối ưu dependency lần đầu; khi đó đo lại từ đầu.
  for (let attempt = 1; !result; attempt++) {
    try {
      result = await evaluate(
        socket,
        "new Promise((resolve) => { const wait = () => globalThis.skewLab ? resolve(globalThis.skewLab) : setTimeout(wait, 100); wait(); })",
      );
    } catch (error) {
      if (attempt >= 3 || !String(error).includes("context was destroyed")) {
        throw error;
      }
      await sleep(1000);
    }
  }
  socket.close();
  console.log(JSON.stringify({ mode, ...result }, null, 2));
  console.error(
    `${result.video} · ${mode} · vsync ${f(result.vsyncMs)} ms · ` +
      `hiện−gửi p50 ${f(result.displayMinusSubmitMs.p50)} ms · timeOrigin+now−Date.now p50 ${f(result.timeOriginMinusDateNowMs.p50)} ms`,
  );
  console.error(
    "trễ (frame, ms) | frame | bỏ | sai số khớp frame: TB p50 p99 |max| | sai số lấy mẫu thưa: TB p99 |max|",
  );
  for (const v of result.viewers) {
    const m = v.matchedError;
    const s = v.sparseError;
    console.error(
      `${String(v.delayFrames).padStart(3)} ${f(v.delayMs).padStart(7)} | ${String(v.frames).padStart(5)} | ${String(v.missedFrames).padStart(3)} | ` +
        `${f(m.mean)} ${f(m.p50)} ${f(m.p99)} ${f(m.maxAbs)} | ${f(s.mean)} ${f(s.p99)} ${f(s.maxAbs)}`,
    );
  }
} finally {
  browser.kill();
  await sleep(500);
  await rm(profile, { recursive: true, force: true });
}
