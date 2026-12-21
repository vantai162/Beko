#!/usr/bin/env bash
# Đo đổi Variant giữa chừng cho Client Playback (docs/research/variant-switching.md, #54): dựng hai bản media giống hệt
# nội dung nhưng khác độ phân giải/bitrate, bật Vite, rồi chạy lab headless cho từng cách chuyển.
# Cần: ffmpeg, Chrome, Node 22+, `npm ci` trong web/.
# Dùng: docs/research/scripts/variant-switch-lab.sh <outdir> [repeats=3] [methods=single-buffer,dual-element,dual-buffer]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <outdir> [repeats] [methods]" >&2
  exit 1
fi
outdir=$(mkdir -p "$1" && cd "$1" && pwd)
repeats=${2:-3}
methods=${3:-single-buffer,dual-element,in-place-swap,simulcast-layer,renegotiation}
vite_port=${VITE_PORT:-5198}
root=$(cd "$(dirname "$0")/../../.." && pwd)
media="$root/web/lab/media/variant"
scripts="$root/docs/research/scripts"
mkdir -p "$media"

# Hai bản cùng nội dung, cùng độ dài, khác độ phân giải và bitrate: giống đổi 1080p -> 480p.
# fMP4 (frag_keyframe + empty_moov) vì MSE không append được MP4 thường.
if [[ ! -f $media/original.mp4 || ! -f $media/low.mp4 ]]; then
  ffmpeg -loglevel error -f lavfi -i "testsrc2=size=1280x720:rate=24" -f lavfi -i "sine=frequency=440:sample_rate=48000" \
    -t 30 -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p -g 24 -c:a aac -b:a 128k \
    -movflags +frag_keyframe+empty_moov+default_base_moof "$media/original.mp4"
  ffmpeg -loglevel error -i "$media/original.mp4" -vf scale=640:360 -c:v libx264 -preset veryfast -crf 28 \
    -pix_fmt yuv420p -g 24 -c:a aac -b:a 64k -movflags +frag_keyframe+empty_moov+default_base_moof "$media/low.mp4"
fi

pids=()
cleanup() { for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; }
trap cleanup EXIT

(cd "$root/web" && exec node node_modules/vite/bin/vite.js --port "$vite_port" --strictPort) >"$outdir/vite.log" 2>&1 &
pids+=($!)
for _ in $(seq 1 100); do
  curl -fsS "http://localhost:$vite_port/lab/variantSwitch.html" >/dev/null 2>&1 && break
  sleep 0.2
done
# Lần đầu Vite tối ưu dependency rồi tự tải lại trang; nạp sẵn cả module lab để Chrome không mở đúng lúc trang reload.
curl -fsS "http://localhost:$vite_port/lab/variantSwitchLab.ts" >/dev/null 2>&1 || true
sleep 2

base="http://localhost:$vite_port"
for i in $(seq 1 "$repeats"); do
  VARIANT_QUERY="switchAtS=4&repeats=1&methods=$methods" \
    node "$scripts/variant-switch-lab.mjs" "$base" >"$outdir/switch-$i.json"
  echo "switch $i xong" >&2
done
