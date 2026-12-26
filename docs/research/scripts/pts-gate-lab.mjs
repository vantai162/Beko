// Cổng đo PTS (docs/research/media-delivery.md mục 9, #47), gọi qua pts-gate-lab.sh. Phục vụ luồng fMP4 thẳng từ stdout
// của ffmpeg cho pts-gate-lab.html trong Chrome thật, rồi so frame và tiếng thu được với file gốc.
// Dùng: node pts-gate-lab.mjs <outdir> gate|controls|latency|proxy
import { execFile, spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const [outdir, experiment] = process.argv.slice(2);
const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const media = join(outdir, "media");
const ffmpeg = (process.env.LAB_FFMPEG ?? "ffmpeg").split(" ");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sorted = (values) => [...values].sort((a, b) => a - b);
const quantile = (values, q) => sorted(values)[Math.min(values.length - 1, Math.floor(values.length * q))];
const median = (values) => quantile(values, 0.5);
const filter = (name) => process.env[name]?.split(",");

// Dưới dead zone 15 ms của Drift Correction (media-delivery.md mục 9).
const AUDIO_TOLERANCE_MS = 10;
// So số frame với mốc gần nhất không thấy lệch dưới nửa frame, nên kiểm cả timestamp. 1 ms là bước PTS của Matroska.
const TIMESTAMP_TOLERANCE_MS = 1;
// Phát 1,6 s ở 24 fps ra khoảng 45 frame; ít hơn mức này là video đứng, số còn lại không đáng tin.
const MIN_FRAMES = 25;
// Lúc phát đều, currentTime trừ đồng hồ WebAudio dao động dưới 6 ms. Hơn mức này là video khựng giữa chừng: không quy đổi
// được mẫu tiếng ra thời gian media, nên đo lại (tối đa MAX_ATTEMPTS lượt, số lượt đo lại in trong bảng).
const MAX_CLOCK_SPREAD_MS = 10;
const MAX_ATTEMPTS = 3;
const PREROLL_S = 1; // RunPrerollMs
// MPEG-TS không có index: -ss có thể rơi vào keyframe sau điểm xin, nên lùi thêm quá một GOP của nguồn thử.
const TS_SEEK_MARGIN_S = 5;
const REFERENCE_RATE = 48_000;
// Tiếng thử chỉ có tới 3 kHz nên tìm thô ở 8 kHz là đủ, nhanh hơn 36 lần.
const COARSE_STEP = 6;

const FRAGMENT = "+frag_keyframe+delay_moov+default_base_moof+frag_discont";
// Bộ cờ thử. `chosen` là bộ đã chốt ở mục 5; `empty-moov` là đối chứng phải bị báo lệch;
// `no-discont` để biết frag_discont có thật sự cần không.
const FLAG_SETS = {
  chosen: { movflags: FRAGMENT },
  "empty-moov": { movflags: "+frag_keyframe+empty_moov+default_base_moof+frag_discont" },
  "no-discont": { movflags: "+frag_keyframe+delay_moov+default_base_moof" },
};

const selectFps = (max) =>
  `if(isnan(prev_selected_t),1,gt(floor(t*${max}+0.25),floor(prev_selected_t*${max}+0.25)))`;

function runArgs({ file, kind, mode, codec, startS, height = 480, flags = "chosen" }) {
  const { movflags } = FLAG_SETS[flags];
  const encode = {
    video: {
      copy: ["-c:v", "copy", ...(codec === "hevc" ? ["-tag:v", "hvc1"] : [])],
      transcode: [
        // select hạ fps mà giữ PTS gốc; nguồn thử thấp hơn trần nên không mất frame nào.
        ...["-vf", `select='${selectFps(30)}',scale=-2:${height},format=yuv420p`],
        ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-maxrate", "8000k", "-bufsize", "16000k"],
        // Mặc định encoder làm tròn PTS về lưới 1/fps: file có start_time lẻ lệch tới nửa frame.
        ...["-fps_mode", "passthrough", "-enc_time_base", "1:90000", "-video_track_timescale", "90000"],
        ...["-bf", "0", "-force_key_frames", "expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+1))"],
      ],
    },
    audio: {
      // MPEG-TS chứa AAC dạng ADTS; với nguồn khác bộ lọc này không đổi gì.
      copy: ["-c:a", "copy", ...(codec === "aac" ? ["-bsf:a", "aac_adtstoasc"] : [])],
      // Encoder lấy block size từ frame đầu tiên, mà -ss có thể cắt frame đó còn vài mẫu (TrueHD: 8 mẫu, encoder dừng).
      flac: ["-af", "asetnsamples=n=4096:p=0", "-c:a", "flac"],
      // Chrome từ chối AAC 7.1 và AAC ghi bằng PCE (đầu ra khi nguồn là 5.1(side), hay gặp ở DTS và TrueHD).
      aac: ["-af", "aformat=channel_layouts=5.1|stereo|mono", "-c:a", "aac", "-b:a", "640k"],
    },
  }[kind][mode];
  return [
    ...["-nostdin", "-loglevel", "error", "-ss", startS.toFixed(6), "-copyts", "-i", file],
    ...["-map", kind === "video" ? "0:v:0" : "0:a:0", ...encode, "-avoid_negative_ts", "disabled"],
    ...["-f", "mp4", "-movflags", movflags, "-frag_duration", "1000000", "pipe:1"],
  ];
}

// Gọi onFragment khi mỗi cặp moof+mdat đã ra đủ.
function fragmentWatcher(onFragment) {
  let header = Buffer.alloc(0);
  let remaining = 0;
  let kind = "";
  return (chunk) => {
    let offset = 0;
    while (offset < chunk.length) {
      if (remaining === 0) {
        const need = 8 - header.length;
        header = Buffer.concat([header, chunk.subarray(offset, offset + need)]);
        offset += need;
        if (header.length < 8) {
          return;
        }
        remaining = header.readUInt32BE(0) - 8;
        kind = header.toString("latin1", 4, 8);
        header = Buffer.alloc(0);
      }
      const taken = Math.min(remaining, chunk.length - offset);
      remaining -= taken;
      offset += taken;
      if (remaining === 0 && kind === "mdat") {
        onFragment();
      }
    }
  };
}

// ffmpeg đang chờ ghi vào pipe đầy thì không xử lý SIGTERM; đóng pipe trước để nó thoát khỏi lệnh ghi.
function stop(child) {
  child.stdout.destroy();
  child.kill();
}

function startServer() {
  const failures = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/") {
      response.setHeader("Content-Type", "text/html");
      response.end(await readFile(join(here, "pts-gate-lab.html")));
    } else if (url.pathname === "/file") {
      const path = join(media, basename(url.searchParams.get("name")));
      const { size } = await stat(path);
      const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? "bytes=0-");
      const start = Number(range[1]);
      const end = range[2] ? Number(range[2]) : size - 1;
      response.writeHead(206, {
        "Content-Type": "video/mp4",
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Content-Length": end - start + 1,
      });
      createReadStream(path, { start, end })
        .on("error", () => response.destroy())
        .pipe(response);
    } else if (url.pathname === "/run") {
      const query = Object.fromEntries(url.searchParams);
      const args = runArgs({
        ...query,
        file: join(media, basename(query.name)),
        startS: Number(query.startS),
      });
      const child = spawn(ffmpeg[0], [...ffmpeg.slice(1), ...args], { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (data) => (stderr += data));
      child.on("close", (code) => code && failures.push(stderr.trim()));
      response.on("close", () => stop(child));
      child.stdout.pipe(response);
    } else {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ base: `http://127.0.0.1:${server.address().port}`, failures, close: () => server.close() });
    });
  });
}

