// Chạy qua segment-playback-lab.sh. Mỗi ca mở hai Viewer cùng Room, so số frame in trong hình với mediaTime của chính frame
// đó, và đo Skew giữa hai Viewer. Thoát khác 0 khi có ca không đạt.
import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { join } from "node:path";

import { launchViewer, sleep } from "../../../scripts/lab/viewer.mjs";

const { API_URL, BASE_URL, BEKO_ADMIN_PASSWORD, CHROME, MEDIA_ADDR, MEDIA_BIN, WORK } = process.env;
const FPS = 24;
const FRAME_BITS = 15;
const MEASURE_MS = 2_500;
// Lựa chọn của lab: 0,5 s lead của lệnh, 0,3 s hình đã chạy, còn lại là dư địa cho máy lab.
const SEEK_LIMIT_MS = 5_000;
const RECOVERY_LIMIT_MS = 15_000;

let media;
async function startMedia() {
  const log = openSync(join(WORK, "media.log"), "a");
  media = spawn(MEDIA_BIN, {
    env: { ...process.env, BEKO_MEDIA_ADDR: MEDIA_ADDR, BEKO_MEDIA_CACHE_DIR: join(WORK, "cache") },
    stdio: ["ignore", log, log],
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://${MEDIA_ADDR}/v1/health`).then((r) => r.ok, () => false)) return;
    await sleep(100);
  }
  throw new Error("media server không lên");
}
async function stopMedia(signal) {
  const exited = new Promise((r) => media.once("exit", r));
  media.kill(signal);
  await exited;
}

async function post(path, body, headers = {}) {
  const res = await fetch(API_URL + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} trả ${res.status}: ${await res.text()}`);
  return res.json();
}
const createRoom = (sourceTarget) =>
  post("/api/rooms", {
    adminPassword: BEKO_ADMIN_PASSWORD,
    roomName: "segment lab",
    hostDisplayName: "An",
    rememberAdmin: true,
    sourceTarget,
  });

const stateOf = (viewer) =>
  viewer.evaluate(`(() => {
    const v = document.querySelector('video');
    const b = v.buffered;
    return { t: v.currentTime, readyState: v.readyState, paused: v.paused, ended: v.ended, mse: v.src.startsWith('blob:'),
      audioBytes: v.webkitAudioDecodedByteCount, bufferedTo: b.length ? b.end(b.length - 1) : 0,
      errors: [...document.querySelectorAll('.ant-alert-error')].map((e) => e.innerText) };
  })()`);

async function until(viewer, test, timeoutMs, what) {
  const startedAt = Date.now();
  let state;
  while (Date.now() - startedAt < timeoutMs) {
    state = await stateOf(viewer);
    if (test(state)) return Date.now() - startedAt;
    await sleep(50);
  }
  throw new Error(`quá ${timeoutMs} ms chờ ${what}: ${JSON.stringify(state)}`);
}
const playingFrom = async (viewers, fromS, timeoutMs) =>
  Math.max(
    ...(await Promise.all(
      viewers.map((v) =>
        until(v, (s) => s.t > fromS + 0.3 && s.t < fromS + 60 && s.readyState >= 3, timeoutMs, `phát từ ${fromS} s`),
      ),
    )),
  );

const RECORD_FRAMES = `(() => {
  window.labFrames = [];
  const v = document.querySelector('video');
  if (v.labRecording) return;
  v.labRecording = true;
  const c = new OffscreenCanvas(1280, 720).getContext('2d', { willReadFrequently: true });
  const onFrame = (_, meta) => {
    c.drawImage(v, 0, 0, 1280, 720);
    const row = c.getImageData(0, 20, ${40 * FRAME_BITS}, 1).data;
    let n = 0;
    for (let i = 0; i < ${FRAME_BITS}; i++) if (row[(40 * i + 20) * 4] > 127) n |= 1 << i;
    window.labFrames.push({ shownAtMs: performance.timeOrigin + meta.expectedDisplayTime, mediaMs: meta.mediaTime * 1000, n });
    v.requestVideoFrameCallback(onFrame);
  };
  v.requestVideoFrameCallback(onFrame);
})()`;

async function measure(viewers) {
  await Promise.all(viewers.map((v) => v.evaluate(RECORD_FRAMES)));
  await sleep(MEASURE_MS);
  const frames = await Promise.all(viewers.map((v) => v.evaluate("window.labFrames")));
  if (frames.some((f) => f.length === 0)) throw new Error("không có frame nào để đo");
  const frameError = Math.max(...frames.flat().map((f) => Math.abs(Math.round((f.mediaMs * FPS) / 1000) - f.n)));
  if (frameError !== 0) throw new Error(`hình lệch ${frameError} frame so với timestamp`);
  const [a, b] = frames.map((f) => f.map((x) => x.mediaMs - x.shownAtMs).sort((x, y) => x - y)[f.length >> 1]);
  return { frames: frames.map((f) => f.length), frameError, skewMs: Math.abs(Math.round((a - b) * 10) / 10) };
}

async function click(viewer, testId) {
  for (let i = 0; i < 50; i++) {
    if (await viewer.click(testId)) return;
    await sleep(200);
  }
  throw new Error(`không bấm được ${testId}`);
}

// Hai Viewer trong một Room đang phát file; act nhận hàm log của ca.
async function withRoom(file, act) {
  const { adminSession } = await createRoom();
  await post("/api/library/analysis", { path: file }, { "X-Beko-Admin-Token": adminSession.token });
  const created = await createRoom(file);
  const open = (name, slot, token) =>
    launchViewer({ chrome: CHROME, mode: "headless", slot, base: BASE_URL, invite: created.room.inviteCode, token, name });
  const viewers = await Promise.all([
    open("An", 0, created.hostToken),
    open("Bình", 1, `segment-lab-${file}-${Date.now()}`),
  ]);
  try {
    await Promise.all(viewers.map((v) => v.enter()));
    await click(viewers[0], "play");
    await playingFrom(viewers, 0, RECOVERY_LIMIT_MS);
    await act(viewers, (what, data) => console.log(`${file}: ${what} ${JSON.stringify(data)}`));
  } finally {
    await Promise.all(viewers.map((v) => v.close()));
  }
}

const seekCase = (file, positionsS, mse = true) => () =>
  withRoom(file, async (viewers, log) => {
    const first = await stateOf(viewers[0]);
    if (first.mse !== mse) throw new Error(`phát ${first.mse ? "bằng MSE" : "thẳng"}, trái với mong đợi`);
    log("từ đầu", await measure(viewers));
    for (const at of positionsS) {
      await viewers[0].seek(at);
      const ms = await playingFrom(viewers, at, SEEK_LIMIT_MS);
      await sleep(1_500);
      log(`seek ${at} s`, { ms, ...(await measure(viewers)) });
    }
    if (!((await stateOf(viewers[0])).audioBytes > first.audioBytes)) throw new Error("không giải mã được tiếng");
  });

const killWhilePlaying = () =>
  withRoom("dts.mkv", async (viewers, log) => {
    await sleep(2_000);
    const { bufferedTo } = await stateOf(viewers[0]);
    await stopMedia("SIGKILL");
    await sleep(5_000);
    const down = await stateOf(viewers[0]);
    if (down.paused || down.readyState < 3) throw new Error("không phát tiếp được bằng buffer");
    await startMedia();
    const refills = viewers.map((v) => until(v, (s) => s.bufferedTo > bufferedTo + 5, RECOVERY_LIMIT_MS, "nạp tiếp"));
    log("nạp tiếp sau khi media server sống lại", { ms: Math.max(...(await Promise.all(refills))) });
    await until(viewers[0], (s) => s.t > bufferedTo + 1, 45_000, "phát qua chỗ nối");
    log("qua chỗ nối", await measure(viewers));
  });

const seekWhileDown = () =>
  withRoom("dts.mkv", async (viewers, log) => {
    await stopMedia("SIGKILL");
    await viewers[0].seek(400);
    await sleep(5_000);
    await startMedia();
    log("phát lại sau khi seek lúc media server tắt", { ms: await playingFrom(viewers, 400, RECOVERY_LIMIT_MS) });
    await sleep(3_000);
    log("sau khi hồi phục", await measure(viewers));
  });

// Trong một nhóm thì chạy song song; các ca kill dùng chung một media server nên chạy lần lượt.
const formats = [
  [seekCase("dts.mkv", [300, 60, 480]), seekCase("large.mkv", [300, 60, 480]), seekCase("direct.mp4", [60], false)],
  [seekCase("truehd.mkv", [60]), seekCase("ac3.mkv", [60]), seekCase("aac.mkv", [60]), seekCase("start5.mkv", [60])],
];
const kill = [[killWhilePlaying], [seekWhileDown]];
const groups = { formats, kill, all: [...formats, ...kill] }[process.argv[2]];
if (!groups) throw new Error(`không có nhóm ca "${process.argv[2]}"; có: formats, kill, all`);

let failed = 0;
await startMedia();
for (const group of groups) {
  for (const result of await Promise.allSettled(group.map((run) => run()))) {
    if (result.status === "rejected") {
      failed++;
      console.error(`KHÔNG ĐẠT: ${result.reason?.message ?? result.reason}`);
    }
  }
}
await stopMedia("SIGTERM");
console.log(failed === 0 ? "đạt hết" : `${failed} ca không đạt`);
process.exit(failed === 0 ? 0 : 1);
