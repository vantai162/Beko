#!/usr/bin/env bash
# Thí nghiệm đo sai số của phép đo Skew (docs/research/skew-measurement.md): tạo video thử bằng ffmpeg (một lần), chạy
# Vite dev, mở web/lab/skew.html trong Chrome cho từng fps và từng chế độ, ghi JSON vào <outdir>, in bảng tóm tắt.
# Cần: ffmpeg (libx264), google-chrome, Node 22+, `npm ci` trong web/. Chế độ headed mở cửa sổ Chrome thật trên màn
# hình; đừng che cửa sổ đó khi đang đo (bị che thì Chrome ngừng báo frame, xem tài liệu). Headless không đại diện.
# Dùng: docs/research/scripts/skew-lab.sh <outdir> [headless|headed|both=both] [số-giây-đo=20] [fps=24,30,60] [port=5199]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <outdir> [headless|headed|both] [số-giây-đo=20] [fps=24,30,60] [port=5199]" >&2
  exit 1
fi
outdir=$1
modes=${2:-both}
duration=${3:-20}
fps_list=${4:-24,30,60}
port=${5:-5199}
root=$(cd "$(dirname "$0")/../../.." && pwd)
media="$root/web/lab/media"
mkdir -p "$outdir" "$media"

# Mỗi lượt seek về 2 s rồi phát warmup 2 s + số giây đo; video thử dài 60 s.
if ((duration > 50)); then
  echo "số giây đo tối đa 50 (video thử dài 60 s)" >&2
  exit 1
fi
[[ $modes == both ]] && modes="headless headed"

for fps in ${fps_list//,/ }; do
  video="$media/testsrc-${fps}fps.mp4"
  if [[ ! -f $video ]]; then
    ffmpeg -loglevel error -f lavfi -i "testsrc2=size=320x180:rate=$fps" -t 60 -c:v libx264 -pix_fmt yuv420p -g "$fps" "$video"
  fi
done

(cd "$root/web" && exec node node_modules/vite/bin/vite.js --port "$port" --strictPort) >"$outdir/vite.log" 2>&1 &
vite_pid=$!
trap 'kill $vite_pid 2>/dev/null || true' EXIT
for _ in $(seq 1 100); do
  curl -fsS "http://localhost:$port/lab/skew.html" >/dev/null 2>&1 && break
  sleep 0.2
done

for mode in $modes; do
  for fps in ${fps_list//,/ }; do
    url="http://localhost:$port/lab/skew.html?video=/lab/media/testsrc-${fps}fps.mp4&fps=$fps&durationS=$duration"
    node "$root/docs/research/scripts/skew-lab.mjs" "$url" "$mode" >"$outdir/skew-lab-${mode}-${fps}fps.json"
    echo >&2
  done
done