async function openChrome(url) {
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const chrome = process.env.CHROME ?? (existsSync(macChrome) ? macChrome : "google-chrome");
  const profile = await mkdtemp(join(tmpdir(), "beko-pts-gate-"));
  const browser = spawn(
    chrome,
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio",
      "--window-size=800,600",
      ...(process.env.HEADED === "1" ? [] : ["--headless=new"]),
      url,
    ],
    { stdio: "ignore" },
  );
  const poll = async (read) => {
    for (let i = 0; i < 150; i++) {
      const value = await read().catch(() => null);
      if (value) {
        return value;
      }
      await sleep(100);
    }
    throw new Error("Chrome không sẵn sàng");
  };
  const port = await poll(async () => (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]);
  const page = await poll(async () =>
    (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((target) => target.url.startsWith(url)),
  );
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: reject }));
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    pending.get(id)?.({ result, error });
    pending.delete(id);
  };
  let nextId = 1;
  const evaluate = async (expression) => {
    const id = nextId++;
    const { result, error } = await new Promise((resolve) => {
      pending.set(id, resolve);
      const params = { expression, awaitPromise: true, returnByValue: true };
      socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params }));
    });
    if (error || result.exceptionDetails) {
      throw new Error(error?.message ?? result.exceptionDetails.exception?.description ?? "lỗi trong trang");
    }
    return result.result.value;
  };
  await poll(() => evaluate("globalThis.runCase !== undefined"));
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).Browser;
  const close = async () => {
    socket.close();
    const exited = new Promise((resolve) => browser.once("exit", resolve));
    browser.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  return { evaluate, version, close };
}

