// Lab tự động nhiều Viewer (#21): mỗi tổ hợp (Delivery Mode, Source, Sync Policy) × kịch bản mở N Chrome vào cùng một
// Room của app thật, chạy kịch bản, tải timeline Skew (#20) rồi ra p99 Skew cặp xấu nhất và thời gian hồi phục.
// Chạy qua scripts/lab.sh (lo coordinator, Vite, file media và cờ Node chạy TypeScript); xem docs/lab.md.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  compareLabResults,
  distribution,
  skewRecoveryMs,
  steadyWindows,
} from "../../web/src/lib/skew/lab.ts";
import { recoveryAfterCommands, recoveryAfterJoins } from "../../web/src/lib/skew/recovery.ts";
import { frameSamplesByViewer, parseTimeline, worstPairWindows } from "../skew-report.mjs";
import { launchViewer, sleep } from "./viewer.mjs";

// Cùng cửa sổ với Skew.SkewWindowMs của coordinator và mục tiêu Skew của #4 (skew-measurement.md).
const WINDOW_MS = 500;
const NAMES = ["An", "Bình", "Chi", "Dung", "Em", "Giang", "Hà", "Khoa"];
// Hiện chỉ (Client Playback, Media File) chạy được trong app; thêm cặp mới thì thêm vào đây và vào docs/lab.md.
const COMBINATIONS = [{ deliveryMode: "clientPlayback", source: "mediaFile" }];
const POLICIES = ["waitForAll", "degradeThenSkip", "free"];

