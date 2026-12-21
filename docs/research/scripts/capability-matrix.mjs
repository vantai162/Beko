// Chạy web/lab/capability.html (#105) trên Chrome và Edge, in bảng Playback Method của mỗi track ra JSON và so sánh.
// Chứng minh AC "cùng một file, Chrome và Edge cho ra Playback Method khác nhau đúng như bảng [R0]" bằng code.
// Không cần thư viện ngoài (Node 22+ có fetch và WebSocket).
// Dùng: node capability-matrix.mjs <base-url>   (base-url là Vite, vd http://localhost:5199)
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("dùng: node capability-matrix.mjs <base-url>");
  process.exit(1);
}

const BROWSERS = [
  {
    id: "chrome",
    path:
      process.env.CHROME ??
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  },
  {
    id: "edge",
    path:
      process.env.EDGE ??
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  },
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runBrowser(browser) {
  if (!existsSync(browser.path)) {
    return { id: browser.id, skipped: `không có ${browser.path}` };
  }
  const profile = await mkdtemp(
    join(tmpdir(), `beko-capability-${browser.id}-`),
  );
  const chrome = spawn(
    browser.path,
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--headless=new",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      `${base}/lab/capability.html`,
    ],
    { stdio: "ignore" },
  );
  try {
    let port;
    for (let i = 0; i < 150 && !port; i++) {
      try {
        port = (
          await readFile(join(profile, "DevToolsActivePort"), "utf8")
        ).split("\n")[0];
      } catch {
        await sleep(100);
      }
    }
    if (!port) {
      return { id: browser.id, error: "không mở được DevTools port" };
    }
    let page;
    for (let i = 0; i < 150 && !page; i++) {
      const targets = await (
        await fetch(`http://127.0.0.1:${port}/json/list`)
      ).json();
      page = targets.find(
        (t) => t.type === "page" && t.url.includes("/lab/capability"),
      );
      if (!page) {
        await sleep(100);
      }
    }
    if (!page) {
      return { id: browser.id, error: "không thấy trang lab" };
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
            reject(
              new Error(
                JSON.stringify(
                  message.error ?? message.result.exceptionDetails,
                ),
              ),
            );
          } else {
            resolve(message.result);
          }
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    const evaluate = async (expression) =>
      (
        await send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        })
      ).result.value;
    // Trang phải nạp xong trước khi đánh giá (lúc điều hướng, context vẫn là about:blank).
    for (let i = 0; i < 150; i++) {
      const state = await evaluate(
        "[location.href, document.readyState].join(' ')",
      ).catch(() => "");
      if (
        String(state).includes("/lab/capability") &&
        String(state).includes("complete")
      ) {
        break;
      }
      await sleep(100);
    }
    let result;
    for (let attempt = 1; ; attempt++) {
      try {
        result = await evaluate(
          "new Promise((resolve) => { const wait = () => globalThis.capabilityLab ? resolve(globalThis.capabilityLab) : setTimeout(wait, 100); wait(); })",
        );
        break;
      } catch (error) {
        if (attempt >= 3 || !String(error).includes("context was destroyed")) {
          throw error;
        }
        await sleep(1000);
      }
    }
    socket.close();
    return { id: browser.id, ...result };
  } finally {
    chrome.kill();
    await sleep(300);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

const results = [];
for (const browser of BROWSERS) {
  results.push(await runBrowser(browser));
}

// Bảng so sánh: mỗi track, Playback Method ở từng trình duyệt.
const byId = {};
for (const result of results) {
  for (const row of result.rows ?? []) {
    byId[row.id] ??= { id: row.id, method: {}, supported: {}, direct: {} };
    byId[row.id].method[result.id] = row.method;
    byId[row.id].supported[result.id] = row.supported;
    byId[row.id].direct[result.id] = row.direct;
  }
}

const differences = Object.values(byId).filter(
  (row) => new Set(Object.values(row.method)).size > 1,
);

console.log(JSON.stringify({ results, differences }, null, 2));
