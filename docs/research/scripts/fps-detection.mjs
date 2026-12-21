#!/usr/bin/env node
// Đo các cách dò fps thật trên bộ file test #50 và so với đáp án trong manifest.json (#53).
// Cần: ffmpeg, ffprobe trong PATH; bộ file test đã tạo bằng scripts/test-media.sh.
// Dùng: node docs/research/scripts/fps-detection.mjs [--json] [--repeats N]

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const testdir = join(root, "testdata/media/out");
const manifest = JSON.parse(readFileSync(join(root, "testdata/media/manifest.json"), "utf8"));
const args = process.argv.slice(2);
const json = args.includes("--json");
const repeats = Number(args[args.indexOf("--repeats") + 1]) || 1;

const FFPROBE = process.env.FFPROBE || "ffprobe";
const FFMPEG = process.env.FFMPEG || "ffmpeg";

// Ngưỡng VFR: một khoảng PTS lệch quá 10% so với trung vị mới tính là khác thật. Dưới ngưỡng đó chỉ là
// làm tròn timebase (MKV timebase 1/1000 cho 41/42 ms xen kẽ trên nội dung CFR 23.976).
const VFR_TOLERANCE = 0.1;
// Tỉ lệ frame lệch tối thiểu để coi là VFR; dưới nữa là nhiễu một hai frame.
const VFR_MIN_FRACTION = 0.05;
// idet: nghi telecine hoặc interlaced thật khi tỉ lệ (TFF+BFF) vượt ngưỡng này.
const TELECINE_FIELD_RATIO = 0.5;
// pullup: chỉ xác nhận 2:3 pulldown khi tỉ lệ frame bị bỏ >= 12% (interlaced thật chỉ bỏ ~1–2% ở biên lookahead).
const PULLUP_MIN_REMOVED_RATIO = 0.12;

