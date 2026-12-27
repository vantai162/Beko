// Gộp kết quả của server-stream-sync-lab.sh thành bảng Markdown cho docs/research/server-stream-sync.md.
// Dùng: node server-stream-sync-report.mjs <outdir>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const groups = new Map();
for (const file of readdirSync(dir).sort()) {
  const m = file.match(/^(?!raw-)(.+)-(\d+)\.json$/);
  if (!m) continue;
  const text = readFileSync(join(dir, file), "utf8");
  if (!text) continue;
  groups.set(m[1], [...(groups.get(m[1]) ?? []), JSON.parse(text)]);
}

const n0 = (v) => (v === null || v === undefined ? "-" : v.toFixed(0));
const n1 = (v) => (v === null || v === undefined ? "-" : v.toFixed(1));
const each = (runs, fn) => runs.map(fn).join(" / ");
const worst = (list) => list.reduce((a, b) => (Math.abs(b ?? 0) > Math.abs(a ?? 0) ? b : a), 0);

console.log(
  "| Lượt đo | Skew hình p50 | Skew hình p99 | Skew tiếng p99 | E2E p50 thấp–cao nhất | Tiếng − hình xấu nhất (p50) | Co giãn tiếng % | Đứng hình (s) | Hội tụ (s) | Frame thiếu |",
);
console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const [name, runs] of groups) {
  const pv = (r) => r.playout.viewers;
  console.log(
    `| \`${name}\` | ${each(runs, (r) => n1(r.skew.worstPairWindow500ms.p50))} | ${each(runs, (r) => n1(r.skew.worstPairWindow500ms.p99))} | ${each(runs, (r) => n0(r.playout.audioWorstPairMs.p99))} | ${each(
      runs,
      (r) => {
        const e = r.viewers.map((v) => v.e2eFromPtsMs.p50);
        return `${n0(Math.min(...e))}–${n0(Math.max(...e))}`;
      },
    )} | ${each(runs, (r) => n0(worst(pv(r).map((v) => v.audioMinusVideoMs.p50))))} | ${each(runs, (r) => n1(worst(pv(r).map((v) => (v.audioDeceleratedPct ?? 0) + (v.audioAcceleratedPct ?? 0)))))} | ${each(runs, (r) => n1(pv(r).reduce((s, v) => s + (v.freezeSeconds ?? 0), 0)))} | ${each(runs, (r) => n1(worst(pv(r).map((v) => v.convergedAfterMs)) / 1000))} | ${each(runs, (r) => Math.max(...r.viewers.map((v) => r.measureS * 30 - v.framesCollected)))} |`,
  );
}

// Với lượt có sự kiện giữa chừng: Skew cao nhất và thời điểm cuối cùng cặp xấu nhất còn vượt ngưỡng (0 là không vượt).
for (const [name, runs] of groups) {
  if (runs[0].events.length === 0) continue;
  console.log(`\n**${name}**\n\n| Sự kiện | Skew cao nhất (ms) | Hết vượt 100 ms sau (s) | Hết vượt 40 ms sau (s) |\n|---|---:|---:|---:|`);
  runs[0].events.forEach((ev, idx) => {
    const until = runs[0].events[idx + 1]?.atS ?? runs[0].measureS;
    const span = (r) => r.playout.windowWorstTimeline.filter(([t]) => t >= ev.atS && t < until);
    const settle = (limit) =>
      each(runs, (r) => {
        const last = span(r).findLast(([, ms]) => ms >= limit);
        return last ? (last[0] + 0.5 - ev.atS).toFixed(1) : "0";
      });
    console.log(`| ${ev.atS} s: \`${ev.path}\` | ${each(runs, (r) => n0(Math.max(...span(r).map(([, ms]) => ms))))} | ${settle(100)} | ${settle(40)} |`);
  });
}
