// Mở web/lab/codec.html trong một trình duyệt Chromium qua DevTools Protocol, chờ ma trận codec chạy xong, in JSON ra
// stdout. Không cần thư viện ngoài (Node 22+ có fetch và WebSocket). Dùng: node codec-matrix.mjs <url> [chrome-path]
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, chrome = "chrome"] = process.argv.slice(2);
if (!url) {
  console.error("dùng: node codec-matrix.mjs <url> [chrome-path]");
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = await mkdtemp(join(tmpdir(), "beko-codec-lab-"));
const args = [
  `--user-data-dir=${profile}`,
  "--remote-debugging-port=0",
  "--no-first-run",
  "--no-default-browser-check",
  // decodingInfo trả lời theo khả năng giải mã thật của máy; headless dùng cùng GPU process nên vẫn đại diện cho
  // những gì API biết. Những gì API không biết (âm thanh ra loa thật, HDR lên màn thật) ghi ở "Giới hạn".
  "--headless=new",
  url,
];
const browser = spawn(chrome, args, { stdio: "ignore" });

async function devtoolsPort() {
  for (let i = 0; i < 100; i++) {
    try {
      return (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
    } catch {
      await sleep(100);
    }
  }
  throw new Error("trình duyệt không mở DevTools port");
}

async function labPage(port) {
  for (let i = 0; i < 100; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((t) => t.type === "page" && t.url.includes("/lab/codec"));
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
        reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)));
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
        "new Promise((resolve) => { const wait = () => globalThis.codecLab ? resolve(globalThis.codecLab) : setTimeout(wait, 100); wait(); })",
      );
    } catch (error) {
      if (attempt >= 3 || !String(error).includes("context was destroyed")) {
        throw error;
      }
      await sleep(1000);
    }
  }
  socket.close();
  console.log(JSON.stringify(result, null, 2));
} finally {
  browser.kill();
  await sleep(1500);
  // Windows giữ lockfile của profile lâu hơn tiến trình; dọn lỗi là không quan trọng.
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