// ffmpeg ghi log ra stderr, nên phải gộp cả hai luồng; execFileSync chỉ trả stdout.
function run(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

function ratio(text) {
  if (!text || !text.includes("/")) return 0;
  const [n, d] = text.split("/").map(Number);
  return d ? n / d : 0;
}

// --- Cách A: tin metadata của container (ffprobe) -------------------------
function methodMetadata(file) {
  const out = run(FFPROBE, [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=r_frame_rate,avg_frame_rate,field_order",
    "-of", "default=nw=1", file,
  ]);
  const get = (key) => out.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim() ?? "";
  const r = ratio(get("r_frame_rate"));
  const avg = ratio(get("avg_frame_rate"));
  let kind = "cfr";
  // avg < r là dấu hiệu VFR kinh điển (đáp án #50 dùng đúng tiêu chí này)...
  if (avg && r && avg < r * 0.95) kind = "vfr";
  // ...nhưng file telecine cũng khai avg == r, nên cách này KHÔNG thấy telecine:
  return { fps: r, kind, fieldOrder: get("field_order"), note: "tin container khai" };
}

// --- Cách B: khoảng cách PTS của từng gói (packet=pts_time, không giải mã frame bằng CPU) ---
function methodPtsDeltas(file) {
  const out = run(FFPROBE, [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "packet=pts_time", "-of", "csv=p=0", file,
  ]);
  const pts = out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  if (pts.length < 3) return { fps: 0, kind: "unknown", note: "không đọc được PTS" };
  const deltas = [];
  for (let i = 1; i < pts.length; i++) deltas.push(pts[i] - pts[i - 1]);
  const sorted = [...deltas].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const outliers = deltas.filter((d) => Math.abs(d - median) > median * VFR_TOLERANCE).length;
  const vfrRatio = outliers / deltas.length;
  // fps lấy từ TOÀN khoảng PTS, không từ trung vị khoảng cách: timebase MKV là 1/1000 nên khoảng cách bị làm tròn
  // thành 41/42 ms xen kẽ, và 1/0.041 = 24.39 sai hẳn. (n-1)/tổng thời gian cho 23.976 đúng cho cả CFR và VFR.
  const span = pts[pts.length - 1] - pts[0];
  const fps = span > 0 ? (pts.length - 1) / span : 0;
  return {
    fps,
    kind: vfrRatio > VFR_MIN_FRACTION ? "vfr" : "cfr",
    vfrRatio: Number(vfrRatio.toFixed(4)),
    note: `trung vị ${(median * 1000).toFixed(2)} ms, ${outliers}/${deltas.length} frame lệch`,
  };
}

// --- Cách C: idet + pullup (tách 2:3 telecine khỏi interlaced thật) --------
function methodFieldAnalysis(file, maxFrames = 300) {
  const idet = run(FFMPEG, [
    "-hide_banner", "-loglevel", "info", "-i", file,
    "-vf", `trim=end_frame=${maxFrames},idet`, "-an", "-f", "null", "-",
  ]);
  // idet in một dòng mỗi vài chục frame; lấy dòng CUỐI là tổng cộng dồn.
  const multi = idet
    .split(/\r?\n/)
    .filter((l) => l.includes("Multi frame detection"))
    .pop();
  const counts = { tff: 0, bff: 0, progressive: 0, undetermined: 0 };
  if (multi) {
    for (const key of ["TFF", "BFF", "Progressive", "Undetermined"]) {
      const m = multi.match(new RegExp(`${key}:\\s*(\\d+)`));
      if (m) counts[key.toLowerCase()] = Number(m[1]);
    }
  }
  const total = counts.tff + counts.bff + counts.progressive + counts.undetermined;
  const fieldRatio = total ? (counts.tff + counts.bff) / total : 0;
  // pullup (-fps_mode passthrough, cùng giới hạn frame) bỏ ~20% frame ở telecine và ~1–2% ở interlaced thật.
  const pulled = run(FFMPEG, [
    "-hide_banner", "-stats", "-loglevel", "info", "-i", file,
    "-vf", `trim=end_frame=${maxFrames},pullup`, "-fps_mode", "passthrough", "-an", "-f", "null", "-",
  ]);
  const lastFrameCount = (text) => {
    const matches = [...text.matchAll(/frame=\s*(\d+)/g)];
    return matches.length > 0 ? Number(matches[matches.length - 1][1]) : 0;
  };
  const pulledFrames = lastFrameCount(pulled);
  const removed = total > 0 && pulledFrames > 0 ? (total - pulledFrames) / total : 0;
  let kind = "progressive";
  if (fieldRatio > TELECINE_FIELD_RATIO) {
    kind = removed >= PULLUP_MIN_REMOVED_RATIO ? "telecine" : "interlaced";
  }
  return {
    kind,
    fieldRatio: Number(fieldRatio.toFixed(3)),
    removedRatio: Number(removed.toFixed(3)),
    counts,
    note: `TFF ${counts.tff} BFF ${counts.bff} P ${counts.progressive}, pullup bỏ ${(removed * 100).toFixed(1)}%`,
  };
}

// --- chấm điểm ----------------------------------------------------------
// Sai số chấp nhận của fps: PTS trong MKV có timebase 1/1000 nên khoảng cuối bị làm tròn ±1 ms, đủ để lệch
// ~0.002 fps trên nội dung 23.976. 0.01 fps là ngưỡng rộng hơn sai số đó nhưng vẫn phân biệt được 23.976 với 24.
function fpsEqual(a, b, tolerance = 0.01) {
  return Math.abs(a - b) <= tolerance;
}

function truth(entry) {
  const v = entry.video;
  return {
    fps: ratio(v.fps),
    kind: v.idet ? "telecine" : v.fpsKind,
    trueFps: v.trueFps ? ratio(v.trueFps) : ratio(v.fps),
  };
}

const entries = manifest.files.filter((e) => !e.onlyWithLargeFlag && existsSync(join(testdir, e.file)));
if (entries.length === 0) {
  console.error(`không thấy file test trong ${testdir}; chạy scripts/test-media.sh trước`);
  process.exit(1);
}

const rows = [];
for (const entry of entries) {
  const file = join(testdir, entry.file);
  const want = truth(entry);
  const start = performance.now();
  const a = methodMetadata(file);
  const b = methodPtsDeltas(file);
  const c = methodFieldAnalysis(file);
  const ms = performance.now() - start;
  rows.push({
    id: entry.id,
    want,
    a: { ...a, fpsMatch: fpsEqual(a.fps, want.trueFps), kindMatch: a.kind === want.kind },
    b: { ...b, fpsMatch: fpsEqual(b.fps, want.trueFps), kindMatch: b.kind === want.kind },
    c: { ...c, kindMatch: c.kind === want.kind },
    ms: Number(ms.toFixed(0)),
  });
}

const score = (key) => {
  const ok = rows.filter((r) => r[key].kindMatch).length;
  return { correct: ok, total: rows.length, pct: ((ok / rows.length) * 100).toFixed(0) };
};

if (json) {
  console.log(JSON.stringify({ env: run(FFMPEG, ["-hide_banner", "-version"]).split("\n")[0], rows }, null, 2));
  process.exit(0);
}

console.log(`== máy: ${run(FFMPEG, ["-hide_banner", "-version"]).split("\n")[0]}`);
console.log(`== ${rows.length} file, ${repeats} lần lặp mỗi phép (thời gian là một lần)\n`);
console.log("file                     | đáp án (fps, kiểu)    | A metadata       | B pts-delta      | C idet/pullup    | ms");
console.log("-------------------------|----------------------|------------------|------------------|------------------|----");
for (const r of rows) {
  const want = `${r.want.trueFps.toFixed(3)}, ${r.want.kind}`.padEnd(20);
  const cell = (m) => `${m.kindMatch ? "đúng" : "SAI "} ${m.kind}`.padEnd(16);
  const fpsCell = (m) => (m.fps ? m.fps.toFixed(3) : "-").padEnd(8);
  console.log(`${r.id.padEnd(24)} | ${want} | ${cell(r.a)} | ${cell(r.b)} | ${cell(r.c)} | ${r.ms}`);
  console.log(`${"".padEnd(24)} | ${"".padEnd(20)} | fps ${fpsCell(r.a)} | fps ${fpsCell(r.b)} | ${"".padEnd(16)} |`);
}
console.log("");
for (const [key, label] of [["a", "A metadata"], ["b", "B pts-delta"], ["c", "C idet/pullup"]]) {
  const s = score(key);
  console.log(`${label.padEnd(16)} đúng kiểu ${s.correct}/${s.total} (${s.pct}%)`);
}
const fpsOk = rows.filter((r) => r.b.fpsMatch).length;
console.log(`${"B fps chính xác".padEnd(16)} đúng ${fpsOk}/${rows.length} (sai số 0.01 fps)`);