async function describeSource(name) {
  const file = join(media, name);
  const probe = async (...args) =>
    JSON.parse((await exec("ffprobe", ["-v", "error", "-of", "json", ...args, file], { maxBuffer: 1 << 28 })).stdout);
  const { format, streams } = await probe("-show_entries", "format=start_time,duration:stream=codec_type,codec_name");
  const { packets } = await probe("-select_streams", "v:0", "-show_entries", "packet=pts_time,flags");
  const t0 = Number(format.start_time);
  const byPts = packets
    .map((packet) => ({ timeS: Number(packet.pts_time) - t0, key: packet.flags.startsWith("K") }))
    .sort((a, b) => a.timeS - b.timeS);
  // Tiếng tham chiếu: giải mã cả file một mạch, đặt mẫu theo PTS − T0. Mẫu đầu tiên của mảng là thời gian media 0.
  const { stdout } = await exec(
    "ffmpeg",
    [
      ...["-nostdin", "-loglevel", "error", "-copyts", "-i", file, "-map", "0:a:0"],
      ...["-af", `asetpts=PTS-${t0}/TB,aresample=${REFERENCE_RATE}:async=1:first_pts=0,pan=mono|c0=c0`],
      ...["-ac", "1", "-f", "s16le", "pipe:1"],
    ],
    { maxBuffer: 1 << 28, encoding: "buffer" },
  );
  const reference = new Int16Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length));
  return {
    name,
    t0,
    // ffprobe tính duration của Matroska từ 0, của MP4 từ start_time; thừa vài giây không ảnh hưởng phép đo.
    durationS: Number(format.duration),
    frameTimes: byPts.map((frame) => frame.timeS),
    keyTimes: byPts.filter((frame) => frame.key).map((frame) => frame.timeS),
    videoCodec: streams.find((s) => s.codec_type === "video").codec_name,
    audioCodec: streams.find((s) => s.codec_type === "audio").codec_name,
    reference,
  };
}

// Frame cuối cùng có thời điểm không sau t. O(log n), n = số frame.
function frameAt(times, t) {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle] <= t) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low - 1;
}

const nearestFrame = (times, t) => {
  const index = Math.max(0, frameAt(times, t));
  return index + 1 < times.length && times[index + 1] - t < t - times[index] ? index + 1 : index;
};

const decimate = (samples) =>
  Float32Array.from({ length: Math.floor(samples.length / COARSE_STEP) }, (_, i) => {
    let sum = 0;
    for (let k = 0; k < COARSE_STEP; k++) {
      sum += samples[i * COARSE_STEP + k];
    }
    return sum;
  });

function bestShift(block, reference, from, to) {
  let best = { score: -1, at: 0 };
  for (let at = Math.max(0, from); at <= Math.min(to, reference.length - block.length); at++) {
    let dot = 0;
    let energy = 0;
    let own = 0;
    for (let i = 0; i < block.length; i++) {
      dot += block[i] * reference[at + i];
      energy += reference[at + i] ** 2;
      own += block[i] ** 2;
    }
    const score = dot / Math.sqrt(energy * own || 1);
    if (score > best.score) {
      best = { score, at };
    }
  }
  return best;
}

