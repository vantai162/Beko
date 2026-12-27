#!/usr/bin/env bash
# Lab tái hiện số đo cho #5 (docs/research/server-stream-sync.md): so cơ chế Synchronized Playout của Server Stream
# (none | common | jbt | pd) trên prototype media/cmd/pion-fanout với 5 tab Chrome.
#
# Cần: Go 1.27, ffmpeg (libx264, libopus), Chrome, Node 22+. Mặc định headless; HEADLESS=0 để mở cửa sổ thật
# (khi đó đặt JOBS=1 để các cửa sổ không che nhau). JOBS: số lượt chạy song song, mặc định 2; tăng thêm
# chỉ khi cột "Frame thiếu" vẫn gần 0 (4 lượt trên máy 12 luồng làm mất nửa số frame, số đo Skew vô nghĩa).
#
# Dùng: docs/research/scripts/server-stream-sync-lab.sh <outdir> [phần=all] [repeats=3] [measureS=20]
#   phần: main | sweep | step | layer | throttled | all (hoặc danh sách cách nhau dấu phẩy)
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <outdir> [phần=all] [repeats=3] [measureS=20]" >&2
  exit 1
fi

outdir=$(mkdir -p "$1" && cd "$1" && pwd)
parts=${2:-all}
repeats=${3:-3}
measure_s=${4:-20}
warmup_s=${WARMUP_S:-10}
jobs_max=${JOBS:-2}
port=${PION_PORT:-8095}
root=$(cd "$(dirname "$0")/../../.." && pwd)
bin="$outdir/pion-fanout-bin"
export HEADLESS=${HEADLESS:-1}

(cd "$root/media" && GOTOOLCHAIN=auto go build -o "$bin" ./cmd/pion-fanout)

# start_server <port> <log> <tham số...>: chạy nền trong shell hiện tại, đặt server_pid.
start_server() {
  local p=$1 log=$2
  shift 2
  "$bin" -addr "127.0.0.1:$p" -media-dir "$outdir/media" "$@" >"$log" 2>&1 &
  server_pid=$!
  trap 'kill "$server_pid" 2>/dev/null || true' EXIT
  for _ in $(seq 1 150); do
    curl -fsS "http://127.0.0.1:$p/status" >/dev/null 2>&1 && return 0
    sleep 0.2
  done
  echo "server không khởi động được; xem $log" >&2
  return 1
}

one_run() {
  local id=$1 p=$2 profiles=$3 seconds=$4 events=$5
  shift 5
  start_server "$p" "$outdir/server-$id.log" "$@"
  EVENTS="$events" RAW_OUT="$outdir/raw-$id.json" \
    node "$root/docs/research/scripts/pion-fanout-lab.mjs" "http://127.0.0.1:$p" "$profiles" "$seconds" "$warmup_s" \
    >"$outdir/$id.json"
  echo "xong $id" >&2
}

# run <tên> <profiles> <số lượt> <giây đo> <EVENTS json> <tham số server...>
# Mỗi lượt có server và cổng riêng: mục tiêu của Room bắt đầu lại từ đầu, và các lượt chạy song song không đụng nhau.
run() {
  local name=$1 reps=$3 i
  for i in $(seq 1 "$reps"); do
    while (($(jobs -rp | wc -l) >= jobs_max)); do wait -n || failed=1; done
    next_port=$((next_port + 1))
    (one_run "$name-$i" "$next_port" "$2" "$4" "$5" "${@:6}") &
    # Lệch nhịp khởi động Chrome giữa các lượt.
    sleep 2
  done
}

failed=0
next_port=$port
# Tạo media một lần trước để các lượt song song không cùng ghi một file.
(start_server "$port" "$outdir/server-prepare.log" -low-kbps 400)

want() {
  [[ $parts == all || ",$parts," == *",$1,"* ]]
}

declare -A nets=(
  [lan]="lan,lan,lan,lan,lan"
  [het]="lan,lan,wan,wan-asym,slow4g"
  [loss]="lan,loss1,loss2,loss5,wan"
)

if want main; then
  for net in lan het loss; do
    for mode in none common jbt pd; do
      run "$net-$mode" "${nets[$net]}" "$repeats" "$measure_s" "[]" -control "$mode"
    done
  done
fi

if want sweep; then
  for margin in 0 20 80 160; do
    run "het-jbt-margin$margin" "${nets[het]}" "$repeats" "$measure_s" "[]" -control jbt -margin-ms "$margin"
  done
fi

if want step; then
  step='[{"atS":10,"path":"/profile?viewer=v0&profile=slow4g"},{"atS":35,"path":"/profile?viewer=v0&profile=lan"}]'
  for mode in jbt pd; do
    run "step-$mode" "lan,lan,wan,wan,wan-asym" "$repeats" 60 "$step" -control "$mode"
  done
fi

if want layer; then
  layer='[{"atS":10,"path":"/layer?viewer=v4&layer=low"},{"atS":25,"path":"/layer?viewer=v4&layer=high"}]'
  for mode in jbt pd; do
    run "layer-$mode" "${nets[het]}" "$repeats" 40 "$layer" -control "$mode" -low-kbps 400
  done
fi

if want throttled; then
  run "throttled-jbt" "lan,wan,loss2,lan,throttled-tight" "$repeats" "$measure_s" "[]" -control jbt
fi

while (($(jobs -rp | wc -l) > 0)); do wait -n || failed=1; done
node "$root/docs/research/scripts/server-stream-sync-report.mjs" "$outdir"
((failed == 0)) || { echo "có lượt lỗi, xem log trong $outdir" >&2; exit 1; }
echo "Hoàn tất. Kết quả nằm tại $outdir" >&2
