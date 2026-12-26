#!/usr/bin/env bash
# Lab tự động nhiều Viewer (#21): N Chrome xem cùng một Room của app thật theo kịch bản, ra p99 Skew cặp xấu nhất và
# thời gian hồi phục cho từng (Delivery Mode, Source, Sync Policy). Xem docs/lab.md.
#
# Mặc định tự dựng coordinator riêng, media server riêng (DB tạm, admin password ngẫu nhiên, cổng trống) và Vite dev, dọn khi xong; không
# đụng beko.db hay service đang chạy. --attach dùng service có sẵn: cần BASE_URL, API_URL, BEKO_ADMIN_PASSWORD,
# LAB_MEDIA_PATH.
# Không phá huỷ: chỉ ghi vào thư mục kết quả mới (mặc định lab-results/<giờ UTC>) và tạo file media test nếu chưa có.
#
# Dùng: scripts/lab.sh run [--attach] [--scenarios steady,seek,...] [--policies waitForAll,degradeThenSkip,free]
#                          [--viewers 5] [--repeat 1] [--parallel 1] [--steady-s 60] [--mode headless|headed] [--out DIR]
#       scripts/lab.sh compare [cũ/summary.json, mặc định baseline] <mới/summary.json> [--max-p99-increase-ms N]
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
node_ts=(node --experimental-strip-types --no-warnings "$root/scripts/lab/lab.mjs")

if [[ ${1:-} != run ]]; then
  exec "${node_ts[@]}" "$@"
fi
shift
attach=false
args=()
for a in "$@"; do
  if [[ $a == --attach ]]; then attach=true; else args+=("$a"); fi
done

if [[ -z ${CHROME:-} ]]; then
  for c in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge; do
    if command -v "$c" >/dev/null; then CHROME=$(command -v "$c"); break; fi
  done
fi
[[ -n ${CHROME:-} ]] || { echo "không tìm thấy Chrome/Edge; đặt CHROME=<đường dẫn>" >&2; exit 1; }
export CHROME

# Media File dùng chung cho mọi Viewer: 90 s, 640x360 24 fps H.264 + AAC, ~900 kbit/s (cùng công thức playout-lab.sh).
media_dir="$root/web/lab/media/multi-viewer"
media_file="$media_dir/source.mp4"
if [[ ! -f $media_file ]]; then
  command -v ffmpeg >/dev/null || { echo "cần ffmpeg để tạo $media_file" >&2; exit 1; }
  mkdir -p "$media_dir"
  ffmpeg -loglevel error -f lavfi -i "testsrc2=size=640x360:rate=24" -f lavfi -i "sine=frequency=440:sample_rate=48000" \
    -t 90 -c:v libx264 -pix_fmt yuv420p -g 24 -c:a aac -b:a 128k "$media_file.tmp.mp4"
  mv "$media_file.tmp.mp4" "$media_file"
fi

if $attach; then
  : "${BASE_URL:?--attach cần BASE_URL (vd http://localhost:5173)}"
  : "${API_URL:?--attach cần API_URL (vd http://127.0.0.1:5080)}"
  : "${BEKO_ADMIN_PASSWORD:?--attach cần BEKO_ADMIN_PASSWORD}"
  : "${LAB_MEDIA_PATH:?--attach cần LAB_MEDIA_PATH: đường dẫn trong thư mục media của instance tới bản sao của $media_file}"
  export LAB_MEDIA_PATH
  exec "${node_ts[@]}" run "${args[@]}"
fi

for tool in ffprobe go; do
  command -v "$tool" >/dev/null || { echo "cần $tool: media server phân tích file trước khi phát" >&2; exit 1; }
done
export LAB_MEDIA_PATH="source.mp4"

free_port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
work=$(mktemp -d "${TMPDIR:-/tmp}/beko-lab.XXXXXX")
pids=()
cleanup() {
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

api_port=$(free_port)
web_port=$(free_port)
media_port=$(free_port)
export API_URL="http://127.0.0.1:$api_port"
export BASE_URL="http://127.0.0.1:$web_port"
BEKO_ADMIN_PASSWORD=$(node -e 'console.log(require("crypto").randomBytes(18).toString("base64url"))')
export BEKO_ADMIN_PASSWORD

(cd "$root/media" && go build -o "$work/media-server.exe" .)
# Không dùng dotnet run: nó chạy coordinator ở tiến trình con, kill không tới trên Windows.
dotnet build "$root/server/Beko.Server" -c Release -v q --nologo >"$work/build.log" || { cat "$work/build.log" >&2; exit 1; }

echo "dựng coordinator ở $API_URL và Vite ở $BASE_URL (log: $work)" >&2
(
  BEKO_MEDIA_ADDR="127.0.0.1:$media_port" exec "$work/media-server.exe"
) >"$work/media.log" 2>&1 &
pids+=($!)
(
  cd "$root/server"
  # Trần số Room nâng lên vì mỗi lượt một Room.
  ASPNETCORE_URLS="$API_URL" ASPNETCORE_ENVIRONMENT=Production BEKO_DB_PATH="$work/beko.db" BEKO_MAX_ROOMS=1000 \
    BEKO_MEDIA_URL="http://127.0.0.1:$media_port" BEKO_MEDIA_ROOT="$media_dir" \
    exec dotnet Beko.Server/bin/Release/net10.0/Beko.Server.dll
) >"$work/coordinator.log" 2>&1 &
pids+=($!)
(
  cd "$root/web"
  BEKO_SERVER_URL="$API_URL" exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$web_port" --strictPort
) >"$work/vite.log" 2>&1 &
pids+=($!)

for _ in $(seq 1 300); do
  if curl -fsS "$API_URL/api/health" >/dev/null 2>&1 && curl -fsS "$BASE_URL/" >/dev/null 2>&1; then
    break
  fi
  for p in "${pids[@]}"; do
    kill -0 "$p" 2>/dev/null || { echo "service dừng sớm:" >&2; tail -n 30 "$work"/*.log >&2; exit 1; }
  done
  sleep 1
done
curl -fsS "$API_URL/api/health" >/dev/null || { echo "coordinator chưa lên sau 300 s" >&2; tail -n 30 "$work/coordinator.log" >&2; exit 1; }

"${node_ts[@]}" run "${args[@]}"