// Tiếng nghe được ở thời điểm media t thật ra là tiếng của t + lệch. Tương quan chéo hai bước, thô rồi tinh:
// O(w·b) thời gian, w = cửa sổ tìm (±1,5 s), b = độ dài khối (0,25 s).
function audioOffsetMs({ contextStartS, clockPairs, pcm }, { reference, frameTimes }) {
  const bytes = Buffer.from(pcm, "base64");
  const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  const mediaStartS = contextStartS + median(clockPairs);
  const coarseReference = decimate(reference);
  const blockLength = REFERENCE_RATE / 4;
  const results = [0.1, 0.6, 1.1].map((atS) => {
    const block = samples.subarray(atS * REFERENCE_RATE, atS * REFERENCE_RATE + blockLength);
    const expected = Math.round((mediaStartS + atS) * REFERENCE_RATE);
    const window = 1.5 * REFERENCE_RATE;
    const coarse = bestShift(
      decimate(block),
      coarseReference,
      Math.floor((expected - window) / COARSE_STEP),
      Math.ceil((expected + window) / COARSE_STEP),
    );
    const center = coarse.at * COARSE_STEP;
    const fine = bestShift(block, reference, center - 2 * COARSE_STEP, center + 2 * COARSE_STEP);
    // Chrome không phát tiếng trước frame hình đầu tiên của file, kể cả khi mở thẳng file MKV.
    const beforeVideo = mediaStartS + atS < frameTimes[0];
    const silentSource = !reference.subarray(expected, expected + blockLength).some(Boolean);
    const silent = !block.some(Boolean) && (beforeVideo || silentSource);
    return { offsetMs: ((fine.at - expected) / REFERENCE_RATE) * 1000, score: fine.score, silent };
  });
  const audible = results.filter((r) => !r.silent);
  return { offsetMs: median(audible.map((r) => r.offsetMs)), score: Math.min(...audible.map((r) => r.score)) };
}

function seekPoints({ name, keyTimes, frameTimes }) {
  const nextKey = (after) => keyTimes.find((t) => t >= after);
  const middleOf = (key) => {
    const following = keyTimes.find((t) => t > key) ?? frameTimes.at(-1);
    // Giữa hai mốc frame, để làm tròn mili giây của Matroska không đổi frame phải thấy.
    const frame = frameAt(frameTimes, key + (following - key) * 0.55);
    return (frameTimes[frame] + frameTimes[frame + 1]) / 2;
  };
  const margin = name.endsWith(".ts") ? TS_SEEK_MARGIN_S : 0;
  const at = (targetS) => ({ runStartS: Math.max(0, targetS - PREROLL_S - margin), targetS, settle: true });
  const key = nextKey(20);
  return {
    zero: [at(0)],
    "mid-gop": [at(middleOf(key))],
    // Khó nhất: run bắt đầu đúng keyframe và phát ngay ở đó, không có preroll che. +1 ms vì số giây in ra bị làm tròn.
    keyframe: [{ runStartS: key - margin, targetS: key + 0.001, settle: true }],
    "two-seeks": [at(5.5), { ...at(41.2), settle: false }, at(middleOf(nextKey(30)))],
  };
}

const VIDEO_MIME = { h264: 'video/mp4; codecs="avc1.640028"', hevc: 'video/mp4; codecs="hvc1.1.6.L120.90"' };
const AUDIO_MIME = { aac: 'audio/mp4; codecs="mp4a.40.2"', flac: 'audio/mp4; codecs="flac"' };

