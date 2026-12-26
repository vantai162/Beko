// Lab tự động nhiều Viewer (#21): mỗi tổ hợp (Delivery Mode, Source, Sync Policy) × kịch bản mở N Chrome vào cùng một
// Room của app thật, chạy kịch bản, tải timeline Skew (#20) rồi ra p99 Skew cặp xấu nhất và thời gian hồi phục.
// Chạy qua scripts/lab.sh (lo coordinator, Vite, file media và cờ Node chạy TypeScript); xem docs/lab.md.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  compareLabResults,
  distribution,
  LAB_COMMAND_GAP_MS,
  RECOVERY_INCREASE_LIMITS_MS,
  recoveryDistribution,
  skewRecoveryMs,
  steadyWindows,
} from "../../web/src/lib/skew/lab.ts";
import { recoveryAfterCommands, recoveryAfterJoins } from "../../web/src/lib/skew/recovery.ts";
import { frameSamplesByViewer, parseTimeline, worstPairWindows } from "../skew-report.mjs";
import { degradeLog, degradeProblems } from "./degrade.mjs";
import { launchViewer, sleep } from "./viewer.mjs";

// Cùng cửa sổ với Skew.SkewWindowMs của coordinator và mục tiêu Skew của #4 (skew-measurement.md).
const WINDOW_MS = 500;
const NAMES = ["An", "Bình", "Chi", "Dung", "Em", "Giang", "Hà", "Khoa"];
// Hiện chỉ (Client Playback, Media File) chạy được trong app; thêm cặp mới thì thêm vào đây và vào docs/lab.md. mixed: Viewer
// cuối Transcode hình, hai người đầu Direct Play, những người còn lại Remux (media-delivery.md mục 12). direct không ghi
// playback vào kết quả, để so được với các lần chạy trước khi có mixed.
const COMBINATIONS = {
  direct: { deliveryMode: "clientPlayback", source: "mediaFile" },
  mixed: { deliveryMode: "clientPlayback", source: "mediaFile", playback: "mixed" },
};
const MIXED_DIRECT_VIEWERS = 2;
const MEDIA_FPS = 24;
const forcedMethod = (index, viewers) =>
  index === viewers - 1 ? "transcodeVideo" : index >= MIXED_DIRECT_VIEWERS ? "remux" : null;
const POLICIES = ["waitForAll", "degradeThenSkip", "free"];

// Nhịp của kịch bản: lựa chọn của lab, đủ để mỗi lần đo có ≥ STEADY_AFTER_DISTURBANCE_MS (5 s) phát ổn định sau nó.
const WARMUP_MS = 10_000;
const BETWEEN_COMMANDS_MS = LAB_COMMAND_GAP_MS;
const SEEK_POSITIONS_S = [40, 15, 70, 5, 55, 30];
const PAUSE_MS = 4_000;
const RESUMES = 4;
const RECONNECTS = 3;
const RECONNECT_GAP_MS = 3_000;
// Lần lượt vào và ở lại: rời Room làm Wait for All mở đợt chờ, người vào sau sẽ gặp Room đang dừng.
const LATE_JOINS = 3;
const READY_TIMEOUT_MS = 45_000;
// Máy yếu và mạng yếu cho riêng Viewer cuối. Bản gốc ~900 kbit/s (playout-lab.sh), nên 600 kbit/s là không kham nổi
// liên tục; độ trễ 150 ms như Slow 4G của netem-proxy.mjs. CPU chậm 6 lần là mức "low-end mobile" của DevTools.
const THROTTLE_KBPS = 600;
const THROTTLE_LATENCY_MS = 150;
const CPU_SLOWDOWN = 6;
// Dưới cả mức thấp nhất của ladder.mp4, để Viewer cuối đi hết các mức rồi bị nhảy.
const LADDER_THROTTLE_KBPS = 300;
const LADDER_DOWN_TIMEOUT_MS = 180_000;
// 3 lần lên, mỗi lần sau ít nhất upgradeStableMs (60 s) ổn định.
const LADDER_UP_TIMEOUT_MS = 270_000;
// Máy lab hết CPU (build khác đang chạy, --parallel quá cao) thì mọi Viewer cùng khựng và số đo nói về máy lab chứ không
// về Beko. Lựa chọn của lab: mẫu 1 s còn dưới 10% CPU rảnh là bão hoà, quá 1/30 số mẫu (ít nhất 2, tức kịch bản ~1 phút)
// thì bỏ lượt và chạy lại.
const CPU_SAMPLE_MS = 1_000;
const SATURATED_IDLE = 0.1;
const MIN_SATURATED_LIMIT = 2;
const SATURATED_FRACTION = 1 / 30;
const MAX_REJECTED_PER_RUN = 5;

