#!/usr/bin/env bash
# Prototype Synchronized Playout cho Client Playback (docs/research/client-playback-sync.md): tạo bộ video thử
# (Direct Play, Remux, Transcode, một bản lệch timestamp làm đối chứng), bật coordinator nếu chưa chạy, Vite, proxy giả
# lập mạng, rồi chạy thí nghiệm. Kết quả JSON ghi vào <outdir>.
# Cần: ffmpeg (libx264, libvpx-vp9, libopus), Chrome, Node 22+, .NET 10 SDK, `npm ci` trong web/.
# Chế độ có cửa sổ mở tới 5 cửa sổ Chrome nhỏ; đừng che chúng khi đang đo (cửa sổ bị che thì rVFC thưa đi).
# Dùng: docs/research/scripts/playout-lab.sh <outdir> clock|rate|viewers|controls|hub|joining|zones|zones-degraded|all [số-lần=3] [configs]
# hub: lệnh play/pause/seek đi qua coordinator thật (#8, docs/research/client-playback-sync.md mục 5); coordinator phải có
# BEKO_ADMIN_PASSWORD (script tự đặt khi tự bật coordinator).
# joining: như hub, nhưng v3 vào Room lúc 15 s khi Room đang phát, v4 mất kết nối từ 22 s tới 26 s (lỡ lệnh seek 25 s)
# rồi vào lại bằng token (#13).
# zones: như hub, mỗi Viewer một loại nhiễu để đo ba vùng In sync / Correcting / Lagging (#6,
# docs/research/sync-zones.md): v1 đứng hình 3 s, v2 drift 0,2%, v3 đứng hình 600 ms, v4 băng thông 650 kbps (dưới bitrate
# ~900 kbps của bản gốc: lag mãn tính). zones-degraded: như zones nhưng v4 phát bản Transcode ~470 kbps (đã hạ).
# configs: tên cấu hình Drift Correction trong `config_query` bên dưới, cách nhau bằng dấu phẩy.
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "dùng: $0 <outdir> clock|rate|viewers|controls|hub|joining|zones|zones-degraded|all [số-lần=3] [configs]" >&2
  exit 1
fi
outdir=$(mkdir -p "$1" && cd "$1" && pwd)
experiment=$2
repeats=${3:-3}
configs=${4:-off,seek100,rate1000,rate250,rate250-dz8,rate250-preroll}
vite_port=${VITE_PORT:-5199}
coordinator_port=${COORDINATOR_PORT:-5080}
root=$(cd "$(dirname "$0")/../../.." && pwd)
media="$root/web/lab/media/playout"
scripts="$root/docs/research/scripts"
mkdir -p "$media"

# Dải 12 ô ở mép trên mã hoá số thứ tự frame (bit thấp bên trái) để trang lab biết frame nào thật sự đang hiện.
strip="geq=lum='if(lt(Y,H/15),255*mod(floor(N/pow(2,floor(X*12/W))),2),lum(X,Y))':cb='if(lt(Y,H/15),128,cb(X,Y))':cr='if(lt(Y,H/15),128,cr(X,Y))'"
if [[ ! -f $media/original.mp4 ]]; then
  ffmpeg -loglevel error -f lavfi -i "testsrc2=size=640x360:rate=24" -f lavfi -i "sine=frequency=440:sample_rate=48000" \
    -t 90 -vf "$strip" -c:v libx264 -pix_fmt yuv420p -g 24 -c:a aac -b:a 128k "$media/original.mp4"
  ffmpeg -loglevel error -i "$media/original.mp4" -c copy -movflags +frag_keyframe+delay_moov+default_base_moof \
    "$media/remux.mp4"
  # Đối chứng: empty_moov không ghi được edit list, video lệch đúng độ trễ B-frame so với audio và bản gốc.
  ffmpeg -loglevel error -i "$media/original.mp4" -c copy -movflags +frag_keyframe+empty_moov+default_base_moof \
    "$media/remux-emptymoov.mp4"
  ffmpeg -loglevel error -i "$media/original.mp4" -vf scale=320:180 -c:v libvpx-vp9 -deadline realtime -cpu-used 8 \
    -b:v 300k -g 24 -c:a libopus -b:a 96k "$media/transcode.webm"
  ffmpeg -loglevel error -i "$media/original.mp4" -vf scale=480:270 -c:v libx264 -pix_fmt yuv420p -g 96 \
    -c:a aac -b:a 96k "$media/transcode-gop4.mp4"
  # Đối chứng lỗi kiểu Jellyfin: transcode bắt đầu từ 0,5 s nhưng timestamp lại đánh từ 0.
  ffmpeg -loglevel error -ss 0.5 -i "$media/original.mp4" -vf scale=320:180 -c:v libvpx-vp9 -deadline realtime \
    -cpu-used 8 -b:v 300k -g 24 -c:a libopus -b:a 96k "$media/shifted.webm"
