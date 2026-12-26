// Chạy qua segment-playback-lab.sh. Mỗi ca mở hai Viewer cùng Room, so số frame in trong hình với mediaTime của chính frame
// đó, và đo Skew giữa hai Viewer. Thoát khác 0 khi có ca không đạt.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { launchViewer, sleep } from "../../../scripts/lab/viewer.mjs";

const { API_URL, BASE_URL, BEKO_ADMIN_PASSWORD, CHROME, MEDIA_ADDR, MEDIA_BIN, SHOTS, WORK } = process.env;
const FPS = 24;
const FRAME_BITS = 15;
const MEASURE_MS = 2_500;
// Ít hơn chừng này là có Viewer đứng hình trong lúc đo (24 fps cho 60 frame).
const MIN_FRAMES = 45;
// Lựa chọn: chỉ bắt đồng bộ hỏng hẳn. Ca này đo khi Drift Correction còn đang kéo về sau seek; p99 lúc ổn định đo bằng
// scripts/lab.sh.
const MAX_SKEW_MS = 250;
// Lựa chọn của lab: 0,5 s lead của lệnh, 0,3 s hình đã chạy, còn lại là dư địa cho máy lab.
const SEEK_LIMIT_MS = 5_000;
const RECOVERY_LIMIT_MS = 15_000;
// Riêng một đợt chờ của Wait for All đã được phép dài 15 s.
const STEADY_LIMIT_MS = 30_000;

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
const createRoom = (sourceTarget, options = {}) =>
  post("/api/rooms", {
    adminPassword: BEKO_ADMIN_PASSWORD,
    roomName: "segment lab",
    hostDisplayName: "An",
    rememberAdmin: true,
    sourceTarget,
    ...options,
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
    // Hình và timestamp của cùng một frame: rVFC có thể gọi trễ một vsync, lúc đó thẻ video đã sang frame kế.
    const frame = new VideoFrame(v);
    const pictureMs = frame.timestamp / 1000;
    c.drawImage(frame, 0, 0, 1280, 720);
    frame.close();
    const row = c.getImageData(0, 20, ${40 * FRAME_BITS}, 1).data;
    let n = 0;
    for (let i = 0; i < ${FRAME_BITS}; i++) if (row[(40 * i + 20) * 4] > 127) n |= 1 << i;
    window.labFrames.push({ shownAtMs: performance.timeOrigin + meta.expectedDisplayTime, mediaMs: meta.mediaTime * 1000, pictureMs, n });
    v.requestVideoFrameCallback(onFrame);
  };
  v.requestVideoFrameCallback(onFrame);
})()`;

async function measure(viewers, fps = FPS) {
  await Promise.all(viewers.map((v) => v.evaluate(RECORD_FRAMES)));
  await sleep(MEASURE_MS);
  const frames = await Promise.all(viewers.map((v) => v.evaluate("window.labFrames")));
  if (frames.some((f) => f.length === 0)) throw new Error("không có frame nào để đo");
  const errors = frames.flat().map((f) => f.n - Math.round((f.pictureMs * fps) / 1000));
  const frameError = Math.max(...errors.map(Math.abs));
  const off = errors.filter((e) => e !== 0);
  if (frameError !== 0) throw new Error(`hình lệch ${frameError} frame so với timestamp ở ${off.length}/${errors.length} frame`);
  const [a, b] = frames.map((f) => f.map((x) => x.mediaMs - x.shownAtMs).sort((x, y) => x - y)[f.length >> 1]);
  const result = { frames: frames.map((f) => f.length), frameError, skewMs: Math.abs(Math.round((a - b) * 10) / 10) };
  if (Math.min(...result.frames) < MIN_FRAMES || result.skewMs > MAX_SKEW_MS) throw new Error(`đứng hình hoặc lệch: ${JSON.stringify(result)}`);
  return result;
}

// Còn Joining mà bấm phát thì Viewer nhập vào sau và dừng chờ mốc chung, trong khi currentTime đã nhảy tới.
async function settled(viewer, count) {
  const deadline = Date.now() + RECOVERY_LIMIT_MS;
  while (Date.now() < deadline) {
    const states = await viewer.viewerStates();
    if (states.length === count && states.every((s) => s !== "joining" && s !== "offline")) return;
    await sleep(100);
  }
  throw new Error("Viewer không hết Joining");
}

// Mọi Viewer In sync và đang phát liên tục trong 2 s.
async function steady(viewers) {
  const startedAt = Date.now();
  let since = null;
  let states, videos;
  while (Date.now() - startedAt < STEADY_LIMIT_MS) {
    [states, ...videos] = await Promise.all([viewers[0].viewerStates(), ...viewers.map(stateOf)]);
    const ok = states.every((s) => s === "inSync") && videos.every((v) => !v.paused && v.readyState >= 3);
    since = ok ? (since ?? Date.now()) : null;
    if (since !== null && Date.now() - since >= 2_000) return since - startedAt;
    await sleep(100);
  }
  throw new Error(`phòng không ổn định lại: ${JSON.stringify({ states, videos })}`);
}

async function click(viewer, testId) {
  for (let i = 0; i < 50; i++) {
    if (await viewer.click(testId)) return;
    await sleep(200);
  }
  throw new Error(`không bấm được ${testId}`);
}

// Hai Viewer trong một Room đang phát file; act nhận hàm log của ca.
async function withRoom(file, act, { room = {}, hasVideo = true } = {}) {
  const { adminSession } = await createRoom();
  await post("/api/library/analysis", { path: file }, { "X-Beko-Admin-Token": adminSession.token });
  const created = await createRoom(file, room);
  const open = (name, slot, token) =>
    launchViewer({ chrome: CHROME, mode: "headless", slot, base: BASE_URL, invite: created.room.inviteCode, token, name });
  const guestToken = (name) => `segment-lab-${name}-${file}-${Date.now()}`;
  const viewers = await Promise.all(
    ["An", "Bình"].map((name, slot) => open(name, slot, slot === 0 ? created.hostToken : guestToken(name))),
  );
  const join = async (name, options) => {
    const viewer = await open(name, viewers.length, guestToken(name));
    viewers.push(viewer);
    await viewer.enter(options);
    return viewer;
  };
  try {
    await Promise.all(viewers.map((v) => v.enter({ hasVideo })));
    if (hasVideo) {
      await settled(viewers[0], viewers.length);
      await click(viewers[0], "play");
      await playingFrom(viewers, 0, RECOVERY_LIMIT_MS);
    }
    await act(viewers, (what, data) => console.log(`${file}: ${what} ${JSON.stringify(data)}`), join);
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
    // Wait for All còn có thể dừng phòng chờ từng người vừa bị tính là Lagging trong lúc mất media server.
    log("phòng ổn định", { ms: await steady(viewers) });
    log("sau khi hồi phục", await measure(viewers));
  });

// Giữ lại kết nối SignalR của trang và mọi thứ nó gửi.
const WATCH_HUB = `(() => {
  window.labSent = [];
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    window.labSocket = this;
    window.labSent.push(String(data));
    return send.call(this, data);
  };
})()`;

// Rớt mạng rồi vào lại khi Room không có lệnh mới: 27 s thì buffer còn chưa tới 5 s, 45 s thì đã cạn. Cả hai đều phải nạp
// tiếp được và về lại nhịp phòng. Không dùng Wait for All: đợt chờ của nó gỡ kẹt hộ.
const offlineThenBack = (offlineMs) => () =>
  withRoom(
    "dts.mkv",
    async (viewers, log) => {
      const binh = viewers[1];
      await binh.evaluate(WATCH_HUB);
      await sleep(5_000);
      const network = { latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
      await binh.send("Network.enable");
      await binh.send("Network.emulateNetworkConditions", { offline: true, ...network });
      await binh.evaluate("window.labSocket.close()");
      await sleep(offlineMs);
      await binh.send("Network.emulateNetworkConditions", { offline: false, ...network });
      log(`rớt mạng ${offlineMs / 1000} s`, { bufferMs: await stateOf(binh).then((s) => Math.round((s.bufferedTo - s.t) * 1000)) });
      // Lâu hơn phần nạp trước 30 s: kẹt thì tới đây hết buffer.
      await sleep(45_000);
      log("phòng ổn định", { ms: await steady(viewers) });
      log("sau khi vào lại", await measure(viewers));
    },
    { room: { syncPolicy: "degradeThenSkip" } },
  );

const usage = () => fetch(`${API_URL}/api/instance`).then(async (r) => (await r.json()).usage);
const videoEncoders = () =>
  execFileSync("ps", ["-axo", "ppid=,args="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => Number(line.trim().split(" ")[0]) === media.pid && line.includes("libx264")).length;
const noticeOf = (viewer) =>
  viewer.evaluate(`(() => {
    const at = (id) => document.querySelector('[data-testid="' + id + '"]');
    return { overloaded: at('overloaded-notice')?.innerText ?? null, blurred: at('media-file-video')?.style.filter.includes('blur') ?? false,
      unavailable: at('playback-unavailable')?.innerText ?? null, audioOnly: at('audio-only') !== null,
      width: at('media-file-video')?.videoWidth ?? 0, height: at('media-file-video')?.videoHeight ?? 0,
      choice: at('quality-select')?.innerText ?? null };
  })()`);
async function untilNotice(viewer, test, timeoutMs, what) {
  const startedAt = Date.now();
  let state;
  while (Date.now() - startedAt < timeoutMs) {
    state = await noticeOf(viewer);
    if (test(state)) return Date.now() - startedAt;
    await sleep(100);
  }
  throw new Error(`quá ${timeoutMs} ms chờ ${what}: ${JSON.stringify(state)}`);
}
// Chọn trong danh sách Chất lượng bằng chuột thật; key là "auto", "variant-720", "audioOnly".
async function pickQuality(viewer, key) {
  const clickAt = async (selector) => {
    const point = await viewer.evaluate(`(async () => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      // Danh sách mức còn trượt ra và đổi chiều cao khi lý do khoá về; bấm lúc đó là trúng dòng bên cạnh.
      let b = el.getBoundingClientRect();
      for (let still = 0, i = 0; still < 3; i++) {
        if (i === 30) return null;
        await new Promise((r) => setTimeout(r, 100));
        const next = el.getBoundingClientRect();
        still = next.y === b.y && next.height === b.height && next.width > 0 ? still + 1 : 0;
        b = next;
      }
      const point = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      return el.contains(document.elementFromPoint(point.x, point.y)) ? point : null;
    })()`);
    if (!point) return false;
    for (const type of ["mousePressed", "mouseReleased"]) {
      await viewer.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    }
    return true;
  };
  const option = `[data-testid="quality-${key}"]`;
  for (let i = 0; i < 20; i++) {
    if (await clickAt(option)) return;
    await clickAt('[data-testid="quality-select"]');
    await sleep(500);
  }
  throw new Error(`không chọn được mức ${key}`);
}
const showsHeight = (viewer, height, timeoutMs = SEEK_LIMIT_MS) =>
  untilNotice(viewer, (s) => s.height === height && !s.blurred && !s.overloaded, timeoutMs, `hình ${height}p`);
// Ảnh để xem lại giao diện, ghi vào <outdir>/shots.
async function shoot(viewer, name) {
  await viewer.evaluate(`document.querySelector('[data-testid="overloaded-notice"], [data-testid="playback-unavailable"]')?.scrollIntoView()`);
  const { data } = await viewer.send("Page.captureScreenshot", { format: "png" });
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}
// Người cuối rời đi thì slot phải tự về 0, không cần ai xin lại.
async function slotsReleased() {
  const startedAt = Date.now();
  while ((await usage()).usedEncodeSlots > 0 || videoEncoders() > 0) {
    if (Date.now() - startedAt > 30_000) throw new Error("rời hết mà Encode Slot không được nhả");
    await sleep(500);
  }
  return Date.now() - startedAt;
}
const transcodeCase = (run) => async () => {
  try {
    await run();
  } finally {
    // Ca hỏng cũng phải nhả hết, không thì ca sau đo trên slot và upload của ca này.
    console.log(`nhả hết Encode Slot sau ${await slotsReleased()} ms`);
  }
};

// Room trần 720p, file 4K HEVC GOP 10 s: cả hai Viewer bị hạ xuống cùng một mức nên chỉ có một ffmpeg.
const sharedTranscode = transcodeCase(() =>
  withRoom(
    "hevc4k.mkv",
    async (viewers, log) => {
      const seen = [videoEncoders()];
      log("từ đầu", { ...(await measure(viewers)), encoders: seen[0], ...(await noticeOf(viewers[1])) });
      for (const at of [57, 23, 99]) {
        await viewers[0].seek(at);
        const ms = await playingFrom(viewers, at, SEEK_LIMIT_MS);
        await sleep(1_500);
        seen.push(videoEncoders());
        log(`seek ${at} s`, { ms, ...(await measure(viewers)), encoders: seen.at(-1) });
      }
      // Gần cuối file thì ffmpeg đã mã hoá xong và thoát, nhưng slot vẫn là của Room.
      if (seen.some((n) => n > 1) || seen[0] !== 1 || (await usage()).usedEncodeSlots !== 1) throw new Error("cùng mức mà không dùng chung ffmpeg");
    },
    { room: { maxHeight: 720 } },
  ),
);

const lowerFps = transcodeCase(() =>
  withRoom(
    "fps60.mkv",
    async (viewers, log) => {
      const result = await measure(viewers, 60);
      log("60 fps trong Room trần 30 fps", result);
      if (result.frames.some((n) => n > (MEASURE_MS / 1000) * 32)) throw new Error("không hạ fps");
    },
    { room: { maxFps: 30 } },
  ),
);

// Lab đặt 2 Encode Slot, An và Bình giữ cả hai. Chi vào sau: được xem tạm và khớp phòng, tự chọn được bản đang có, và tự vào
// mức mình muốn khi có người nhả slot.
const slotsFull = transcodeCase(() =>
  withRoom(
    "hevc4k.mkv",
    async ([an, binh], log, join) => {
      await pickQuality(an, "variant-480");
      await showsHeight(an, 480);
      await pickQuality(binh, "variant-360");
      await showsHeight(binh, 360);

      const chi = await join("Chi");
      await untilNotice(chi, (s) => s.overloaded && s.blurred && s.height === 480, SEEK_LIMIT_MS, "bản xem tạm 480p");
      await sleep(5_000);
      await shoot(chi, "slots-full");
      log("xem tạm vẫn khớp phòng", { ...(await measure([an, chi])), encoders: videoEncoders() });
      const src = () => chi.evaluate("document.querySelector('video').src");
      const before = await src();
      await click(chi, "overloaded-variant-480");
      await showsHeight(chi, 480);
      if (before !== (await src())) throw new Error("chọn đúng bản xem tạm mà vẫn nạp lại");

      await pickQuality(chi, "auto");
      await untilNotice(chi, (s) => s.overloaded && s.blurred, SEEK_LIMIT_MS, "báo quá tải lần nữa");
      await pickQuality(binh, "audioOnly");
      log("tự vào 720p khi Bình nhả slot", { ms: await showsHeight(chi, 720, 15_000) });
      await sleep(4_000);
      log("mức mới khớp phòng", { ...(await measure([an, chi])), encoders: videoEncoders() });
    },
    { room: { maxHeight: 720 } },
  ),
);

const audioOnly = () =>
  withRoom("dts.mkv", async (viewers, log) => {
    await pickQuality(viewers[1], "audioOnly");
    await untilNotice(viewers[1], (s) => s.audioOnly && s.width === 0, SEEK_LIMIT_MS, "chỉ còn tiếng");
    const drift = async () => {
      await sleep(6_000);
      const ms = async (v) => v.evaluate("performance.timeOrigin + performance.now() - document.querySelector('video').currentTime * 1000");
      const [a, b] = await Promise.all(viewers.map(ms));
      return { skewMs: Math.round(Math.abs(a - b)), encoders: videoEncoders(), states: await viewers[0].viewerStates() };
    };
    log("chỉ âm thanh", await drift());
    await viewers[0].seek(200);
    log("chỉ âm thanh, seek 200 s", { ms: await playingFrom(viewers, 200, SEEK_LIMIT_MS), ...(await drift()) });
    await pickQuality(viewers[1], "auto");
    await showsHeight(viewers[1], 720);
    await sleep(3_000);
    log("quay lại có hình", await measure(viewers));
  });

// Upload chỉ đủ cho hai bản gốc: người thứ ba thấy lý do và chọn mức còn vừa.
const uploadFull = transcodeCase(() =>
  withRoom("hevc4k.mkv", async ([an], log, join) => {
    const { adminSession } = await createRoom();
    const setUpload = async (mbps) => {
      const res = await fetch(`${API_URL}/api/instance/upload`, {
        method: "PUT",
        headers: { "content-type": "application/json", "X-Beko-Admin-Token": adminSession.token },
        body: JSON.stringify({ mbps }),
      });
      if (!res.ok) throw new Error(`không đặt được upload: ${await res.text()}`);
    };
    await an.evaluate(WATCH_HUB);
    try {
      await setUpload((await usage()).usedUploadMbps - 1);
      const chi = await join("Chi", { hasVideo: false });
      await sleep(5_000);
      // Ngân sách giảm không lấy lại bản đang xem, nên An không được báo là bị hạ.
      const sent = await an.evaluate("window.labSent.filter((m) => /ReportServerDegrade/i.test(m))");
      if (sent.length > 0) throw new Error(`vẫn xem bản gốc mà báo bị hạ: ${sent[0]}`);
      await setUpload((await usage()).usedUploadMbps + 8);
      await untilNotice(chi, (s) => s.overloaded?.includes("upload"), SEEK_LIMIT_MS, "báo hết upload");
      await shoot(chi, "upload-full");
      await click(chi, "overloaded-variant-360");
      await showsHeight(chi, 360);
      await sleep(4_000);
      log("mức nhẹ vừa upload còn lại", await measure([an, chi]));
    } finally {
      await setUpload(null);
    }
  }),
);

// HDR vượt trần: chưa hạ được bằng CPU nên nói rõ lý do, và vẫn nghe được tiếng.
const hdrLocked = () =>
  withRoom(
    "hdr.mkv",
    async (viewers, log) => {
      await Promise.all(viewers.map((v) => untilNotice(v, (s) => s.unavailable?.includes("HDR"), SEEK_LIMIT_MS, "lý do HDR")));
      await shoot(viewers[0], "hdr-locked");
      for (const v of viewers) {
        await pickQuality(v, "audioOnly");
        await untilNotice(v, (s) => s.audioOnly, SEEK_LIMIT_MS, "chỉ âm thanh");
      }
      await sleep(3_000);
      await click(viewers[0], "play");
      log("nghe tiếng của file HDR", { ms: await playingFrom(viewers, 0, RECOVERY_LIMIT_MS) });
    },
    { room: { maxHeight: 720 }, hasVideo: false },
  );

// File vẫn mở được nhưng từ giữa trở đi trình duyệt không giải mã nổi: tự chuyển sang Transcode hình đúng một lần.
const decodeError = transcodeCase(() =>
  withRoom("corrupt.mp4", async (viewers, log) => {
    await viewers[0].seek(40);
    await untilNotice(viewers[1], (s) => s.choice?.includes("mã hoá lại"), 30_000, "tự chuyển sang Transcode hình");
    await untilNotice(viewers[0], (s) => s.choice?.includes("mã hoá lại"), 30_000, "tự chuyển sang Transcode hình");
    await viewers[0].seek(100);
    log("sau khi tự chuyển, seek 100 s", { ms: await playingFrom(viewers, 100, RECOVERY_LIMIT_MS) });
    await sleep(3_000);
    log("sau khi tự chuyển", { ...(await measure(viewers)), encoders: videoEncoders() });
  }),
);

// Trong một nhóm thì chạy song song; các ca kill dùng chung một media server nên chạy lần lượt.
const formats = [
  [seekCase("dts.mkv", [300, 60, 480]), seekCase("large.mkv", [300, 60, 480]), seekCase("direct.mp4", [60], false)],
  [seekCase("truehd.mkv", [60]), seekCase("ac3.mkv", [60]), seekCase("aac.mkv", [60]), seekCase("start5.mkv", [60])],
];
// Một track bắt đầu muộn 2 s: đầu file có chỗ trống, và số frame in trong hình lệch với timestamp nên chỉ kiểm phát được.
const lateTrack = (file) => () =>
  withRoom(file, async (viewers, log) => {
    await viewers[0].seek(30);
    await playingFrom(viewers, 30, SEEK_LIMIT_MS);
    await viewers[0].seek(0.5);
    log("seek vào chỗ trống ở đầu", { ms: await playingFrom(viewers, 0.5, RECOVERY_LIMIT_MS) });
  });
const kill = [[killWhilePlaying], [seekWhileDown]];
const reconnect = [[offlineThenBack(27_000)], [offlineThenBack(45_000)]];
const transcode = [
  [sharedTranscode],
  [lowerFps],
  [slotsFull],
  [uploadFull],
  [decodeError],
  [audioOnly, hdrLocked, lateTrack("lateaudio.mkv"), lateTrack("latevideo.mkv")],
];
const groups = { formats, transcode, reconnect, kill, all: [...formats, ...transcode, ...reconnect, ...kill] }[process.argv[2]];
if (!groups) throw new Error(`không có nhóm ca "${process.argv[2]}"; có: formats, transcode, reconnect, kill, all`);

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
