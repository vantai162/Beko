#!/usr/bin/env bash
# Tái hiện ma trận codec của docs/research/playback-method.md (#51): chạy web/lab/codec.html trong Chrome và Edge qua
# DevTools Protocol, lưu JSON thô từng trình duyệt, rồi in bảng so sánh ba API dò khả năng phát.
# Cần: Node 22+, `npm ci` trong web/. Trên Windows đặt BEKO_CHROME / BEKO_EDGE (hoặc để trống cho chrome/msedge trong PATH).
# Headless là đủ: decodingInfo trả lời theo khả năng giải mã của máy, không cần cửa sổ hiện.
# Dùng: docs/research/scripts/codec-matrix.sh <outdir> [port=5199]
set -euo pipefail

outdir=${1:?dùng: $0 <outdir> [port=5199]}
port=${2:-5199}
root=$(cd "$(dirname "$0")/../../.." && pwd)
mkdir -p "$outdir"

chrome=${BEKO_CHROME:-chrome}
edge=${BEKO_EDGE:-msedge}

(cd "$root/web" && exec node node_modules/vite/bin/vite.js --port "$port" --strictPort) >"$outdir/vite.log" 2>&1 &
vite_pid=$!
trap 'kill $vite_pid 2>/dev/null || true' EXIT
for _ in $(seq 1 100); do
  curl -fsS "http://localhost:$port/lab/codec.html" >/dev/null 2>&1 && break
  sleep 0.2
done
url="http://localhost:$port/lab/codec.html"

node "$root/docs/research/scripts/codec-matrix.mjs" "$url" "$chrome" >"$outdir/codec-chrome.json"
node "$root/docs/research/scripts/codec-matrix.mjs" "$url" "$edge" >"$outdir/codec-edge.json"

node - "$outdir" <<'JS'
const fs = require("fs");
const [outdir] = process.argv.slice(2);
const browsers = ["chrome", "edge"].map((name) => ({
  name,
  ...JSON.parse(fs.readFileSync(`${outdir}/codec-${name}.json`, "utf8")),
}));
const show = (v) => (v === null ? "-" : typeof v === "boolean" ? (v ? "yes" : "no") : v || "''");
const info = (d) => (d === null ? "-" : d.supported ? (d.smooth ? "supported+smooth" : "supported") : "no");
const ids = browsers[0].probes.map((p) => p.id);
console.log(`# ${browsers.map((b) => `${b.name}: ${b.brands} · ${b.platform}`).join("\n# ")}\n`);
console.log("| probe | contentType | " + browsers.map((b) => `${b.name} canPlayType | mse | decodingInfo`).join(" | ") + " |");
console.log("| --- | --- |" + browsers.map(() => " --- | --- | --- ").join("|") + "|");
for (const id of ids) {
  const rows = browsers.map((b) => b.probes.find((p) => p.id === id));
  console.log(
    `| ${id} | \`${rows[0].contentType}\` | ` +
      rows.map((r) => `${show(r.verdict.canPlayType)} | ${show(r.verdict.mse)} | ${info(r.verdict.decodingInfo)}`).join(" | ") +
      " |",
  );
}
JS