async function measure({ chrome, server, source, point, combo, flags }) {
  const [videoMode, audioMode] = combo.split("+");
  const direct = combo === "direct";
  const query = (kind, mode) =>
    `/run?${new URLSearchParams({ name: source.name, kind, mode, codec: kind === "video" ? source.videoCodec : source.audioCodec, flags })}`;
  const tracks = direct
    ? null
    : [
        { mime: VIDEO_MIME[videoMode === "copy" ? source.videoCodec : "h264"], url: query("video", videoMode) },
        { mime: AUDIO_MIME[audioMode === "copy" ? source.audioCodec : audioMode], url: query("audio", audioMode) },
      ];
  const seeks = seekPoints(source)[point];
  const row = { source: source.name, combo, point, flags };
  server.failures.length = 0;
  try {
    const result = await chrome.evaluate(
      `runCase(${JSON.stringify({
        direct: direct ? `/file?name=${source.name}` : null,
        tracks,
        startTimeS: source.t0,
        durationS: source.durationS,
        seeks,
        playS: 1.6,
      })})`,
    );
    const { frameTimes } = source;
    const errors = result.frames.map((frame) => frame.number - nearestFrame(frameTimes, frame.timestampS));
    const audio = audioOffsetMs(result.audio, source);
    return {
      ...row,
      frames: errors.length,
      frameError: errors.reduce((worst, e) => (Math.abs(e) > Math.abs(worst) ? e : worst), 0),
      timestampErrorMs: Math.max(...result.frames.map((f) => Math.abs(f.timestampS - frameTimes[f.number]) * 1000)),
      seekFrameError: result.paused.number - Math.max(0, frameAt(frameTimes, seeks.at(-1).targetS + 1e-6)),
      clockSpreadMs: (Math.max(...result.audio.clockPairs) - Math.min(...result.audio.clockPairs)) * 1000,
      audioRawMs: audio.offsetMs,
      audioScore: audio.score,
      readyMs: result.readyMs,
    };
  } catch (error) {
    return { ...row, error: [error.message.split("\n")[0], ...server.failures].join(" | ") };
  }
}

const stalled = (row) => !row.error && (row.frames < MIN_FRAMES || row.clockSpreadMs > MAX_CLOCK_SPREAD_MS);

const passes = (row) =>
  !row.error &&
  !stalled(row) &&
  row.frameError === 0 &&
  row.seekFrameError === 0 &&
  row.timestampErrorMs <= TIMESTAMP_TOLERANCE_MS &&
  row.audioScore > 0.5 &&
  Math.abs(row.audioErrorMs) <= AUDIO_TOLERANCE_MS;

const markdownTable = (header, rows) =>
  [header, header.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");

async function gate(flagSets, combosFor, name, onlySources) {
  const wanted = filter("SOURCES") ?? onlySources;
  const repeats = Number(process.env.REPEATS ?? 1);
  const names = (await readdir(media))
    .filter((file) => !/^(master|uhd80|tmp-)/.test(file) && (!wanted || wanted.includes(file)))
    .sort();
  const cases = [];
  for (const source of await Promise.all(names.map(describeSource))) {
    for (const flags of flagSets) {
      for (const combo of filter("COMBOS") ?? combosFor(source)) {
        for (const point of filter("POINTS") ?? ["zero", "mid-gop", "keyframe", "two-seeks"]) {
          cases.push(...Array(repeats).fill({ source, flags, combo, point }));
        }
      }
    }
  }
  const rows = [];
  let next = 0;
  let version = "";
  // Mỗi luồng một Chrome và một server riêng; dao động của Direct Play trong bảng cho biết chạy song song có làm bẩn số.
  await Promise.all(
    Array.from({ length: Number(process.env.JOBS ?? 4) }, async () => {
      const server = await startServer();
      const chrome = await openChrome(`${server.base}/`);
      version = chrome.version;
      while (next < cases.length) {
        const index = next++;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          rows[index] = { ...(await measure({ chrome, server, ...cases[index] })), attempt };
          console.error(JSON.stringify(rows[index]));
          if (!stalled(rows[index])) {
            break;
          }
        }
      }
      await chrome.close();
      server.close();
    }),
  );
  // Độ trễ cố định của đường thu tiếng (WebAudio) có ở mọi lượt; Direct Play cùng đường thu là mốc 0.
  const directOffsets = rows.filter((row) => row.combo === "direct" && !row.error).map((row) => row.audioRawMs);
  const baselineMs = directOffsets.length ? median(directOffsets) : 0;
  for (const row of rows) {
    row.audioErrorMs = row.audioRawMs - baselineMs;
    row.pass = passes(row);
  }
  const ffmpegVersion = (await exec(ffmpeg[0], [...ffmpeg.slice(1), "-version"])).stdout.split("\n")[0];
  const remeasured = rows.filter((row) => row.attempt > 1).length;
  const directSpreadMs = directOffsets.length ? Math.max(...directOffsets) - Math.min(...directOffsets) : null;
  const summary = { ffmpeg: ffmpegVersion, chrome: version, baselineMs, directSpreadMs, remeasured, rows };
  await writeFile(join(outdir, `${name}.json`), JSON.stringify(summary, null, 2));

  const groups = Map.groupBy(rows, (row) => [row.source, row.combo, row.flags].join("|"));
  const worst = (group, key) => {
    const values = group.filter((row) => !row.error).map((row) => row[key]);
    return values.length ? values.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a)) : null;
  };
  const cell = (value, digits = 0) => (value === null ? "–" : value.toFixed(digits));
  console.log(
    `${ffmpegVersion}\n${version}; Direct Play dao động ${cell(directSpreadMs, 1)} ms; đo lại ${remeasured}/${rows.length} ô vì khựng\n`,
  );
  console.log(
    markdownTable(
      [
        "Nguồn",
        "Hình+tiếng",
        "Cờ",
        "Lệch frame khi phát",
        "Lệch frame sau seek",
        "Lệch PTS (ms)",
        "Tiếng lệch nhất (ms)",
        "Đạt",
      ],
      [...groups.values()].map((group) => [
        group[0].source,
        group[0].combo,
        group[0].flags,
        cell(worst(group, "frameError")),
        cell(worst(group, "seekFrameError")),
        cell(worst(group, "timestampErrorMs"), 2),
        cell(worst(group, "audioErrorMs"), 1),
        `${group.filter((row) => row.pass).length}/${group.length}`,
      ]),
    ),
  );
  return rows.every((row) => row.pass);
}

