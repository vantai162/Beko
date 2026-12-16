// Chạy lại số đo thô 10 Hz của lab (zoneTicks trong raw-*.json của playout-lab.sh zones) qua đúng bộ phân vùng của app
// (web/src/lib/sync/zones.ts) với nhiều bộ ngưỡng, để chọn ngưỡng ba vùng In sync / Correcting / Lagging và ngưỡng hạ
// của Degrade then Skip từ số đo (docs/research/sync-zones.md, #6). In JSON ra stdout.
// Dùng: node --experimental-strip-types zone-replay.mjs <raw.json> [raw.json ...]
import { readFile } from "node:fs/promises";

import { summarize } from "../../../web/src/lib/skew/skew.ts";
import { CLIENT_PLAYBACK_DEGRADE, initialDegradeState, nextDegrade } from "../../../web/src/lib/sync/degrade.ts";
import { CLIENT_PLAYBACK_ZONES, initialZoneState, nextZoneState } from "../../../web/src/lib/sync/zones.ts";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("dùng: zone-replay.mjs <raw.json> [raw.json ...]");
  process.exit(1);
}

// Cửa sổ "ổn định" như client-playback-sync.md mục 3: cách lệnh hoặc nhiễu gần nhất ≥ 5 s.
const SETTLE_MS = 5_000;
// Cửa sổ đếm đợt Lagging cho ngưỡng hạ của Degrade then Skip.
const DEGRADE_WINDOWS_MS = [10_000, 20_000, 30_000];
// Original và một bản Transcode: hành động đầu tiên là hạ; replay không đổi được Variant nên chỉ xét hành động đầu.
const DEGRADE_LEVELS = 2;

const runs = await Promise.all(files.map(async (f) => ({ file: f, viewers: JSON.parse(await readFile(f, "utf8")) })));

function disturbancesOf(viewer) {
  const commands = viewer.timeline.map((a) => a.atServerMs);
  const own = viewer.events.filter((e) => ["stall", "joinRequested", "reconnectRequested"].includes(e.kind));
  return [...commands, ...own.map((e) => e.atMs)].sort((a, b) => a - b);
}

function isSteady(atMs, disturbances, viewer) {
  const last = disturbances.filter((d) => d <= atMs).pop();
  // Lúc Room dừng (pause → resume) không tính.
  const paused = viewer.timeline.some((a, i) => !a.playing && atMs >= a.atServerMs && atMs < (viewer.timeline[i + 1]?.atServerMs ?? Infinity));
  return last !== undefined && atMs - last >= SETTLE_MS && !paused;
}

function replay(ticks, thresholds) {
  if (ticks.length === 0) {
    return [];
  }
  let state = initialZoneState(ticks[0].atMs);
  const episodes = [{ zone: state.zone, fromMs: ticks[0].atMs, toMs: ticks[0].atMs }];
  for (const tick of ticks) {
    state = nextZoneState(state, tick, thresholds);
    const last = episodes[episodes.length - 1];
    if (state.zone !== last.zone) {
      last.toMs = tick.atMs;
      episodes.push({ zone: state.zone, fromMs: tick.atMs, toMs: tick.atMs });
    } else {
      last.toMs = tick.atMs;
    }
  }
  return episodes;
}

// Hành động đầu tiên của Degrade then Skip trên chuỗi vùng của zoneThresholds, tính từ lúc Room bắt đầu phát.
function firstDegrade(viewer, zoneThresholds, degradeThresholds) {
  const ticks = viewer.zoneTicks;
  let zoneState = initialZoneState(ticks[0].atMs);
  let state = initialDegradeState(viewer.t0Ms, degradeThresholds);
  for (const tick of ticks) {
    zoneState = nextZoneState(zoneState, tick, zoneThresholds);
    if (tick.atMs < viewer.t0Ms) {
      continue;
    }
    const step = nextDegrade(state, tick.atMs, zoneState.zone, DEGRADE_LEVELS, degradeThresholds);
    state = step.state;
    if (step.action !== "none") {
      return { action: step.action, atS: Math.round((tick.atMs - viewer.t0Ms) / 100) / 10 };
    }
  }
  return null;
}

function stallEpisodes(ticks) {
  const out = [];
  let since = null;
  for (const tick of ticks) {
    if (tick.stalled && since === null) {
      since = tick.atMs;
    } else if (!tick.stalled && since !== null) {
      out.push({ fromMs: since, durationMs: tick.atMs - since });
      since = null;
    }
  }
  if (since !== null) {
    out.push({ fromMs: since, durationMs: ticks[ticks.length - 1].atMs - since });
  }
  return out;
}

// Mỗi đợt Lagging bắt đầu lúc nào; đếm số đợt và tổng thời gian Lagging lớn nhất trong một cửa sổ trượt.
function laggingLoad(episodes, windowMs) {
  const lagging = episodes.filter((e) => e.zone === "lagging");
  let maxEpisodes = 0;
  let maxLaggingMs = 0;
  for (const start of lagging) {
    const end = start.fromMs + windowMs;
    const inside = lagging.filter((e) => e.fromMs >= start.fromMs && e.fromMs < end);
    maxEpisodes = Math.max(maxEpisodes, inside.length);
    const ms = lagging.reduce((sum, e) => sum + Math.max(0, Math.min(e.toMs, end) - Math.max(e.fromMs, start.fromMs)), 0);
    maxLaggingMs = Math.max(maxLaggingMs, ms);
  }
  return { maxEpisodes, maxLaggingMs: Math.round(maxLaggingMs) };
}

