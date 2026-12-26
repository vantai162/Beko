#!/usr/bin/env bash
# Thử Remux, Transcode tiếng và Transcode hình trên app thật với Chrome thật (#47, docs/research/media-delivery.md mục 9): MKV + DTS, seek
# trong file > 50 GB, kill -9 media server, hết Encode Slot, hết upload, Chỉ âm thanh, trình duyệt không giải mã được. Hình có số thứ tự frame in sẵn để biết hình đang hiện có đúng vị trí không.
# Tự dựng coordinator, media server và Vite ở cổng trống, dọn khi xong; nguồn thử ghi vào <outdir>/media (khoảng 1 GB thật).
# Cần: ffmpeg có libx264, Chrome, Node 22+, .NET 10 SDK, python3, và Go 1.27 hoặc MEDIA_BIN=<media server đã build>.
# Dùng: docs/research/scripts/segment-playback-lab.sh <outdir> [formats|transcode|reconnect|kill|all]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <outdir> [formats|transcode|reconnect|kill|all]" >&2
  exit 1
fi
outdir=$(mkdir -p "$1/media" && cd "$1" && pwd)
scripts=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$scripts/../../.." && pwd)
media="$outdir/media"

if [[ -z ${CHROME:-} ]]; then
  for c in google-chrome google-chrome-stable chromium "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; do
    if command -v "$c" >/dev/null; then CHROME=$(command -v "$c"); break; fi
  done
fi
[[ -n ${CHROME:-} ]] || { echo "không tìm thấy Chrome; đặt CHROME=<đường dẫn>" >&2; exit 1; }
export CHROME

# Ghi ra file tạm rồi đổi tên, để lần chạy bị ngắt không để lại nguồn dở.
make_source() {
  local name=$1
  shift
  [[ -f $media/$name ]] && return
  "$@" "$media/tmp-$name"
  mv "$media/tmp-$name" "$media/$name"
}
ff() { ffmpeg -nostdin -y -loglevel error "$@"; }

# Bit thứ i của số frame là ô 40 px thứ i ở mép trên.
strip=""
for i in $(seq 0 14); do
  box="drawbox=x=$((40 * i)):y=0:w=40:h=40:t=fill"
  strip+="$box:color=black,$box:color=white:enable='mod(floor(n/$((1 << i))),2)',"
done
make_source dts.mkv ff -f lavfi -i "testsrc2=s=1280x720:r=24:d=600" -f lavfi -i "sine=f=440:r=48000:d=600" \
  -vf "${strip%,}" -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 48 -b:v 1500k \
  -af "pan=5.1|FL=c0|FR=c0|FC=c0|LFE=c0|BL=c0|BR=c0" -c:a dca -strict -2 -b:a 1509k
make_source truehd.mkv ff -t 120 -i "$media/dts.mkv" -c:v copy -c:a truehd -strict -2
make_source ac3.mkv ff -t 120 -i "$media/dts.mkv" -c:v copy -c:a ac3 -b:a 448k
make_source aac.mkv ff -t 120 -i "$media/dts.mkv" -c:v copy -c:a aac -ac 2
make_source start5.mkv ff -t 120 -i "$media/dts.mkv" -c copy -output_ts_offset 5
for late in audio video; do
  delayed=(-i "$media/aac.mkv" -itsoffset 2 -i "$media/aac.mkv")
  if [[ $late == audio ]]; then maps=(-map 0:v -map 1:a); else maps=(-map 1:v -map 0:a); fi
  make_source "late$late.mkv" ff "${delayed[@]}" "${maps[@]}" -c copy -t 60
done
make_source direct.mp4 ff -t 120 -i "$media/dts.mkv" -c:v copy -c:a aac -ac 2 -movflags +faststart
make_source hevc4k.mkv ff -t 120 -i "$media/dts.mkv" -vf scale=3840:2160:flags=neighbor -c:v libx265 -preset ultrafast \
  -x265-params "log-level=error:keyint=240:min-keyint=240:scenecut=0" -b:v 20M -tag:v hvc1 -c:a copy
make_source fps60.mkv ff -f lavfi -i "testsrc2=s=1280x720:r=60:d=120" -f lavfi -i "sine=f=440:r=48000:d=120" \
  -vf "${strip%,}" -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 120 -b:v 3M -c:a aac -ac 2
# Chỉ gắn nhãn HDR: cần cho luật "HDR không Transcode hình được", không cần màu HDR thật.
make_source hdr.mkv ff -t 60 -i "$media/hevc4k.mkv" -c copy -bsf:v hevc_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9
# Phần đầu lành, từ giữa trở đi dữ liệu hình bị ghi đè: MP4 vẫn mở được, tới đó trình duyệt mới không giải mã nổi.
corrupt() {
  cp "$media/direct.mp4" "$1"
  python3 -c 'import os,sys
f=open(sys.argv[1],"r+b"); size=os.path.getsize(sys.argv[1]); f.seek(size//6); f.write(os.urandom(size//3))' "$1"
}
make_source corrupt.mp4 corrupt
make_source large.mkv python3 "$scripts/sparse-mkv.py" "$media/dts.mkv"

work=$(mktemp -d "${TMPDIR:-/tmp}/beko-segment-lab.XXXXXX")
pids=()
cleanup() {
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
free_port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
api_port=$(free_port)
web_port=$(free_port)
MEDIA_ADDR="127.0.0.1:$(free_port)"
export SHOTS="$outdir/shots" MEDIA_ADDR API_URL="http://127.0.0.1:$api_port" BASE_URL="http://127.0.0.1:$web_port" WORK="$work"
BEKO_ADMIN_PASSWORD=$(node -e 'console.log(require("crypto").randomBytes(18).toString("base64url"))')
export BEKO_ADMIN_PASSWORD

if [[ -z ${MEDIA_BIN:-} ]]; then
  MEDIA_BIN="$work/media-server"
  (cd "$root/media" && go build -o "$MEDIA_BIN" .)
fi
export MEDIA_BIN
dotnet build "$root/server/Beko.Server" -c Release -v q --nologo >"$work/build.log" || { cat "$work/build.log" >&2; exit 1; }
(
  cd "$root/server"
  ASPNETCORE_URLS="$API_URL" ASPNETCORE_ENVIRONMENT=Production BEKO_DB_PATH="$work/beko.db" BEKO_MAX_ROOMS=1000 \
    BEKO_MAX_HEIGHT=2160 BEKO_MAX_ENCODE_SLOTS=2 BEKO_SERVER_UPLOAD_MBPS=10000 \
    BEKO_MEDIA_URL="http://$MEDIA_ADDR" BEKO_MEDIA_ROOT="$media" \
    exec dotnet Beko.Server/bin/Release/net10.0/Beko.Server.dll
) >"$work/coordinator.log" 2>&1 &
pids+=($!)
(
  cd "$root/web"
  BEKO_SERVER_URL="$API_URL" exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$web_port" --strictPort
) >"$work/vite.log" 2>&1 &
pids+=($!)
for _ in $(seq 1 60); do
  if curl -fsS "$API_URL/api/health" >/dev/null 2>&1 && curl -fsS "$BASE_URL/" >/dev/null 2>&1; then break; fi
  sleep 1
done

node "$scripts/segment-playback-lab.mjs" "${2:-all}"