const SCENARIOS = {
  // Phát liên tục: p99 Skew lúc ổn định.
  steady: {
    async act({ host, steadyMs }) {
      await host.click("play");
      await sleep(steadyMs);
    },
  },
  seek: {
    async act({ host }) {
      await host.click("play");
      await sleep(WARMUP_MS);
      for (const s of SEEK_POSITIONS_S) {
        await host.seek(s);
        await sleep(BETWEEN_COMMANDS_MS);
      }
    },
  },
  pauseResume: {
    async act({ host }) {
      await host.click("play");
      await sleep(WARMUP_MS);
      for (let i = 0; i < RESUMES; i++) {
        await host.click("pause");
        await sleep(PAUSE_MS);
        await host.click("play");
        await sleep(BETWEEN_COMMANDS_MS);
      }
    },
  },
  // LATE_JOINS Viewer cuối lần lượt vào khi Room đang phát (Joining, sync-policy.md mục 10).
  lateJoin: {
    late: LATE_JOINS,
    async act({ host, joinLate }) {
      await host.click("play");
      await sleep(WARMUP_MS);
      for (let i = 0; i < LATE_JOINS; i++) {
        await joinLate(i);
        await sleep(BETWEEN_COMMANDS_MS);
      }
    },
  },
  reconnect: {
    async act({ host, last }) {
      await host.click("play");
      await sleep(WARMUP_MS);
      for (let i = 0; i < RECONNECTS; i++) {
        await last.reconnect(RECONNECT_GAP_MS);
        await sleep(BETWEEN_COMMANDS_MS);
      }
    },
  },
  // Viewer cuối tải Media File qua mạng bị bóp.
  throttle: {
    async prepare({ last }) {
      await last.throttleMedia({ kbps: THROTTLE_KBPS, latencyMs: THROTTLE_LATENCY_MS });
    },
    async act({ host, steadyMs }) {
      await host.click("play");
      await sleep(steadyMs);
    },
  },
  // Viewer cuối chạy trên "máy chậm".
  slowViewer: {
    async prepare({ last }) {
      await last.slowCpu(CPU_SLOWDOWN);
    },
    async act({ host, steadyMs }) {
      await host.click("play");
      await sleep(steadyMs);
    },
  },
};

// Degrade then Skip (#11): Viewer cuối nghẽn mạng tới khi bị nhảy, rồi mạng tốt lại tới khi về mức đã chọn.
SCENARIOS.degradeLadder = {
  media: "ladder",
  policies: ["degradeThenSkip", "waitForAll"],
  playback: ["direct"],
  async prepare({ last }) {
    await last.throttleMedia({ kbps: LADDER_THROTTLE_KBPS, latencyMs: THROTTLE_LATENCY_MS });
  },
  async act({ host, last }) {
    await host.click("play");
    const deadline = Date.now() + LADDER_DOWN_TIMEOUT_MS;
    while (!(await last.lagNotice())?.includes("bạn được nhảy")) {
      if (Date.now() > deadline) throw new Error(`chưa hạ hết mức: ${await last.lagNotice()}`);
      await sleep(250);
    }
    await last.unthrottleMedia();
    await last.waitForLag(false, LADDER_UP_TIMEOUT_MS, "về lại mức đã chọn");
    await sleep(BETWEEN_COMMANDS_MS);
  },
  problems: (rows, policy) => degradeProblems(rows, { ladder: true, mayWait: policy === "waitForAll" }),
};
// Như trên nhưng Viewer cuối tắt "Cho phép tạm hạ khi bị lag": chỉ bị nhảy.
SCENARIOS.degradeOff = {
  media: "ladder",
  policies: ["degradeThenSkip"],
  playback: ["direct"],
  async prepare({ last }) {
    if (!(await last.click("allow-degrade"))) throw new Error("không tắt được tạm hạ");
    await last.throttleMedia({ kbps: LADDER_THROTTLE_KBPS, latencyMs: THROTTLE_LATENCY_MS });
  },
  async act({ host, steadyMs }) {
    await host.click("play");
    await sleep(steadyMs);
  },
  problems: (rows) => degradeProblems(rows, { ladder: false, mayWait: false }),
};