fi

pids=()
cleanup() { for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; }
trap cleanup EXIT

export BEKO_ADMIN_PASSWORD=${BEKO_ADMIN_PASSWORD:-playout-lab}
if ! curl -fsS "http://localhost:$coordinator_port/api/health" >/dev/null 2>&1; then
  (cd "$root/server" && exec dotnet run --project Beko.Server --urls "http://127.0.0.1:$coordinator_port") \
    >"$outdir/coordinator.log" 2>&1 &
  pids+=($!)
  for _ in $(seq 1 150); do
    curl -fsS "http://localhost:$coordinator_port/api/health" >/dev/null 2>&1 && break
    sleep 0.4
  done
fi

(cd "$root/web" && exec node node_modules/vite/bin/vite.js --port "$vite_port" --strictPort) >"$outdir/vite.log" 2>&1 &
pids+=($!)
node "$scripts/netem-proxy.mjs" "$coordinator_port" lan:7101 wan:7102 wan-asym:7103 slow4g:7104 \
  2>"$outdir/proxy.log" &
pids+=($!)
for _ in $(seq 1 100); do
  curl -fsS "http://localhost:$vite_port/lab/playout.html" >/dev/null 2>&1 && break
  sleep 0.2
done

base="http://localhost:$vite_port"
export COORDINATOR_PORT=$coordinator_port
run() { node "$scripts/playout-lab.mjs" "$@"; }

if [[ $experiment == clock || $experiment == all ]]; then
  for i in $(seq 1 "$repeats"); do
    HEADLESS=1 run clock "$base" >"$outdir/clock-$i.json"
    echo "clock $i xong" >&2
  done
fi
if [[ $experiment == rate || $experiment == all ]]; then
  run rate "$base" >"$outdir/rate.json"
  echo "rate xong" >&2
fi
config_query() {
  case $1 in
    off) echo "off seekMs=1000" ;;
    seek100) echo "seek seekMs=100" ;;
    seek40) echo "seek seekMs=40" ;;
    rate1000) echo "rate seekMs=1000" ;;
    rate250) echo "rate seekMs=250" ;;
    rate250-dz8) echo "rate seekMs=250&deadZoneMs=8" ;;
    rate250-preroll) echo "rate seekMs=250&preroll=1" ;;
    *) echo "cấu hình lạ: $1" >&2 && exit 1 ;;
  esac
}
if [[ $experiment == viewers || $experiment == all ]]; then
  for i in $(seq 1 "$repeats"); do
    for config in ${configs//,/ }; do
      read -r method extra < <(config_query "$config")
      RAW_OUT="$outdir/raw-$config-$i.json" run viewers "$base" "$method" "$extra" >"$outdir/viewers-$config-$i.json"
      echo "viewers $config $i xong" >&2
    done
  done
fi
# Đối chứng phép đo: hai Variant lệch timestamp; đo theo mediaTime không thấy, đo theo nội dung frame thì thấy.
if [[ $experiment == controls || $experiment == all ]]; then
  VIEWERS='[{"id":"v0","video":"/lab/media/playout/original.mp4","profile":"loopback"},
    {"id":"remux-emptymoov","video":"/lab/media/playout/remux-emptymoov.mp4","profile":"loopback"},
    {"id":"shifted","video":"/lab/media/playout/shifted.webm","profile":"loopback"}]' \
    run viewers "$base" rate "seekMs=250" >"$outdir/controls.json"
  echo "controls xong" >&2
