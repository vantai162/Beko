// Chạy web/lab/playout.html (docs/research/client-playback-sync.md): mỗi Viewer là một tiến trình Chrome riêng, cửa sổ
// riêng không che nhau. In JSON kết quả ra stdout. Không cần thư viện ngoài (Node 22+ có fetch và WebSocket).
// Dùng: node playout-lab.mjs clock|rate|viewers|hub <base-url> [method=rate] [extra-query]
// hub: như viewers nhưng lệnh đi qua coordinator thật (#8): tạo Room, mọi Viewer vào Room, v0 bấm lệnh.
// Biến môi trường: CHROME (đường dẫn Chrome), HEADLESS=1, PROXY_PORTS (profile:cổng,...), COORDINATOR_PORT,
// BEKO_ADMIN_PASSWORD (cho thí nghiệm hub), VIEWERS (JSON thay danh sách Viewer; throttleKbps giới hạn băng thông tải
// của một cửa sổ).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [experiment, base, method = "rate", extra = ""] = process.argv.slice(2);
if (!experiment || !base) {
  console.error(
    "dùng: node playout-lab.mjs clock|rate|viewers|hub <base-url> [method] [extra-query]",
  );
  process.exit(1);
}

const macChrome =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chrome =
  process.env.CHROME ?? (existsSync(macChrome) ? macChrome : "google-chrome");
const headless = process.env.HEADLESS === "1";
const coordinatorPort = process.env.COORDINATOR_PORT ?? "5080";
const proxyPorts = Object.fromEntries(
  (process.env.PROXY_PORTS ?? "lan:7101,wan:7102,wan-asym:7103,slow4g:7104")
    .split(",")
    .map((p) => p.split(":")),
);
const hubFor = (profile) =>
  `http://127.0.0.1:${profile === "loopback" ? coordinatorPort : proxyPorts[profile]}/hubs/room`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function launch(url, slot) {
  const profile = await mkdtemp(join(tmpdir(), "beko-playout-lab-"));
  // Một hàng 5 cửa sổ vừa màn 1920 px, sát mép trên, để cửa sổ khác khó che (cửa sổ bị che thì rVFC thưa đi).
  const width = 372;
  const height = 300;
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
    `--window-size=${width},${height}`,
    `--window-position=${slot * (width + 10)},0`,
    ...(headless
      ? ["--headless=new"]
      : process.platform === "linux"
        ? ["--ozone-platform=x11"]
        : []),
    url,
  ];
  const browser = spawn(chrome, args, { stdio: "ignore" });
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
    throw new Error("Chrome không mở DevTools port");
  }
  let page;
  for (let i = 0; i < 150 && !page; i++) {
    const targets = await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json();
    page = targets.find(
      (t) => t.type === "page" && t.url.includes("/lab/playout"),
    );
    if (!page) {
      await sleep(100);
    }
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
        if (message.error || message.result.exceptionDetails) {
          reject(
            new Error(
              JSON.stringify(message.error ?? message.result.exceptionDetails),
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
  // Giới hạn băng thông tải của riêng cửa sổ này (DevTools network throttling) sau khi module lab đã nạp (module tải qua
  // Vite cũng bị giới hạn nếu bật sớm), rồi mới cho trang tạo video.
  const throttle = async (kbps) => {
    for (let i = 0; !(await evaluate("globalThis.playoutLab !== undefined")); i++) {
      if (i >= 300) {
        throw new Error("trang lab không nạp xong để nhận throttle");
      }
      await sleep(100);
    }
    await send("Network.enable", {});
    await send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: (kbps * 1000) / 8,
      uploadThroughput: -1,
    });
    await evaluate("globalThis.labThrottled = true");
  };
  const result = async () => {
    // Vite có thể tải lại trang một lần khi tối ưu dependency lần đầu.
    for (let attempt = 1; ; attempt++) {
      try {
        return await evaluate(
          "new Promise((resolve) => { const wait = () => globalThis.playoutLab ? resolve(globalThis.playoutLab) : setTimeout(wait, 100); wait(); })",
        );
      } catch (error) {
        if (attempt >= 3 || !String(error).includes("context was destroyed")) {
          throw error;
        }
        await sleep(1000);
      }
    }
  };
  const close = async () => {
    socket.close();
    browser.kill();
    await sleep(300);
    await rm(profile, { recursive: true, force: true });
  };
  return { evaluate, throttle, result, close };
}

const page = (query) =>
  `${base}/lab/playout.html?${new URLSearchParams(query)}${extra ? `&${extra}` : ""}`;

// Năm Viewer khác nhau ở mọi thứ có thể làm lệch: Playback Method, mạng tới coordinator, offset đồng hồ, drift, stall.
const VIEWERS = [
  {
    id: "v0",
    video: "/lab/media/playout/original.mp4",
    profile: "loopback",
    injectMs: 0,
  },
  {
    id: "v1",
    video: "/lab/media/playout/remux.mp4",
    profile: "lan",
    injectMs: 12_345.6,
  },
  {
    id: "v2",
    video: "/lab/media/playout/transcode.webm",
    profile: "wan",
    injectMs: -52_000.3,
    rateBias: 1.002,
  },
  {
    id: "v3",
    video: "/lab/media/playout/transcode-gop4.mp4",
    profile: "wan-asym",
    injectMs: 7_777.7,
    stallMs: 600,
  },
  {
    id: "v4",
    video: "/lab/media/playout/original.mp4",
    profile: "slow4g",
    injectMs: -1_000,
  },
];

async function createRoom() {
  const response = await fetch(
    `http://127.0.0.1:${coordinatorPort}/api/rooms`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        adminPassword: process.env.BEKO_ADMIN_PASSWORD,
        roomName: "playout-lab",
        rememberAdmin: true,
      }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `tạo Room lỗi HTTP ${response.status}: ${await response.text()}`,
    );
  }
  const created = await response.json();
  return {
    invite: created.room.inviteCode,
    roomId: created.room.roomId,
    adminToken: created.adminSession.token,
  };
}