const gateCombos = ({ name, t0, audioCodec }) =>
  [
    ...(name.endsWith(".mp4") && t0 === 0 ? ["direct"] : []),
    audioCodec === "aac" ? "copy+copy" : null,
    "copy+flac",
    "copy+aac",
    "transcode+flac",
    "transcode+aac",
  ].filter(Boolean);

async function firstFragmentMs(options) {
  const startedAt = performance.now();
  const child = spawn(ffmpeg[0], [...ffmpeg.slice(1), ...runArgs(options)], { stdio: ["ignore", "pipe", "inherit"] });
  let bytes = 0;
  const elapsed = await new Promise((resolve, reject) => {
    const watch = fragmentWatcher(() => resolve(performance.now() - startedAt));
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      watch(chunk);
    });
    child.on("close", () => reject(new Error("ffmpeg dừng trước đoạn đầu tiên")));
  });
  stop(child);
  return { elapsed, bytes };
}

async function latency() {
  const file = join(media, "uhd80.mkv");
  const repeats = Number(process.env.REPEATS ?? 5);
  const cases = [
    { kind: "video", mode: "copy" },
    { kind: "video", mode: "transcode", height: 720 },
    { kind: "video", mode: "transcode", height: 1080 },
    { kind: "audio", mode: "flac" },
    { kind: "audio", mode: "aac" },
  ];
  const rows = [];
  for (const options of cases) {
    // GOP 10 s: 30,1 s vừa qua keyframe, 39,5 s gần cuối GOP nên Transcode phải giải mã 9,5 s trước đó.
    for (const startS of [0, 30.1, 39.5]) {
      const runs = [];
      for (let i = 0; i < repeats; i++) {
        runs.push(await firstFragmentMs({ ...options, file, codec: "hevc", startS }));
      }
      const times = runs.map((run) => run.elapsed);
      const row = { ...options, startS, medianMs: median(times), maxMs: Math.max(...times), bytes: runs[0].bytes };
      rows.push(row);
      console.error(JSON.stringify(row));
    }
  }
  const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries", "format=bit_rate", "-of", "csv=p=0", file]);
  await writeFile(join(outdir, "latency.json"), JSON.stringify({ bitrate: Number(stdout), repeats, rows }, null, 2));
  console.log(`${(Number(stdout) / 1e6).toFixed(0)} Mbit/s, ${repeats} lượt mỗi ô, ${cpus()[0].model}\n`);
  console.log(
    markdownTable(
      ["Track", "Điểm bắt đầu (s)", "Trung vị (ms)", "Lớn nhất (ms)"],
      rows.map((row) => [
        [row.kind, row.mode, row.height].filter(Boolean).join(" "),
        row.startS,
        row.medianMs.toFixed(0),
        row.maxMs.toFixed(0),
      ]),
    ),
  );
}