// Nhịp của kịch bản: lựa chọn của lab, đủ để mỗi lần đo có ≥ STEADY_AFTER_DISTURBANCE_MS (5 s) phát ổn định sau nó.
const WARMUP_MS = 10_000;
const BETWEEN_COMMANDS_MS = 8_000;
const SEEK_POSITIONS_S = [40, 15, 70, 5, 55, 30];
const PAUSE_MS = 4_000;
const RESUMES = 4;
const RECONNECTS = 3;
const RECONNECT_GAP_MS = 3_000;
const AFTER_LATE_JOIN_MS = 25_000;
const READY_TIMEOUT_MS = 45_000;
// Máy yếu và mạng yếu cho riêng Viewer cuối. Bản gốc ~900 kbit/s (playout-lab.sh), nên 600 kbit/s là không kham nổi
// liên tục; độ trễ 150 ms như Slow 4G của netem-proxy.mjs. CPU chậm 6 lần là mức "low-end mobile" của DevTools.
const THROTTLE_KBPS = 600;
const THROTTLE_LATENCY_MS = 150;
const CPU_SLOWDOWN = 6;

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
  // Viewer cuối vào khi Room đang phát (Joining, sync-policy.md mục 10).
  lateJoin: {
    late: true,
    async act({ host, joinLate }) {
      await host.click("play");
      await sleep(WARMUP_MS);
      await joinLate();
      await sleep(AFTER_LATE_JOIN_MS);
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
    async prepare({ last, mediaUrl }) {
      await last.throttleMedia({ url: mediaUrl, kbps: THROTTLE_KBPS, latencyMs: THROTTLE_LATENCY_MS });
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

async function createRoom(api, name) {
  const res = await fetch(`${api}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      adminPassword: env("BEKO_ADMIN_PASSWORD"),
      roomName: name,
      hostDisplayName: NAMES[0],
      rememberAdmin: true,
    }),
  });
  const body = await res.json();
  if (!body.room) {
    throw new Error(`không tạo được Room (${res.status}): ${body.code ?? ""} ${body.message ?? ""}`);
  }
  return body;
}

async function waitReady(host, count) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const states = await host.viewerStates().catch(() => []);
    if (states.length === count && states.every((s) => s !== "joining" && s !== "offline")) {
      return;
    }
    await sleep(250);
  }
  throw new Error(`sau ${READY_TIMEOUT_MS} ms vẫn chưa đủ ${count} Viewer sẵn sàng`);
}

// Một lượt: tạo Room, mở Viewer, chạy kịch bản, tải timeline.
async function runOnce({ opts, policy, scenarioName, run, timelinePath }) {
  const scenario = SCENARIOS[scenarioName];
  const created = await createRoom(opts.api, `lab ${scenarioName} ${policy} #${run}`);
  const invite = created.room.inviteCode;
  const viewers = [];
  let endMs = Infinity;
  const launch = async (i) => {
    const viewer = await launchViewer({
      chrome: opts.chrome,
      mode: opts.mode,
      slot: i,
      base: opts.base,
      invite,
      token: i === 0 ? created.hostToken : `beko-lab-viewer-${run}-${i}-${Date.now()}`,
      name: NAMES[i % NAMES.length],
      mediaFile: opts.mediaFile,
    });
    viewers[i] = viewer;
    await viewer.enter();
    return viewer;
  };
  try {
    const host = await launch(0);
    await host.setSyncPolicy(policy);
    const atStart = scenario.late ? opts.viewers - 1 : opts.viewers;
    await Promise.all(Array.from({ length: atStart - 1 }, (_, k) => launch(k + 1)));
    const ctx = {
      host,
      last: viewers[opts.viewers - 1],
      steadyMs: opts.steadyS * 1000,
      mediaUrl: `${opts.base}/${opts.mediaUrlPath}`,
      joinLate: () => launch(opts.viewers - 1),
    };
    await scenario.prepare?.(ctx);
    await waitReady(host, atStart);
    await scenario.act(ctx);
    endMs = Date.now();
    // Mẫu frame gửi theo lô mỗi giây; chờ lô cuối trước khi đóng Chrome.
    await sleep(1_500);
  } finally {
    await Promise.all(viewers.filter(Boolean).map((v) => v.close()));
  }
  const res = await fetch(`${opts.api}/api/rooms/${created.room.roomId}/telemetry`, {
    headers: { "X-Beko-Admin-Token": created.adminSession.token },
  });
  if (!res.ok) {
    throw new Error(`không tải được timeline (${res.status})`);
  }
  const text = await res.text();
  await writeFile(timelinePath, text);
  // Đóng Chrome ở cuối lượt là rời Room (Wait for All còn mở đợt chờ): không thuộc kịch bản. Coordinator chạy cùng máy
  // nên giờ của nó gần như trùng Date.now() ở đây.
  return parseTimeline(text).filter((r) => r.atServerMs <= endMs);
}

// Số đo của một lượt từ timeline: |Skew| cặp xấu nhất mỗi cửa sổ, thời gian hồi phục theo từng loại.
export function measure(rows) {
  const byViewer = frameSamplesByViewer(rows);
  const windows = worstPairWindows(byViewer, WINDOW_MS);
  const commands = rows
    .filter((r) => r.kind === "command")
    .map((r) => ({ atServerMs: r.atServerMs, kind: r.payload.kind }))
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

  const zone = (kind) => {
    const all = recoveryAfterCommands(commands, states, [kind]);
    // Lệnh play đầu tiên là bắt đầu phát, không phải resume.
    return (kind === "play" ? all.filter((r) => r.atServerMs !== firstPlay) : all).map((r) => r.recoveredMs);
  };
  const bySkew = (kind) =>
    commands
      .filter((c) => c.kind === kind && !(kind === "play" && c.atServerMs === firstPlay))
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

// Gộp các lượt lặp của cùng một tổ hợp × kịch bản thành một dòng của summary.json.
function pool(key, runs) {
  const recoveryKinds = [...new Set(runs.flatMap((m) => Object.keys(m.recovery)))];
  return {
    ...key,
    runs: runs.length,
    steadyAbsSkewMs: distribution(runs.flatMap((m) => m.steadyAbs)),
    playingAbsSkewMs: distribution(runs.flatMap((m) => m.playingAbs)),
    recoveryMs: Object.fromEntries(
      recoveryKinds.map((kind) => [kind, distribution(runs.flatMap((m) => m.recovery[kind] ?? []))]),
    ),
    laggingEvents: runs.reduce((sum, m) => sum + m.lagging, 0),
    waits: runs.reduce((sum, m) => sum + m.waits, 0),
    minSamplesPerViewer: Math.min(...runs.flatMap((m) => m.samplesPerViewer)),
  };
}

const ms = (v) => (v === null || v === undefined ? "–" : `${Math.round(v)}`);
// Percentile rơi vào lần không hồi phục trước lệnh kế tiếp: lâu hơn khoảng đo được.
const recoveryMs = (v, d) => (v === null && d.missing ? "chưa về" : ms(v));

function markdown(summary) {
  const kinds = [...new Set(summary.results.flatMap((r) => Object.keys(r.recoveryMs)))];
  const head = ["Policy", "Kịch bản", "Lượt", "Cửa sổ ổn định", "p50 ổn định", "**p99 ổn định**", "p99 cả lúc phát", "Lagging", "Đợt chờ"];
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
      `${r.deliveryMode}/${r.source}/${r.syncPolicy}`,
      r.scenario,
      r.runs,
      r.steadyAbsSkewMs.count,
      ms(r.steadyAbsSkewMs.p50),
      `**${ms(r.steadyAbsSkewMs.p99)}**`,
      ms(r.playingAbsSkewMs.p99),
      r.laggingEvents,
      r.waits,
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
      viewers: { type: "string", default: "5" },
      repeat: { type: "string", default: "1" },
      "steady-s": { type: "string", default: "60" },
      mode: { type: "string", default: "headless" },
      out: { type: "string" },
    },
  });
  const opts = {
    base: env("BASE_URL"),
    api: env("API_URL"),
    chrome: env("CHROME"),
    mediaFile: resolve(env("LAB_MEDIA_FILE")),
    mediaUrlPath: env("LAB_MEDIA_URL_PATH"),
    scenarios: list(values.scenarios, Object.keys(SCENARIOS), "kịch bản"),
    policies: list(values.policies, POLICIES, "Sync Policy"),
    viewers: Number(values.viewers),
    repeat: Number(values.repeat),
    steadyS: Number(values["steady-s"]),
    mode: list(values.mode, ["headless", "headed"], "mode")[0],
  };
  if (!(opts.viewers >= 2 && opts.repeat >= 1 && opts.steadyS >= 10)) {
    throw new Error("cần --viewers ≥ 2, --repeat ≥ 1, --steady-s ≥ 10");
  }
  const startedAt = new Date().toISOString();
  const out = resolve(values.out ?? join("lab-results", startedAt.replace(/[:.]/g, "-")));
  await mkdir(join(out, "timelines"), { recursive: true });

  const results = [];
  for (const combo of COMBINATIONS) {
    for (const policy of opts.policies) {
      for (const scenarioName of opts.scenarios) {
        const runs = [];
        for (let i = 1; i <= opts.repeat; i++) {
          const file = `${combo.deliveryMode}-${combo.source}-${policy}-${scenarioName}-${i}.ndjson`;
          const t0 = Date.now();
          const rows = await runOnce({ opts, policy, scenarioName, run: i, timelinePath: join(out, "timelines", file) });
          const m = measure(rows);
          runs.push(m);
          const p99 = distribution(m.steadyAbs).p99;
          console.error(
            `${policy} ${scenarioName} #${i}: p99 ổn định ${ms(p99)} ms, ${m.steadyAbs.length} cửa sổ, ` +
              `${m.lagging} Lagging, ${((Date.now() - t0) / 1000).toFixed(0)} s`,
          );
        }
        results.push(pool({ ...combo, syncPolicy: policy, scenario: scenarioName }, runs));
      }
    }
  }

  const summary = {
    version: 1,
    startedAt,
    commit: git(["rev-parse", "--short", "HEAD"]) + (git(["status", "--porcelain"]) ? "-dirty" : ""),
    chrome: execFileSync(opts.chrome, ["--version"], { encoding: "utf8" }).trim().replace(/^\D+/, ""),
    mode: opts.mode,
    machine: `${platform()} ${release()}, ${cpus().length} CPU`,
    viewers: opts.viewers,
    repeat: opts.repeat,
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
      "max-recovery-increase-ms": { type: "string" },
    },
  });
  if (positionals.length !== 2) {
    throw new Error("dùng: lab.sh compare <cũ/summary.json> <mới/summary.json> [--max-p99-increase-ms N] [--max-recovery-increase-ms N]");
  }
  const [base, next] = await Promise.all(positionals.map(async (p) => JSON.parse(await readFile(p, "utf8"))));
  for (const field of ["mode", "viewers", "machine", "steadyS"]) {
    if (base[field] !== next[field]) {
      console.error(`cảnh báo: hai lần chạy khác ${field} (${base[field]} → ${next[field]}); số không so trực tiếp được`);
    }
  }
  const limit = (v) => (v === undefined ? undefined : Number(v));
  const rows = compareLabResults(base.results, next.results, {
    maxP99IncreaseMs: limit(values["max-p99-increase-ms"]),
    maxRecoveryIncreaseMs: limit(values["max-recovery-increase-ms"]),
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

const [command, ...rest] = process.argv.slice(2);
const commands = { run, compare };
if (!commands[command]) {
  console.error("dùng: lab.sh run [tuỳ chọn] | lab.sh compare <cũ/summary.json> <mới/summary.json>; xem docs/lab.md");
  process.exit(1);
}
await commands[command](rest);
