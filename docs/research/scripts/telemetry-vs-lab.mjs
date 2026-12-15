// So Skew mà telemetry của app đo (#20: mẫu 10 Hz, giờ server đã sync, nội suy theo mediaTime) với Skew thật của lab
// (mọi frame, giờ thật, nhận diện frame bằng số thứ tự in trong hình; docs/research/client-playback-sync.md mục 3).
// Theo từng độ dài cửa sổ: phân bố |trung bình cửa sổ| của cặp xấu nhất ở hai bên và sai lệch giữa chúng trên cùng cửa
// sổ. Trả lời câu hỏi mở 1 của docs/research/skew-measurement.md.
// Dùng: node --experimental-strip-types telemetry-vs-lab.mjs <raw-hub.json> <timeline.ndjson> [cửa-sổ-ms,...]
import { readFile } from "node:fs/promises";

import { frameSamplesByViewer, parseTimeline, worstPairWindows } from "../../../scripts/skew-report.mjs";
import { summarize } from "../../../web/src/lib/skew/skew.ts";

const [rawFile, timelineFile, lengths = "500,1000,2000,5000,10000"] = process.argv.slice(2);
if (!rawFile || !timelineFile) {
  console.error("dùng: telemetry-vs-lab.mjs <raw-hub.json> <timeline.ndjson> [cửa-sổ-ms,...]");
  process.exit(1);
}

const viewers = JSON.parse(await readFile(rawFile, "utf8"));
const rows = parseTimeline(await readFile(timelineFile, "utf8"));

// Skew thật theo cặp: B hiện frame (theo hình) lúc nào so với A hiện chính frame đó, giờ thật đã hiệu chỉnh.
function truthPairSkews(a, b) {
  const shownAt = new Map();
  for (const f of a.frames) {
    const key = Math.round(f.pictureMs);
    shownAt.set(key, [...(shownAt.get(key) ?? []), f.shownAtMs]);
  }
  const out = [];
  for (const f of b.frames) {
    const candidates = shownAt.get(Math.round(f.pictureMs));
    if (!candidates) {
      continue;
    }
    const nearest = candidates.reduce((best, t) => (Math.abs(t - f.shownAtMs) < Math.abs(best - f.shownAtMs) ? t : best));
    if (Math.abs(f.shownAtMs - nearest) < 10_000) {
      out.push({ atMs: f.shownAtMs, skewMs: f.shownAtMs - nearest });
    }
  }
  return out;
}

const truthPairs = [];
for (let i = 0; i < viewers.length; i++) {
  for (let j = i + 1; j < viewers.length; j++) {
    truthPairs.push(truthPairSkews(viewers[i], viewers[j]));
  }
}

function truthWorstByWindow(windowMs) {
  const worst = new Map();
  for (const skews of truthPairs) {
    const sums = new Map();
    for (const s of skews) {
      const start = Math.floor(s.atMs / windowMs) * windowMs;
      sums.set(start, [...(sums.get(start) ?? []), s.skewMs]);
    }
    for (const [start, list] of sums) {
      const mean = Math.abs(list.reduce((sum, v) => sum + v, 0) / list.length);
      worst.set(start, Math.max(worst.get(start) ?? 0, mean));
    }
  }
  return worst;
}

// "Ổn định" như mục 3 của client-playback-sync.md: cửa sổ nằm trọn sau lệnh hoặc stall gần nhất ≥ 5 s, trước sự kiện
// kế tiếp, và không trong lúc pause.
const SETTLE_MS = 5_000;
const commands = rows.filter((r) => r.kind === "command").map((r) => r.payload);
const disturbances = [
  ...commands.map((c) => c.anchor.atServerMs),
  ...viewers.flatMap((v) => v.events.filter((e) => e.kind === "stall").map((e) => e.atMs)),
].sort((a, b) => a - b);
function isSteady(startMs, windowMs) {
  const last = disturbances.filter((d) => d <= startMs).pop();
  const next = disturbances.find((d) => d > startMs) ?? Infinity;
  const anchor = commands.filter((c) => c.anchor.atServerMs <= startMs).pop()?.anchor;
  return last !== undefined && startMs - last >= SETTLE_MS && startMs + windowMs <= next && anchor?.playing === true;
}

const byViewer = frameSamplesByViewer(rows);
const result = {
  viewers: byViewer.size,
  samplesPerViewer: Object.fromEntries([...byViewer].map(([id, s]) => [id, s.length])),
  byWindowLength: {},
};
for (const windowMs of lengths.split(",").map(Number)) {
  const truth = truthWorstByWindow(windowMs);
  const measured = new Map(worstPairWindows(byViewer, windowMs).map((w) => [w.startMs, Math.abs(w.meanMs)]));
  const compare = (starts) => {
    const diffs = starts.map((start) => measured.get(start) - truth.get(start));
    return {
      windows: starts.length,
      truthWorstPairAbsMs: summarize(starts.map((start) => truth.get(start))),
      telemetryWorstPairAbsMs: summarize(starts.map((start) => measured.get(start))),
      telemetryMinusTruthMs: summarize(diffs),
      absDiffMs: summarize(diffs.map(Math.abs)),
    };
  };
  const shared = [...measured.keys()].filter((start) => truth.has(start));
  result.byWindowLength[windowMs] = {
    all: compare(shared),
    steady: compare(shared.filter((start) => isSteady(start, windowMs))),
  };
}
console.log(JSON.stringify(result, null, 2));