// Timeline telemetry (#20) mà coordinator ghi trong lượt; chờ qua độ trễ tính cửa sổ (SkewWindowLatenessMs = 4 s).
async function downloadTimeline(room) {
  await sleep(5_000);
  const response = await fetch(
    `http://127.0.0.1:${coordinatorPort}/api/rooms/${room.roomId}/telemetry`,
    {
      headers: { "X-Beko-Admin-Token": room.adminToken },
    },
  );
  if (!response.ok) {
    throw new Error(`tải timeline lỗi HTTP ${response.status}`);
  }
  return response.text();
}

async function runAll(pages, throttles = []) {
  const sessions = [];
  for (const [slot, url] of pages.entries()) {
    const session = await launch(url, slot);
    if (throttles[slot]) {
      await session.throttle(throttles[slot]);
    }
    sessions.push(session);
  }
  try {
    return {
      sessions,
      results: await Promise.all(sessions.map((s) => s.result())),
    };
  } catch (error) {
    await Promise.all(sessions.map((s) => s.close()));
    throw error;
  }
}

if (experiment === "clock") {
  const profiles = ["loopback", "lan", "wan", "wan-asym", "slow4g"];
  const { sessions, results } = await runAll(
    profiles.map((profile, i) =>
      page({
        exp: "clock",
        profile,
        hub: hubFor(profile),
        injectMs: String([0, 12_345.6, -52_000.3, 7_777.7, -1_000][i]),
      }),
    ),
  );
  await Promise.all(sessions.map((s) => s.close()));
  console.log(JSON.stringify(results, null, 2));
} else if (experiment === "rate") {
  const { sessions, results } = await runAll([
    page({ exp: "rate", video: "/lab/media/playout/original.mp4" }),
  ]);
  await Promise.all(sessions.map((s) => s.close()));
  console.log(JSON.stringify(results[0], null, 2));
} else if (experiment === "viewers" || experiment === "hub") {
  const viewers = process.env.VIEWERS
    ? JSON.parse(process.env.VIEWERS)
    : VIEWERS;
  const t0 = Date.now() + Number(process.env.LEAD_MS ?? 15_000);
  const room = experiment === "hub" ? await createRoom() : undefined;
  const invite = room?.invite;
  const { sessions, results } = await runAll(
    viewers.map((v) =>
      page({
        exp: "viewer",
        method,
        t0: String(t0),
        id: v.id,
        video: v.video,
        profile: v.profile,
        hub: hubFor(v.profile),
        injectMs: String(v.injectMs ?? 0),
        rateBias: String(v.rateBias ?? 1),
        stallMs: String(v.stallMs ?? 0),
        ...(v.throttleKbps ? { waitThrottle: "1" } : {}),
        ...Object.fromEntries(
          ["joinAtS", "reconnectAtS", "offlineMs", "stallAtS", "runS"]
            .filter((k) => v[k] !== undefined)
            .map((k) => [k, String(v[k])]),
        ),
        ...(invite
          ? { invite, controller: v.id === viewers[0].id ? "1" : "0" }
          : {}),
      }),
    ),
    viewers.map((v) => v.throttleKbps),
  );
  if (room && process.env.TIMELINE_OUT) {
    await import("node:fs/promises").then(async (fs) =>
      fs.writeFile(process.env.TIMELINE_OUT, await downloadTimeline(room)),
    );
  }
  if (process.env.RAW_OUT) {
    await import("node:fs/promises").then((fs) =>
      fs.writeFile(process.env.RAW_OUT, JSON.stringify(results)),
    );
  }
  const byPicture = await sessions[0].evaluate(
    `globalThis.analyzePlayout(${JSON.stringify(results)}, "pictureMs")`,
  );
  const byMediaTime = await sessions[0].evaluate(
    `globalThis.analyzePlayout(${JSON.stringify(results)}, "mediaTimeMs")`,
  );
  await Promise.all(sessions.map((s) => s.close()));
  console.log(
    JSON.stringify(
      {
        commands: invite ? "hub" : "url",
        method,
        extra,
        byPicture,
        byMediaTime,
      },
      null,
      2,
    ),
  );
} else {
  console.error(`thí nghiệm lạ: ${experiment}`);
  process.exit(1);
}
