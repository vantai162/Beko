// Phân tích timeline Skew của một Room (#20) từ file NDJSON xuất ở GET /api/rooms/{roomId}/telemetry.
// Dùng lại đúng thuật toán của app (web/src/lib/skew/skew.ts), nên cần Node chạy được TypeScript
// (Node 22.6+ với --experimental-strip-types; scripts/skew-report.sh lo việc này).
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { recoveryAfterCommands } from "../web/src/lib/skew/recovery.ts";
import {
  interpolatedSkewMs,
  summarize,
  windowReference,
} from "../web/src/lib/skew/skew.ts";
import { summarizeVariantImpact } from "../web/src/lib/skew/variantImpact.ts";

// Cùng giá trị với Skew.MinSamplesPerPairWindow của coordinator (server/Beko.Server/Domain/Skew.cs).
const MIN_SAMPLES_PER_PAIR_WINDOW = 3;
const EVENT_KINDS = new Set([
  "command",
  "stateChanged",
  "variantChanged",
  "syncPolicy",
  "wait",
  "viewerJoined",
  "viewerLeft",
]);

export function parseTimeline(text) {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

export function frameSamplesByViewer(rows) {
  const byViewer = new Map();
  for (const row of rows.filter((r) => r.kind === "frameTiming")) {
    const list = byViewer.get(row.viewerId) ?? [];
    for (const [mediaTimeMs, presentedAtMs] of row.payload.samples) {
      list.push({ mediaTimeMs, presentedAtMs });
    }
    byViewer.set(row.viewerId, list);
  }
  return byViewer;
}

// Cùng cách coordinator tính (Skew.Window): cửa sổ canh theo giờ server, mỗi cặp là trung bình Skew của mẫu trong cửa
// sổ, cặp xấu nhất là cặp có |trung bình| lớn nhất.
export function worstPairWindows(byViewer, windowMs) {
  const viewers = [...byViewer.keys()].sort();
  const all = [...byViewer.values()].flat().map((s) => s.presentedAtMs);
  if (all.length === 0) {
    return [];
  }
  const first = Math.floor(Math.min(...all) / windowMs) * windowMs;
  const last = Math.max(...all);
  const windows = [];
  for (let start = first; start <= last; start += windowMs) {
    let worst;
    for (let a = 0; a < viewers.length; a++) {
      for (let b = a + 1; b < viewers.length; b++) {
        const inWindow = byViewer
          .get(viewers[b])
          .filter(
            (s) =>
              s.presentedAtMs >= start && s.presentedAtMs < start + windowMs,
          );
        // Như coordinator: chỉ ghép với mẫu quanh cửa sổ, không với lần chiếu trước của cùng frame (seek lùi).
        const skews = interpolatedSkewMs(
          windowReference(byViewer.get(viewers[a]), start, windowMs),
          inWindow,
        );
        if (skews.length < MIN_SAMPLES_PER_PAIR_WINDOW) {
          continue;
        }
        const meanMs = skews.reduce((sum, v) => sum + v, 0) / skews.length;
        if (!worst || Math.abs(meanMs) > Math.abs(worst.meanMs)) {
          worst = {
            startMs: start,
            pair: `${viewers[a]}-${viewers[b]}`,
            meanMs,
            count: skews.length,
          };
        }
      }
    }
    if (worst) {
      windows.push(worst);
    }
  }
  return windows;
}

export function report(rows, windowLengthsMs) {
  const t0 = rows.length ? rows[0].atServerMs : 0;
  const names = Object.fromEntries(
    rows
      .filter((r) => r.kind === "viewerJoined")
      .map((r) => [r.viewerId, r.payload.displayName]),
  );
  const byViewer = frameSamplesByViewer(rows);
  const serverWindows = rows.filter((r) => r.kind === "skewWindow");
  const windowsByLength = new Map(
    windowLengthsMs.map((windowMs) => [
      windowMs,
      worstPairWindows(byViewer, windowMs),
    ]),
  );
  const primaryWindowMs = windowLengthsMs[0] ?? 500;
  const computedPrimary = windowsByLength.get(primaryWindowMs) ?? [];
  const impactWindows =
    computedPrimary.length > 0
      ? computedPrimary
      : serverWindows.map((r) => ({
          startMs: r.atServerMs,
          meanMs: r.payload.worstPair.meanMs,
        }));
  const impactWindowMs =
    computedPrimary.length > 0
      ? primaryWindowMs
      : (serverWindows[0]?.payload?.windowMs ?? primaryWindowMs);

  return {
    roomId: rows[0]?.roomId ?? null,
    startedAtMs: t0,
    viewers: Object.fromEntries(
      [...byViewer.entries()].map(([id, s]) => [
        id,
        { name: names[id] ?? null, samples: s.length },
      ]),
    ),
    // Coordinator đã tính trong lúc phát (cửa sổ 500 ms); để đối chiếu với tính lại bên dưới.
    server: {
      windows: serverWindows.length,
      worstPairAbsMs: summarize(
        serverWindows.map((r) => Math.abs(r.payload.worstPair.meanMs)),
      ),
    },
    byWindowLength: Object.fromEntries(
      windowLengthsMs.map((windowMs) => [
        windowMs,
        {
          worstPairAbsMs: summarize(
            (windowsByLength.get(windowMs) ?? []).map((w) =>
              Math.abs(w.meanMs),
            ),
          ),
        },
      ]),
    ),
    // Trả lời quality.md mục 32: tổng hợp tác động của việc tạm hạ chất lượng lên Skew và Lagging so với Free.
    variantImpact: summarizeVariantImpact({
      windows: impactWindows,
      windowMs: impactWindowMs,
      variantChanges: rows
        .filter((r) => r.kind === "variantChanged")
        .map((r) => ({
          viewerId: r.viewerId,
          atServerMs: r.atServerMs,
          variantId: r.payload.variantId,
          reason: r.payload.reason,
          degradedFrom: r.payload.degradedFrom ?? null,
          detail: r.payload.detail ?? null,
        })),
      states: rows
        .filter((r) => r.kind === "stateChanged")
        .map((r) => ({
          viewerId: r.viewerId,
          atServerMs: r.atServerMs,
          state: r.payload.state,
        })),
      syncPolicies: rows
        .filter((r) => r.kind === "syncPolicy")
        .map((r) => ({
          atServerMs: r.atServerMs,
          policy: r.payload.policy,
        })),
      timelineEndMs: rows.length > 0 ? rows[rows.length - 1].atServerMs : 0,
    }),
    // Thời gian hồi phục sau mỗi seek (sync-policy.md mục 24), gồm 1 s giữ trước khi báo In sync.
    recovery: recoveryAfterCommands(
      rows
        .filter((r) => r.kind === "command")
        .map((r) => ({
          atServerMs: r.atServerMs,
          leadMs: r.payload.leadMs,
          kind: r.payload.kind,
        })),
      rows
        .filter((r) => r.kind === "stateChanged")
        .map((r) => ({
          viewerId: r.viewerId,
          atServerMs: r.atServerMs,
          state: r.payload.state,
        })),
    ).map((r) => ({
      atS: (r.atServerMs - t0) / 1000,
      viewers: r.viewers,
      recoveredMs: r.recoveredMs,
      slowest: names[r.slowestViewerId] ?? r.slowestViewerId,
    })),
    events: rows
      .filter((r) => EVENT_KINDS.has(r.kind))
      .map((r) => ({
        atS: (r.atServerMs - t0) / 1000,
        viewer: names[r.viewerId] ?? r.viewerId,
        kind: r.kind,
        payload: r.payload,
      })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, lengths = "500", csvOut] = process.argv.slice(2);
  if (!file) {
    console.error(
      "dùng: skew-report.mjs <timeline.ndjson> [cửa-sổ-ms,...=500] [series.csv]",
    );
    process.exit(1);
  }
  const rows = parseTimeline(await readFile(file, "utf8"));
  const windowLengthsMs = lengths.split(",").map(Number);
  console.log(JSON.stringify(report(rows, windowLengthsMs), null, 2));
  if (csvOut) {
    const t0 = rows[0]?.atServerMs ?? 0;
    const series = worstPairWindows(
      frameSamplesByViewer(rows),
      windowLengthsMs[0],
    );
    const lines = ["window_start_s,worst_pair,mean_skew_ms,samples"].concat(
      series.map(
        (w) =>
          `${((w.startMs - t0) / 1000).toFixed(3)},${w.pair},${w.meanMs.toFixed(2)},${w.count}`,
      ),
    );
    await writeFile(csvOut, `${lines.join("\n")}\n`);
  }
}