// Coordinator chuyển tiếp đoạn từ media server: so tải thẳng với tải qua pts-gate-proxy.cs.
async function proxy() {
  const bytesPerSegment = 10_000_000; // 1 s ở 80 Mbit/s
  const segment = Buffer.alloc(bytesPerSegment, 7);
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": segment.length });
    response.end(segment);
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const directBase = `http://127.0.0.1:${upstream.address().port}`;
  const child = spawn("dotnet", ["run", "-c", "Release", join(here, "pts-gate-proxy.cs"), directBase], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const proxyBase = await new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
      const match = /listening on: (http:\S+)/.exec(output);
      if (match) {
        resolve(match[1]);
      }
    });
    child.on("close", () => reject(new Error(`proxy dừng: ${output}`)));
  });
  const stats = async () => (await fetch(`${proxyBase}/stats`)).json();
  const download = async (base) => {
    const startedAt = performance.now();
    const response = await fetch(`${base}/segment`);
    const reader = response.body.getReader();
    let firstByteMs = 0;
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      firstByteMs ||= performance.now() - startedAt;
      bytes += value.length;
    }
    if (bytes !== bytesPerSegment) {
      throw new Error(`thiếu dữ liệu: ${bytes}`);
    }
    return { firstByteMs, totalMs: performance.now() - startedAt };
  };
  const seconds = 20;
  const rows = [];
  for (let i = 0; i < 20; i++) {
    await download(directBase);
    await download(proxyBase); // cho JIT xong trước khi đo
  }
  for (const viewers of [1, 5]) {
    for (const [route, base] of [
      ["thẳng", directBase],
      ["qua proxy", proxyBase],
    ]) {
      const before = await stats();
      const samples = [];
      // Mỗi Viewer xin một đoạn mỗi giây, đúng nhịp phát 80 Mbit/s.
      await Promise.all(
        Array.from({ length: viewers }, async (_, viewer) => {
          const startedAt = performance.now() + (viewer * 1000) / viewers;
          for (let i = 0; i < seconds; i++) {
            await sleep(Math.max(0, startedAt + i * 1000 - performance.now()));
            samples.push(await download(base));
          }
        }),
      );
      const after = await stats();
      const row = {
        viewers,
        route,
        firstByteP50Ms: median(samples.map((s) => s.firstByteMs)),
        totalP50Ms: median(samples.map((s) => s.totalMs)),
        totalP99Ms: quantile(
          samples.map((s) => s.totalMs),
          0.99,
        ),
        proxyCpuPercent: ((after.cpuMs - before.cpuMs) / (after.wallMs - before.wallMs)) * 100,
        proxyMemoryMb: after.workingSetBytes / 1e6,
      };
      rows.push(row);
      console.error(JSON.stringify(row));
    }
  }
  child.stdin.end();
  upstream.close();
  upstream.closeAllConnections();
  await writeFile(join(outdir, "proxy.json"), JSON.stringify(rows, null, 2));
  console.log(
    markdownTable(
      ["Viewer × 80 Mbit/s", "Đường", "Byte đầu p50 (ms)", "Đoạn 10 MB p50 / p99 (ms)", "CPU proxy (% một nhân)"],
      rows.map((row) => [
        row.viewers,
        row.route,
        row.firstByteP50Ms.toFixed(1),
        `${row.totalP50Ms.toFixed(1)} / ${row.totalP99Ms.toFixed(1)}`,
        row.route === "thẳng" ? "–" : row.proxyCpuPercent.toFixed(1),
      ]),
    ),
  );
}

if (experiment === "gate") {
  process.exitCode = (await gate(["chosen"], gateCombos, "gate")) ? 0 : 1;
} else if (experiment === "controls") {
  // Đối chứng: phép đo phải thấy được bộ cờ hỏng, nếu không thì "0 frame" ở trên không chứng minh gì.
  await gate(["empty-moov", "no-discont"], () => ["copy+copy", "transcode+aac"], "controls", ["h264.mp4", "hevc.mkv"]);
} else if (experiment === "latency") {
  await latency();
} else if (experiment === "proxy") {
  await proxy();
} else {
  throw new Error(`thí nghiệm lạ: ${experiment}`);
}