function evaluate(thresholds) {
  const perViewer = [];
  for (const run of runs) {
    for (const viewer of run.viewers) {
      if (!viewer.zoneTicks) {
        continue;
      }
      const disturbances = disturbancesOf(viewer);
      const episodes = replay(viewer.zoneTicks, thresholds);
      const t0 = viewer.t0Ms;
      // Đổi vùng lúc ổn định: không có nhiễu nào gây ra, nên là nhấp nháy.
      const steadyChanges = episodes.slice(1).filter((e) => isSteady(e.fromMs, disturbances, viewer)).length;
      const shortEpisodes = episodes.slice(1, -1).filter((e) => e.toMs - e.fromMs < 2_000).length;
      const correcting = [];
      for (let i = 1; i < episodes.length; i++) {
        if (episodes[i].zone !== "inSync" && episodes[i - 1].zone === "inSync") {
          const back = episodes.slice(i).find((e) => e.zone === "inSync");
          correcting.push({ fromS: (episodes[i].fromMs - t0) / 1000, outMs: back ? back.fromMs - episodes[i].fromMs : null });
        }
      }
      perViewer.push({
        file: run.file,
        id: viewer.id,
        steadyChanges,
        shortEpisodes,
        changes: episodes.length - 1,
        episodes: episodes.map((e) => ({ zone: e.zone, fromS: Math.round((e.fromMs - t0) / 100) / 10, ms: Math.round(e.toMs - e.fromMs) })),
        outOfSync: correcting,
        lagging: Object.fromEntries(DEGRADE_WINDOWS_MS.map((w) => [`${w / 1000}s`, laggingLoad(episodes, w)])),
      });
    }
  }
  return perViewer;
}

function measurements() {
  const out = [];
  for (const run of runs) {
    for (const viewer of run.viewers) {
      if (!viewer.zoneTicks) {
        continue;
      }
      const disturbances = disturbancesOf(viewer);
      const steadyErrors = viewer.zoneTicks
        .filter((t) => t.errorMs !== null && isSteady(t.atMs, disturbances, viewer))
        .map((t) => Math.abs(t.errorMs));
      out.push({
        file: run.file,
        id: viewer.id,
        steadyAbsErrorMs: summarize(steadyErrors),
        stalls: stallEpisodes(viewer.zoneTicks).map((s) => ({
          fromS: Math.round((s.fromMs - viewer.t0Ms) / 100) / 10,
          ms: Math.round(s.durationMs),
        })),
      });
    }
  }
  return out;
}

const grid = [];
for (const exit of [20, 30, 45, 60]) {
  for (const band of [0, 15]) {
    for (const dwell of [0, 500]) {
      grid.push({ ...CLIENT_PLAYBACK_ZONES, inSyncExitMs: exit, inSyncEnterMs: exit - band, leaveDwellMs: dwell, settleMs: dwell * 2 });
    }
  }
}

const degradeGrid = [];
for (const windowMs of [10_000, 20_000, 30_000]) {
  for (const laggingEpisodes of [2, 3, 4]) {
    for (const laggingMs of [3_000, 5_000, 8_000]) {
      degradeGrid.push({ ...CLIENT_PLAYBACK_DEGRADE, windowMs, laggingEpisodes, laggingMs });
    }
  }
}
const firstDegrades = (thresholds) =>
  runs.flatMap((run) =>
    run.viewers
      .filter((v) => v.zoneTicks?.length)
      .map((v) => ({ file: run.file, id: v.id, first: firstDegrade(v, CLIENT_PLAYBACK_ZONES, thresholds) })),
  );

console.log(
  JSON.stringify(
    {
      measurements: measurements(),
      degrade: {
        chosen: { thresholds: CLIENT_PLAYBACK_DEGRADE, viewers: firstDegrades(CLIENT_PLAYBACK_DEGRADE) },
        sweep: degradeGrid.map((thresholds) => ({
          thresholds,
          viewers: Object.fromEntries(
            firstDegrades(thresholds).map((v) => [`${v.file.split("/").pop()}:${v.id}`, v.first?.atS ?? null]),
          ),
        })),
      },
      chosen: { thresholds: CLIENT_PLAYBACK_ZONES, viewers: evaluate(CLIENT_PLAYBACK_ZONES) },
      sweep: grid.map((thresholds) => {
        const viewers = evaluate(thresholds);
        return {
          thresholds,
          steadyChanges: viewers.reduce((sum, v) => sum + v.steadyChanges, 0),
          shortEpisodes: viewers.reduce((sum, v) => sum + v.shortEpisodes, 0),
          changes: Object.fromEntries(viewers.map((v) => [`${v.id}`, v.changes])),
        };
      }),
    },
    null,
    2,
  ),
);