fi
if [[ $experiment == hub || $experiment == all ]]; then
  for i in $(seq 1 "$repeats"); do
    RAW_OUT="$outdir/raw-hub-$i.json" TIMELINE_OUT="$outdir/timeline-hub-$i.ndjson" \
      run hub "$base" rate "seekMs=250&preroll=1" >"$outdir/hub-$i.json"
    # Skew telemetry của app (#20) so với Skew thật đo theo nội dung hình, theo độ dài cửa sổ.
    node --experimental-strip-types --no-warnings "$scripts/telemetry-vs-lab.mjs" "$outdir/raw-hub-$i.json" \
      "$outdir/timeline-hub-$i.ndjson" >"$outdir/telemetry-vs-lab-$i.json"
    echo "hub $i xong" >&2
  done
fi
zones_viewers() {
  cat <<JSON
[{"id":"v0","video":"/lab/media/playout/original.mp4","profile":"loopback"},
 {"id":"v1","video":"/lab/media/playout/remux.mp4","profile":"lan","injectMs":12345.6,"stallMs":3000,"stallAtS":12},
 {"id":"v2","video":"/lab/media/playout/transcode.webm","profile":"wan","injectMs":-52000.3,"rateBias":1.002},
 {"id":"v3","video":"/lab/media/playout/transcode-gop4.mp4","profile":"wan-asym","injectMs":7777.7,"stallMs":600,"stallAtS":17},
 {"id":"v4","video":"/lab/media/playout/$1","profile":"slow4g","injectMs":-1000,"throttleKbps":650}]
JSON
}
for zones_experiment in zones zones-degraded; do
  if [[ $experiment == "$zones_experiment" || $experiment == all ]]; then
    v4_video=original.mp4
    [[ $zones_experiment == zones-degraded ]] && v4_video=transcode.webm
    for i in $(seq 1 "$repeats"); do
      VIEWERS="$(zones_viewers "$v4_video")" RAW_OUT="$outdir/raw-$zones_experiment-$i.json" \
        run hub "$base" rate "seekMs=250&preroll=1" >"$outdir/$zones_experiment-$i.json"
      node --experimental-strip-types --no-warnings "$scripts/zone-replay.mjs" "$outdir/raw-$zones_experiment-$i.json" \
        >"$outdir/zone-replay-$zones_experiment-$i.json"
      echo "$zones_experiment $i xong" >&2
    done
  fi
done
if [[ $experiment == joining || $experiment == all ]]; then
  joining_viewers='[{"id":"v0","video":"/lab/media/playout/original.mp4","profile":"loopback"},
    {"id":"v1","video":"/lab/media/playout/remux.mp4","profile":"lan","injectMs":12345.6},
    {"id":"v2","video":"/lab/media/playout/transcode.webm","profile":"wan","injectMs":-52000.3,"rateBias":1.002},
    {"id":"v3","video":"/lab/media/playout/transcode-gop4.mp4","profile":"wan-asym","injectMs":7777.7,"joinAtS":15},
    {"id":"v4","video":"/lab/media/playout/original.mp4","profile":"slow4g","injectMs":-1000,"reconnectAtS":22,"offlineMs":4000}]'
  for i in $(seq 1 "$repeats"); do
    VIEWERS="$joining_viewers" RAW_OUT="$outdir/raw-joining-$i.json" \
      run hub "$base" rate "seekMs=250&preroll=1" >"$outdir/joining-$i.json"
    echo "joining $i xong" >&2
  done
fi
