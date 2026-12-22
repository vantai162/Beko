#!/usr/bin/env bash
# Lab tái hiện số đo cho #70 (docs/research/pion-fanout-skew.md):
# Dựng và chạy prototype Go + Pion (media/cmd/pion-fanout) fan-out 1 luồng H.264 + Opus tới 5 cửa sổ Chrome thật,
# đo p50/p99/max Skew không điều khiển theo phương pháp #19 trên LAN và mạng có throttling/mất gói, đồng thời kiểm
# chứng RTCP Sender Report (mặc định Pion so với PTS), abs-capture-time, NACK và keyframe burst (#28).
#
# Cần: Go 1.27, ffmpeg (libx264, libopus), Chrome, Node 22+.
# Khi chạy chế độ có cửa sổ (mặc định), không che 5 cửa sổ Chrome ở mép trên màn hình để rVFC không bị giảm tần suất.
#
# Dùng:
#   docs/research/scripts/pion-fanout-lab.sh <outdir> [scenarios=all] [repeats=3] [measureS=20]
#   scenarios: lan | het | throttled | loss | sr-compare | burst | all (hoặc danh sách cách nhau dấu phẩy)
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <outdir> [scenarios=all] [repeats=3] [measureS=20]" >&2
  exit 1
fi

outdir=$(mkdir -p "$1" && cd "$1" && pwd)
scenarios=${2:-all}
repeats=${3:-3}
measure_s=${4:-20}
warmup_s=${WARMUP_S:-4}
port=${PION_PORT:-8095}
root=$(cd "$(dirname "$0")/../../.." && pwd)
scripts="$root/docs/research/scripts"
bin="$outdir/pion-fanout-bin"
media_dir="$outdir/media"

echo "Build prototype media/cmd/pion-fanout..." >&2
(cd "$root/media" && GOTOOLCHAIN=auto go build -o "$bin" ./cmd/pion-fanout)

server_pid=""
stop_server() {
  if [[ -n $server_pid ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
    server_pid=""
  fi
}
trap stop_server EXIT

start_server() {
  local sr_mode=$1
  local bitrate_kbps=$2
  local log_file=$3
  local encode_jitter=${4:-0}
  stop_server
  "$bin" \
    -addr "127.0.0.1:$port" \
    -media-dir "$media_dir" \
    -fps 30 \
    -duration 40 \
    -bitrate-kbps "$bitrate_kbps" \
    -sr "$sr_mode" \
    -encode-jitter-ms "$encode_jitter" \
    -abs-capture-time=true \
    -flexfec=false \
    >"$log_file" 2>&1 &
  server_pid=$!
  for _ in $(seq 1 150); do
    if curl -fsS "http://127.0.0.1:$port/status" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.2
  done
  echo "server pion-fanout không khởi động được; xem $log_file" >&2
  cat "$log_file" >&2
  exit 1
}

run_scenario() {
  local name=$1
  local profiles=$2
  local sr_mode=$3
  local bitrate_kbps=$4
  local reps=$5
  local extra=${6:-}
  local encode_jitter=${7:-0}

  start_server "$sr_mode" "$bitrate_kbps" "$outdir/server-$name.log" "$encode_jitter"
  for i in $(seq 1 "$reps"); do
    echo ">>> Chạy kịch bản $name (lượt $i/$reps, profiles=$profiles, sr=$sr_mode, bitrate=${bitrate_kbps}k)..." >&2
    EXTRA_QUERY="$extra" RAW_OUT="$outdir/raw-$name-$i.json" \
      node "$scripts/pion-fanout-lab.mjs" "http://127.0.0.1:$port" "$profiles" "$measure_s" "$warmup_s" \
      >"$outdir/$name-$i.json"
    node -e '
      const fs = require("fs");
      const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const w = d.skew.worstPairWindow500ms;
      const m = d.skew.allPairsMatchedFrameAbsMs;
      const sp = d.serverFanoutSpreadMs;
      console.error(
        `    [${process.argv[2]}] 500ms-window worst-pair: p50=${w.p50} ms, p99=${w.p99} ms, max=${w.maxAbs} ms | ` +
        `matched-frame p99=${m.p99} ms | fanout-spread p99=${sp.p99} ms`
      );
    ' "$outdir/$name-$i.json" "$name-$i"
  done
  stop_server
}

should_run() {
  local target=$1
  [[ $scenarios == "all" ]] && return 0
  [[ ",$scenarios," == *",$target,"* ]] && return 0
  return 1
}

if should_run lan; then
  run_scenario lan "lan,lan,lan,lan,lan" pts 1500 "$repeats"
fi

if should_run het; then
  run_scenario het "lan,lan,wan,wan-asym,slow4g" pts 1500 "$repeats"
fi

if should_run throttled; then
  run_scenario throttled "lan,wan,loss2,throttled,throttled-tight" pts 1500 "$repeats"
fi

if should_run loss; then
  run_scenario loss "lan,loss1,loss2,loss5,wan" pts 1500 "$repeats"
fi

if should_run sr-compare; then
  run_scenario sr-default-0ms "lan,wan,slow4g,lan,wan" default 1500 1 "" 0
  run_scenario sr-pts-0ms "lan,wan,slow4g,lan,wan" pts 1500 1 "" 0
  run_scenario sr-default-25ms "lan,wan,slow4g,lan,wan" default 1500 1 "" 25
  run_scenario sr-pts-25ms "lan,wan,slow4g,lan,wan" pts 1500 1 "" 25
fi

if should_run burst; then
  run_scenario burst-8m "lan,lan,wan,wan,slow4g" pts 8000 1
fi

if should_run flexfec; then
  run_scenario flexfec-check "lan,loss2" pts 1500 1 "flexfec=1"
fi

echo "Hoàn tất. Kết quả nằm tại $outdir" >&2