function env(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`thiếu biến môi trường ${name} (scripts/lab.sh đặt sẵn)`);
  }
  return value;
}

function list(value, allowed, what) {
  const items = value.split(",").filter(Boolean);
  const unknown = items.filter((i) => !allowed.includes(i));
  if (unknown.length) {
    throw new Error(`${what} lạ: ${unknown.join(", ")}; có: ${allowed.join(", ")}`);
  }
  return items;
}

async function createRoom(api, name, sourceTarget) {
  const res = await fetch(`${api}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      adminPassword: env("BEKO_ADMIN_PASSWORD"),
      roomName: name,
      hostDisplayName: NAMES[0],
      rememberAdmin: true,
      sourceTarget,
    }),
  });
  const body = await res.json();
  if (!body.room) {
    throw new Error(`không tạo được Room (${res.status}): ${body.code ?? ""} ${body.message ?? ""}`);
  }
  return body;
}

// Direct Play cần Media Analysis của file (#47). Room ở đây chỉ để lấy phiên admin.
async function analyzeMedia(api, path) {
  const { adminSession } = await createRoom(api, "lab chuẩn bị");
  const res = await fetch(`${api}/api/library/analysis`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Beko-Admin-Token": adminSession.token },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) {
    throw new Error(`không phân tích được ${path} (${res.status}): ${await res.text()}`);
  }
}

function watchCpu() {
  const read = () => {
    const times = cpus().map((c) => c.times);
    const idle = times.reduce((sum, t) => sum + t.idle, 0);
    return { idle, total: times.reduce((sum, t) => sum + t.user + t.nice + t.sys + t.irq + t.idle, 0) };
  };
  const idles = [];
  let last = read();
  const timer = setInterval(() => {
    const now = read();
    idles.push((now.idle - last.idle) / (now.total - last.total));
    last = now;
  }, CPU_SAMPLE_MS);
  return () => {
    clearInterval(timer);
    return {
      meanIdle: idles.reduce((sum, v) => sum + v, 0) / idles.length,
      saturated: idles.filter((v) => v < SATURATED_IDLE).length,
      saturatedLimit: Math.max(MIN_SATURATED_LIMIT, Math.floor(idles.length * SATURATED_FRACTION)),
    };
  };
}

async function waitReady(host, count) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let states = [];
  while (Date.now() < deadline) {
    states = await host.viewerStates().catch(() => []);
    if (states.length === count && states.every((s) => s !== "joining" && s !== "offline")) {
      return;
    }
    await sleep(250);
  }
  throw new Error(`sau ${READY_TIMEOUT_MS} ms vẫn chưa đủ ${count} Viewer sẵn sàng: ${states.join(", ")}`);
}

// Một lượt: tạo Room, mở Viewer, chạy kịch bản, tải timeline.
async function runOnce({ opts, combo, policy, scenarioName, run, timelinePath }) {
  const scenario = SCENARIOS[scenarioName];
  const created = await createRoom(opts.api, `lab ${scenarioName} ${policy} #${run}`, scenario.media === "ladder" ? opts.ladderMediaPath : combo.playback === "mixed" ? opts.mixedMediaPath : opts.mediaPath);
  const invite = created.room.inviteCode;
  const viewers = [];
  const mixed = combo.playback === "mixed";
  let endMs = Infinity;
  let cpu;
  let frameChecks = [];
  const saveTimeline = async () => {
    const res = await fetch(`${opts.api}/api/rooms/${created.room.roomId}/telemetry`, {
      headers: { "X-Beko-Admin-Token": created.adminSession.token },
    });
    if (!res.ok) {
      throw new Error(`không tải được timeline (${res.status})`);
    }
    const text = await res.text();
    await writeFile(timelinePath, text);
    return text;
  };
  const launch = async (i) => {
    const viewer = await launchViewer({
      chrome: opts.chrome,
      mode: opts.mode,
      slot: i,
      base: opts.base,
      invite,
      token: i === 0 ? created.hostToken : `beko-lab-viewer-${run}-${i}-${Date.now()}`,
      name: NAMES[i % NAMES.length],
      forceMethod: mixed ? forcedMethod(i, opts.viewers) : null,
      frameCheckFps: mixed ? MEDIA_FPS : null,
    });
    viewers[i] = viewer;
    opts.chromeVersion = viewer.chromeVersion;
    await viewer.enter();
    if (mixed) {
      const viaMse = await viewer.evaluate("document.querySelector('video').src.startsWith('blob:')");
      if (viaMse !== (forcedMethod(i, opts.viewers) !== null)) {
        throw new Error(`${viewer.name} không phát theo cách lab đặt (MSE: ${viaMse})`);
      }
    }
    return viewer;
  };
  try {
    const host = await launch(0);
    await host.setSyncPolicy(policy);
    const atStart = opts.viewers - (scenario.late ?? 0);
    await Promise.all(Array.from({ length: atStart - 1 }, (_, k) => launch(k + 1)));
    const ctx = {
      host,
      last: viewers[opts.viewers - 1],
      steadyMs: opts.steadyS * 1000,
      joinLate: (i) => launch(atStart + i),
    };
    await scenario.prepare?.(ctx);
    await waitReady(host, atStart);
    const stopCpu = watchCpu();
    try {
      await scenario.act(ctx);
    } catch (error) {
      // Lượt hỏng vẫn để lại timeline để xem vì sao.
      await saveTimeline().catch(() => undefined);
      throw error;
    } finally {
      cpu = stopCpu();
    }
    endMs = Date.now();
    // Mẫu frame gửi theo lô mỗi giây; chờ lô cuối trước khi đóng Chrome.
    await sleep(1_500);
    if (mixed) {
      frameChecks = await Promise.all(viewers.map((v) => v.evaluate("window.labFrameCheck")));
      const watching = await host.evaluate("document.body.innerText");
      if (!watching.includes("Transcode hình")) {
        throw new Error("không có Viewer nào đang Transcode hình");
      }
    }
  } finally {
    await Promise.all(viewers.filter(Boolean).map((v) => v.close()));
  }
  const text = await saveTimeline();
  // Đóng Chrome ở cuối lượt là rời Room (Wait for All còn mở đợt chờ): không thuộc kịch bản. Coordinator chạy cùng máy
  // nên giờ của nó gần như trùng Date.now() ở đây.
  return { rows: parseTimeline(text).filter((r) => r.atServerMs <= endMs), cpu, frameChecks };
}

// Số đo của một lượt từ timeline: |Skew| cặp xấu nhất mỗi cửa sổ, thời gian hồi phục theo từng loại.
export function measure(rows) {
  const byViewer = frameSamplesByViewer(rows);
  const windows = worstPairWindows(byViewer, WINDOW_MS);
  const commands = rows
    .filter((r) => r.kind === "command")
    .map((r) => ({ atServerMs: r.atServerMs, leadMs: r.payload.leadMs, kind: r.payload.kind, issuedBy: r.payload.issuedBy }))
    .sort((a, b) => a.atServerMs - b.atServerMs);
  const states = rows
    .filter((r) => r.kind === "stateChanged")
    .map((r) => ({ viewerId: r.viewerId, atServerMs: r.atServerMs, state: r.payload.state }));
  const joins = rows
    .filter((r) => r.kind === "viewerJoined")
    .map((r) => ({ viewerId: r.viewerId, atServerMs: r.atServerMs, rejoined: !!r.payload.rejoined }));
  const leaves = rows.filter((r) => r.kind === "viewerLeft").map((r) => ({ viewerId: r.viewerId, atServerMs: r.atServerMs }));
  const firstPlay = commands.find((c) => c.kind === "play")?.atServerMs ?? Infinity;
  const disturbances = [
    ...commands.map((c) => c.atServerMs),
    ...joins.map((j) => j.atServerMs),
    ...leaves.map((l) => l.atServerMs),
    ...states.filter((s) => s.state === "lagging" || s.state === "joining").map((s) => s.atServerMs),
  ];
  const playing = windows.filter((w) => w.startMs >= firstPlay);
  const nextCommandAfter = (at) => commands.find((c) => c.atServerMs > at)?.atServerMs ?? Infinity;
  const lastSampleMs = Math.max(...[...byViewer.values()].flat().map((s) => s.presentedAtMs), 0);

  // Không phải resume: lệnh play đầu tiên (bắt đầu phát) và lệnh phát lại khi một đợt chờ của Wait for All kết thúc.
  const notResume = new Set(
    commands
      .filter((c, i) => c.kind === "play" && (c.atServerMs === firstPlay || commands[i - 1]?.issuedBy === "waitForAll"))
      .map((c) => c.atServerMs),
  );
  const zone = (kind) =>
    recoveryAfterCommands(commands, states, [kind])
      .filter((r) => !notResume.has(r.atServerMs))
      .map((r) => r.recoveredMs);
  const bySkew = (kind) =>
    commands
      .filter((c) => c.kind === kind && !notResume.has(c.atServerMs))
      .map((c) => skewRecoveryMs(windows, c.atServerMs, Math.min(nextCommandAfter(c.atServerMs), lastSampleMs), WINDOW_MS));
  const afterJoins = recoveryAfterJoins(joins, states, leaves, firstPlay);

  const recovery = {
    seek: zone("seek"),
    resume: zone("play"),
    lateJoin: afterJoins.filter((j) => !j.rejoined).map((j) => j.recoveredMs),
    reconnect: afterJoins.filter((j) => j.rejoined).map((j) => j.recoveredMs),
    seekSkew: bySkew("seek"),
    resumeSkew: bySkew("play"),
  };
  return {
    steadyAbs: steadyWindows(playing, disturbances, WINDOW_MS).map((w) => Math.abs(w.meanMs)),
    playingAbs: playing.map((w) => Math.abs(w.meanMs)),
    recovery: Object.fromEntries(Object.entries(recovery).filter(([, values]) => values.length > 0)),
    lagging: states.filter((s) => s.state === "lagging").length,
    // Wait for All mở một đợt chờ bằng lệnh pause do coordinator tự phát (RoomPlaybackService, PlaybackIssuers).
    waits: rows.filter((r) => r.kind === "command" && r.payload.kind === "pause" && r.payload.issuedBy === "waitForAll")
      .length,
    samplesPerViewer: [...byViewer.values()].map((s) => s.length),
  };
}

// Số lượt mà RECOVERY_INCREASE_LIMITS_MS được tính cho.
const MIN_REPEAT_TO_JUDGE = 4;
// Baseline thời gian hồi phục (#22, docs/research/recovery-baseline.md): compare dùng nó khi chỉ được đưa một file.
const BASELINE_FILE = join(import.meta.dirname, "recovery-baseline.json");

const poolFrameChecks = (checks) => ({
  checked: checks.reduce((sum, c) => sum + c.checked, 0),
  off: checks.reduce((sum, c) => sum + c.off, 0),
  maxFrames: Math.max(...checks.map((c) => c.maxFrames)),
});

// Gộp các lượt lặp của cùng một tổ hợp × kịch bản thành một dòng của summary.json.
export function pool(key, runs) {
  const recoveryKinds = [...new Set(runs.flatMap((m) => Object.keys(m.recovery)))];
  return {
    ...key,
    runs: runs.length,
    steadyAbsSkewMs: distribution(runs.flatMap((m) => m.steadyAbs)),
    playingAbsSkewMs: distribution(runs.flatMap((m) => m.playingAbs)),
    recoveryMs: Object.fromEntries(
      recoveryKinds.map((kind) => [kind, recoveryDistribution(runs.flatMap((m) => m.recovery[kind] ?? []))]),
    ),
    laggingEvents: runs.reduce((sum, m) => sum + m.lagging, 0),
    waits: runs.reduce((sum, m) => sum + m.waits, 0),
    minSamplesPerViewer: Math.min(...runs.flatMap((m) => m.samplesPerViewer)),
    ...(runs.some((m) => m.degradeLog) ? { degradeLogs: runs.map((m) => m.degradeLog) } : {}),
    ...(key.playback === "mixed" ? { frameCheck: poolFrameChecks(runs.flatMap((m) => m.frameChecks)) } : {}),
  };
}

const ms = (v) => (v === null || v === undefined ? "–" : `${Math.round(v)}`);
// Percentile rơi vào lần không hồi phục trước lệnh kế tiếp: lâu hơn khoảng đo được.
const recoveryMs = (v, d) => (v === null && d.missing ? "chưa về" : ms(v));

function markdown(summary) {
  const kinds = [...new Set(summary.results.flatMap((r) => Object.keys(r.recoveryMs)))];
  const head = ["Policy", "Kịch bản", "Lượt", "Cửa sổ ổn định", "p50 ổn định", "**p99 ổn định**", "p99 cả lúc phát", "Lagging", "Đợt chờ", "Frame lệch số in"];
  const lines = [
    `# Lab nhiều Viewer: ${summary.startedAt}`,
    "",
    `${summary.viewers} Viewer, Chrome ${summary.chrome} ${summary.mode}, commit ${summary.commit}, ${summary.machine}.`,
    "Skew: |trung bình cửa sổ 500 ms| của cặp Viewer xấu nhất, ms. Hồi phục: p50 / p95 ms (số lần không hồi phục).",
    "",
    `| ${[...head, ...kinds].join(" | ")} |`,
    `| ${[...head, ...kinds].map(() => "---").join(" | ")} |`,
  ];
  for (const r of summary.results) {
    const cells = [
      [r.deliveryMode, r.source, r.playback, r.syncPolicy].filter(Boolean).join("/"),
      r.scenario,
      r.runs,
      r.steadyAbsSkewMs.count,
      ms(r.steadyAbsSkewMs.p50),
      `**${ms(r.steadyAbsSkewMs.p99)}**`,
      ms(r.playingAbsSkewMs.p99),
      r.laggingEvents,
      r.waits,
      r.frameCheck ? `${r.frameCheck.off}/${r.frameCheck.checked}` : "",
      ...kinds.map((k) => {
        const d = r.recoveryMs[k];
        return d ? `${recoveryMs(d.p50, d)} / ${recoveryMs(d.p95, d)}${d.missing ? ` (${d.missing})` : ""}` : "";
      }),
    ];
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

function git(args) {
  try {
    return execFileSync("git", args, { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function run(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      scenarios: { type: "string", default: Object.keys(SCENARIOS).join(",") },
      policies: { type: "string", default: POLICIES.join(",") },
      playback: { type: "string", default: Object.keys(COMBINATIONS).join(",") },
      viewers: { type: "string", default: "5" },
      repeat: { type: "string", default: "1" },
      parallel: { type: "string", default: "1" },
      "steady-s": { type: "string", default: "60" },
      mode: { type: "string", default: "headless" },
      out: { type: "string" },
    },
  });
  const opts = {
    base: env("BASE_URL"),
    api: env("API_URL"),
    chrome: env("CHROME"),
    mediaPath: env("LAB_MEDIA_PATH"),
    combinations: list(values.playback, Object.keys(COMBINATIONS), "cách phát").map((name) => COMBINATIONS[name]),
    scenarios: list(values.scenarios, Object.keys(SCENARIOS), "kịch bản"),
    policies: list(values.policies, POLICIES, "Sync Policy"),
    viewers: Number(values.viewers),
    repeat: Number(values.repeat),
    parallel: Number(values.parallel),
    steadyS: Number(values["steady-s"]),
    mode: list(values.mode, ["headless", "headed"], "mode")[0],
  };
  if (!(opts.viewers >= LATE_JOINS + 1 && opts.repeat >= 1 && opts.parallel >= 1 && opts.steadyS >= 10)) {
    throw new Error(`cần --viewers ≥ ${LATE_JOINS + 1}, --repeat ≥ 1, --parallel ≥ 1, --steady-s ≥ 10`);
  }
  const startedAt = new Date().toISOString();
  const out = resolve(values.out ?? join("lab-results", startedAt.replace(/[:.]/g, "-")));
  await mkdir(join(out, "timelines"), { recursive: true });
  if (opts.combinations.includes(COMBINATIONS.mixed)) {
    opts.mixedMediaPath = env("LAB_MIXED_MEDIA_PATH");
    await analyzeMedia(opts.api, opts.mixedMediaPath);
  }
  await analyzeMedia(opts.api, opts.mediaPath);
  if (opts.scenarios.some((name) => SCENARIOS[name].media === "ladder")) {
    opts.ladderMediaPath = env("LAB_LADDER_MEDIA_PATH");
    await analyzeMedia(opts.api, opts.ladderMediaPath);
  }

  const groups = opts.combinations.flatMap((combo) =>
    opts.policies.flatMap((policy) =>
      opts.scenarios
        .filter((name) => {
          const { policies = POLICIES, playback } = SCENARIOS[name];
          return policies.includes(policy) && (!playback || playback.includes(combo.playback ?? "direct"));
        })
        .map((scenarioName) => ({ combo, policy, scenarioName, runs: [], rejected: 0 })),
    ),
  );
  // Mỗi vòng lặp chạy đủ mọi ô rồi mới lặp lại, để tải máy đổi theo thời gian không dồn vào một ô.
  const queue = Array.from({ length: opts.repeat }, (_, i) => groups.map((group) => ({ group, i: i + 1 }))).flat();
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { group, i } = job;
      const { combo, policy, scenarioName } = group;
      const file = `${combo.deliveryMode}-${combo.source}-${combo.playback ?? "direct"}-${policy}-${scenarioName}-${i}.ndjson`;
      const t0 = Date.now();
      const { rows, cpu, frameChecks } = await runOnce({ opts, combo, policy, scenarioName, run: i, timelinePath: join(out, "timelines", file) });
      const idle = `CPU rảnh ${Math.round(cpu.meanIdle * 100)}%`;
      if (cpu.saturated > cpu.saturatedLimit) {
        group.rejected++;
        console.error(`${combo.playback ?? "direct"} ${policy} ${scenarioName} #${i}: bỏ, ${cpu.saturated} s hết CPU (${idle}); chạy lại sau`);
        if (group.rejected > MAX_REJECTED_PER_RUN * opts.repeat) {
          throw new Error("máy lab hết CPU quá nhiều lượt; tắt bớt việc khác hoặc giảm --parallel");
        }
        queue.push(job);
        continue;
      }
      const m = { ...measure(rows), frameChecks };
      const problems = SCENARIOS[scenarioName].problems?.(rows, policy);
      if (problems) {
        m.degradeLog = degradeLog(rows);
        console.error(m.degradeLog.map((s) => `  ${s.atS.toFixed(1)} s ${s.what}`).join("\n"));
        if (problems.length) {
          console.error(`  SAI: ${problems.join("; ")}`);
          process.exitCode = 1;
        }
      }
      group.runs.push(m);
      console.error(
        `${combo.playback ?? "direct"} ${policy} ${scenarioName} #${i}: p99 ổn định ${ms(distribution(m.steadyAbs).p99)} ms, ` +
          `${m.steadyAbs.length} cửa sổ, ít nhất ${Math.min(...m.samplesPerViewer)} frame/Viewer, ${m.lagging} Lagging, ${m.waits} đợt chờ, ${idle}, ${cpu.saturated} s hết CPU, ${((Date.now() - t0) / 1000).toFixed(0)} s`,
      );
    }
  };
  await Promise.all(Array.from({ length: opts.parallel }, worker));
  const results = groups.map((g) => pool({ ...g.combo, syncPolicy: g.policy, scenario: g.scenarioName, rejectedRuns: g.rejected }, g.runs));

  const summary = {
    version: 1,
    startedAt,
    commit: git(["rev-parse", "--short", "HEAD"]) + (git(["status", "--porcelain"]) ? "-dirty" : ""),
    chrome: opts.chromeVersion,
    mode: opts.mode,
    machine: `${platform()} ${release()}, ${cpus().length} CPU`,
    viewers: opts.viewers,
    repeat: opts.repeat,
    parallel: opts.parallel,
    steadyS: opts.steadyS,
    windowMs: WINDOW_MS,
    results,
  };
  await writeFile(join(out, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(join(out, "summary.md"), markdown(summary));
  console.log(markdown(summary));
  console.error(`kết quả: ${out}/summary.json, summary.md, timelines/`);
}

async function compare(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      "max-p99-increase-ms": { type: "string" },
    },
  });
  if (positionals.length !== 1 && positionals.length !== 2) {
    throw new Error("dùng: lab.sh compare [cũ/summary.json, mặc định baseline] <mới/summary.json> [--max-p99-increase-ms N]");
  }
  const files = positionals.length === 1 ? [BASELINE_FILE, positionals[0]] : positionals;
  const [base, next] = await Promise.all(files.map(async (p) => JSON.parse(await readFile(p, "utf8"))));
  for (const field of ["mode", "viewers", "machine", "parallel", "steadyS"]) {
    if (base[field] !== next[field]) {
      console.error(`cảnh báo: hai lần chạy khác ${field} (${base[field]} → ${next[field]}); số không so trực tiếp được`);
    }
  }
  if (next.repeat < MIN_REPEAT_TO_JUDGE) {
    console.error(`cảnh báo: lần mới chỉ có ${next.repeat} lượt mỗi ô; ngưỡng hồi phục đặt cho ≥ ${MIN_REPEAT_TO_JUDGE} lượt`);
  }
  const limit = (v) => (v === undefined ? undefined : Number(v));
  const rows = compareLabResults(base.results, next.results, {
    maxP99IncreaseMs: limit(values["max-p99-increase-ms"]),
    recoveryIncreaseMs: RECOVERY_INCREASE_LIMITS_MS,
  });
  console.log(`So ${base.startedAt} (${base.commit}) → ${next.startedAt} (${next.commit}), ms\n`);
  console.log("| Tổ hợp / kịch bản | Số đo | Cũ | Mới | Chênh | |");
  console.log("| --- | --- | --- | --- | --- | --- |");
  for (const r of rows) {
    const delta = r.deltaMs === null ? "–" : `${r.deltaMs > 0 ? "+" : ""}${Math.round(r.deltaMs)}`;
    console.log(`| ${r.key} | ${r.metric} | ${ms(r.baseMs)} | ${ms(r.nextMs)} | ${delta} | ${r.regressed ? "**tệ đi**" : ""} |`);
  }
  const regressed = rows.filter((r) => r.regressed);
  if (regressed.length) {
    console.error(`${regressed.length} số đo tệ đi quá giới hạn`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2);
  const commands = { run, compare };
  if (!commands[command]) {
    console.error("dùng: lab.sh run [tuỳ chọn] | lab.sh compare [cũ/summary.json] <mới/summary.json>; xem docs/lab.md");
    process.exit(1);
  }
  await commands[command](rest);
}
