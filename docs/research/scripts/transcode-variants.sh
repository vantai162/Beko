#!/usr/bin/env bash
# Tái hiện các con số trong docs/research/transcode-variants.md (#52): đo thời gian/dung lượng khi tạo trước Variant, độ
# trễ khởi động encoder khi tạo khi cần, số luồng mã hoá song song trên CPU và GPU, và chi phí tone-map HDR.
# Dùng bộ file test dùng chung (#50): chạy scripts/test-media.sh trước để có testdata/media/out.
# Cần: ffmpeg, ffprobe. GPU modes chỉ chạy khi encoder có mặt (h264_nvenc, hevc_nvenc, h264_qsv...).
# Dùng: docs/research/scripts/transcode-variants.sh <mode> [outdir=...] [testdir=...]
#   mode: encode | latency | concurrency | tonemap | all
set -euo pipefail

mode=${1:?dùng: $0 <encode|latency|concurrency|tonemap|all> [outdir] [testdir]}
root=$(cd "$(dirname "$0")/../../.." && pwd)
outdir=${2:-$root/docs/research/scripts/out-transcode}
testdir=${3:-$root/testdata/media/out}
ffmpeg=${FFMPEG:-ffmpeg}
ffprobe=${FFPROBE:-ffprobe}
mkdir -p "$outdir"

# EPOCHREALTIME là builtin của bash 5, không cần `date` (một số môi trường Windows thiếu coreutils trong PATH).
now_us() {
  local t=${EPOCHREALTIME//[.,]/}
  echo "$t"
}
elapsed_ms() {
  echo $(((($2 - $1)) / 1000))
}

has_encoder() {
  local list
  list=$("$ffmpeg" -hide_banner -encoders 2>/dev/null || true)
  grep -Fq " $1 " <<<"$list"
}

has_filter() {
  local list
  list=$("$ffmpeg" -hide_banner -filters 2>/dev/null || true)
  grep -Fq " $1 " <<<"$list"
}

encoder_works() {
  local encoder=$1
  has_encoder "$encoder" || return 1
  "$ffmpeg" -hide_banner -loglevel error -f lavfi -i "color=c=black:s=256x256:d=0.2" \
    -vf "format=yuv420p" -c:v "$encoder" -frames:v 2 -f null - >/dev/null 2>&1
}

# OpenCL trên Windows cần khai báo thiết bị; trả về khác 0 khi không mở được.
opencl_device() {
  local init=()
  if [[ ${OS:-} == Windows_NT ]]; then
    init=(-init_hw_device "opencl=ocl:0.0")
  fi
  "$ffmpeg" -hide_banner -loglevel error "${init[@]+"${init[@]}"}" \
    -f lavfi -i "color=c=black:s=64x64:d=1" -vf "format=yuv420p,hwupload,tonemap_opencl=tonemap=hable:format=nv12,hwdownload,format=nv12" \
    -frames:v 1 -f null - >/dev/null 2>&1
}

files=()
shopt -s nullglob
for f in "$testdir"/*.mp4 "$testdir"/*.mkv; do
  # Bỏ phụ đề rời và file không có hình.
  if "$ffprobe" -v error -select_streams v:0 -show_entries stream=codec_type -of csv=p=0 "$f" 2>/dev/null | grep -q video; then
    files+=("$f")
  fi
done
shopt -u nullglob
[[ ${#files[@]} -gt 0 ]] || {
  echo "không thấy file test trong $testdir; chạy scripts/test-media.sh trước" >&2
  exit 1
}

echo "== máy"
echo "ffmpeg $("$ffmpeg" -hide_banner -version | head -1)"
if command -v nvidia-smi >/dev/null 2>&1; then
  nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader | sed 's/^/gpu: /'
fi
echo "số nhân logic: $(nproc 2>/dev/null || echo "${NUMBER_OF_PROCESSORS:-?}")"

# --- encode: tạo trước Variant, đo thời gian và dung lượng -----------------

encode_one() {
  local src=$1 encoder=$2 label=$3 extra=$4 out
  out="$outdir/$(basename "${src%.*}")-$label.mp4"
  local start end ms size
  start=$(now_us)
  # format=yuv420p: nguồn HDR 10-bit phải xuống 8-bit, h264_nvenc trên GPU consumer không nhận p010.
  # shellcheck disable=SC2086
  if ! "$ffmpeg" -y -hide_banner -loglevel error -i "$src" \
    -vf "scale=-2:720:flags=lanczos,format=yuv420p" -c:v "$encoder" $extra -an -movflags +faststart "$out"; then
    printf '%-28s %-18s %10s %11s %s\n' "$(basename "$src")" "$label" "LỖI" "-" "-"
    return
  fi
  end=$(now_us)
  ms=$(elapsed_ms "$start" "$end")
  size=$(wc -c <"$out")
  printf '%-28s %-18s %8d ms %10d B %6.1f x realtime\n' \
    "$(basename "$src")" "$label" "$ms" "$size" \
    "$("$ffprobe" -v error -show_entries format=duration -of csv=p=0 "$src" | tr -d '\r' | awk -v ms="$ms" '{d=$1*1000; if (ms>0) printf "%.1f", d/ms; else print "-"}')"
}

mode_encode() {
  echo
  echo "== encode 720p, mỗi file một lần (thời gian tường, dung lượng, tốc độ so với realtime)"
  echo "   đồng nhất tiêu chí chất lượng không đổi: libx264 -crf 23 vs h264_nvenc -rc vbr -cq 23 -b:v 0 (kèm bản đối chứng -b:v 4M)"
  printf '%-28s %-18s %10s %11s %s\n' "file" "encoder" "thời gian" "dung lượng" "tốc độ"
  local encoders=(libx264)
  encoder_works h264_nvenc && encoders+=(h264_nvenc_cq h264_nvenc_4m)
  encoder_works h264_qsv && encoders+=(h264_qsv)
  for f in "${files[@]}"; do
    for enc in "${encoders[@]}"; do
      case $enc in
        libx264) encode_one "$f" "libx264" "libx264-crf23" "-preset veryfast -crf 23" ;;
        h264_nvenc_cq) encode_one "$f" "h264_nvenc" "nvenc-cq23" "-preset p5 -rc vbr -cq 23 -b:v 0" ;;
        h264_nvenc_4m) encode_one "$f" "h264_nvenc" "nvenc-4M" "-preset p5 -b:v 4M" ;;
        h264_qsv) encode_one "$f" "h264_qsv" "qsv-cq23" "-preset veryfast -global_quality 23" ;;
      esac
    done
  done
}

# --- latency: độ trễ tới byte đầu tiên khi tạo khi cần --------------------

latency_one() {
  local src=$1 encoder=$2 label=$3 extra=$4
  local start end ms errlog
  errlog="$outdir/.latency-err.log"
  start=$(now_us)
  # format=yuv420p: bắt buộc cho nguồn HDR 10-bit với h264_nvenc; KHÔNG nuốt lỗi bằng || true.
  # shellcheck disable=SC2086
  if IFS= read -r -n 1 -d '' _ < <("$ffmpeg" -hide_banner -loglevel error -i "$src" -t 3 \
    -vf "scale=-2:720:flags=lanczos,format=yuv420p" -c:v "$encoder" $extra -an -f mpegts pipe:1 2>"$errlog"); then
    end=$(now_us)
    ms=$(elapsed_ms "$start" "$end")
    printf '%-28s %-18s %8d ms\n' "$(basename "$src")" "$label" "$ms"
  else
    printf '%-28s %-18s %10s (%s)\n' "$(basename "$src")" "$label" "LỖI" "$(head -1 "$errlog" | tr -d '\r')"
  fi
  rm -f "$errlog"
}

mode_latency() {
  echo
  echo "== độ trễ tới byte đầu tiên (tạo khi cần, 720p)"
  printf '%-28s %-18s %10s\n' "file" "encoder" "độ trễ"
  local encoders=(libx264)
  encoder_works h264_nvenc && encoders+=(h264_nvenc)
  encoder_works h264_qsv && encoders+=(h264_qsv)
  local f
  # Một file đại diện đủ nặng cho việc khởi động encoder.
  for f in "${files[@]}"; do
    [[ $(basename "$f") == 2160p-hevc-hdr10.mkv || $(basename "$f") == 1080p-h264-sdr.mp4 ]] || continue
    for enc in "${encoders[@]}"; do
      case $enc in
        libx264) latency_one "$f" "libx264" "libx264-crf23" "-preset veryfast -crf 23" ;;
        h264_nvenc) latency_one "$f" "h264_nvenc" "nvenc-cq23" "-preset p5 -rc vbr -cq 23 -b:v 0" ;;
        h264_qsv) latency_one "$f" "h264_qsv" "qsv-cq23" "-preset veryfast -global_quality 23" ;;
      esac
    done
  done
}

# --- concurrency: số luồng mã hoá cùng lúc --------------------------------

concurrency_for() {
  local encoder=$1 label=$2 extra=$3 src=$4 clip_s=$5 n=$6
  local start end ms pids=()
  start=$(now_us)
  for ((i = 0; i < n; i++)); do
    # shellcheck disable=SC2086
    "$ffmpeg" -y -hide_banner -loglevel error -i "$src" -t 10 \
      -vf "scale=-2:720:flags=lanczos,format=yuv420p" -c:v "$encoder" $extra -an -f null - &
    pids+=($!)
  done
  local failed=0
  for p in "${pids[@]}"; do
    wait "$p" || failed=$((failed + 1))
  done
  end=$(now_us)
  ms=$(elapsed_ms "$start" "$end")
  printf '%-18s %2d luồng %8d ms (%4.1f s/luồng, %5.1fx realtime tổng)%s\n' \
    "$label" "$n" "$ms" "$clip_s" \
    "$(awk -v n="$n" -v d="$clip_s" -v ms="$ms" 'BEGIN { if (ms > 0) printf "%.1f", (n * d * 1000) / ms; else print "0" }')" \
    "$([[ $failed -gt 0 ]] && echo " ($failed luồng lỗi)")"
}

mode_concurrency() {
  local src="$testdir/1080p-h264-sdr.mp4"
  [[ -f $src ]] || src=${files[0]}
  local actual_dur clip_s
  actual_dur=$("$ffprobe" -v error -show_entries format=duration -of csv=p=0 "$src" | tr -d '\r')
  clip_s=$(awk -v d="${actual_dur:-0}" 'BEGIN { if (d > 10) d = 10; printf "%.2f", d }')
  echo
  echo "== số luồng mã hoá cùng lúc (nguồn $(basename "$src"), thực tế ${clip_s} s/luồng, ra 720p null)"
  if awk -v d="${actual_dur:-0}" 'BEGIN { exit !(d < 9.5) }'; then
    echo "   CẢNH BÁO: clip nguồn chỉ dài ${actual_dur} s (< 10 s); chạy scripts/test-media.sh --duration 10 để khớp chuẩn M4."
  fi
  for n in 1 2 4; do
    concurrency_for libx264 "libx264-crf23" "-preset veryfast -crf 23" "$src" "$clip_s" "$n"
  done
  if encoder_works h264_nvenc; then
    for n in 1 2 4; do
      concurrency_for h264_nvenc "nvenc-cq23" "-preset p5 -rc vbr -cq 23 -b:v 0" "$src" "$clip_s" "$n"
    done
  fi
  if encoder_works h264_qsv; then
    for n in 1 2 4; do
      concurrency_for h264_qsv "qsv-cq23" "-preset veryfast -global_quality 23" "$src" "$clip_s" "$n"
    done
  fi
}

# --- tonemap: HDR10 -> SDR, so chi phí và chất lượng ----------------------

# Đầu file test là khung đen (fade-in), lấy đoạn giữa để so sánh có ý nghĩa. File ngắn thì lấy 40% độ dài.
tonemap_seek() {
  if [[ -n ${TONEMAP_SEEK:-} ]]; then
    echo "$TONEMAP_SEEK"
    return
  fi
  local duration
  duration=$("$ffprobe" -v error -show_entries format=duration -of csv=p=0 "$1" | tr -d '\r')
  awk -v d="${duration:-0}" 'BEGIN { s = d * 0.4; if (s > 20) s = 20; if (s < 0) s = 0; printf "%.2f", s }'
}

tonemap_one() {
  local src=$1 label=$2 filter=$3 start end ms seek
  seek=$(tonemap_seek "$src")
  start=$(now_us)
  # shellcheck disable=SC2086
  "$ffmpeg" -y -hide_banner -loglevel error -ss "$seek" -i "$src" -t 2 -vf "$filter" -an -f null - 2>/dev/null || {
    printf '%-26s LỖI\n' "$label"
    return
  }
  end=$(now_us)
  ms=$(elapsed_ms "$start" "$end")
  frame_png "$src" "$filter" "$outdir/tonemap-$label.png" 2>/dev/null || true
  printf '%-26s %8d ms cho 2 s\n' "$label" "$ms"
}

frame_png() {
  local src=$1 filter=$2 out=$3 seek
  seek=$(tonemap_seek "$src")
  # shellcheck disable=SC2086
  "$ffmpeg" -y -hide_banner -loglevel error -ss "$seek" -i "$src" -frames:v 1 -vf "$filter" "$out"
}

luma_avg() {
  local src=$1 filter=$2 label=$3 seek out value
  seek=$(tonemap_seek "$src")
  # shellcheck disable=SC2086
  out=$("$ffmpeg" -hide_banner -loglevel info -ss "$seek" -i "$src" -t 1 -vf "$filter,signalstats,metadata=print:key=lavfi.signalstats.YAVG" \
    -an -f null - 2>&1 || true)
  value=$(grep -o 'YAVG=[0-9.]*' <<<"$out" | head -1 || true)
  printf '%-26s %s\n' "$label" "${value:-?}"
}

ssim_between() {
  local a=$1 b=$2 label=$3 out result
  out=$("$ffmpeg" -hide_banner -i "$a" -i "$b" -lavfi ssim -f null - 2>&1 || true)
  result=$(grep -o 'All:[0-9.]*' <<<"$out" | head -1 || true)
  printf '%-26s SSIM %s\n' "$label" "${result:-?}"
}

mode_tonemap() {
  echo
  echo "== tone-map HDR10 -> SDR (file 2160p-hevc-hdr10.mkv)"
  local src="$testdir/2160p-hevc-hdr10.mkv"
  [[ -f $src ]] || {
    echo "không thấy $src" >&2
    return
  }
  local cpu="zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
  echo "-- độ sáng trung bình (YAVG) của nguồn và từng cách:"
  luma_avg "$src" "format=yuv420p" "nguồn (không tone-map)"
  tonemap_one "$src" "cpu-zscale-hable" "$cpu"
  if has_filter tonemap_opencl; then
    # tonemap_opencl cần thiết bị OpenCL thật: thêm -init_hw_device opencl (xem opencl_device dưới).
    if opencl_device; then
      tonemap_one "$src" "opencl-hable" "hwupload,tonemap_opencl=tonemap=hable:format=nv12,hwdownload,format=nv12"
    else
      echo "-- opencl-hable: không mở được thiết bị OpenCL, bỏ qua"
    fi
  fi
  if has_filter libplacebo; then
    tonemap_one "$src" "libplacebo-bt2446a" "libplacebo=tonemapping=bt.2446a:colorspace=bt709:color_primaries=bt709:color_trc=bt709:format=yuv420p"
  fi
  if [[ -f "$outdir/tonemap-cpu-zscale-hable.png" ]]; then
    for ref in libplacebo-bt2446a opencl-hable; do
      if [[ -f "$outdir/tonemap-$ref.png" ]]; then
        ssim_between "$outdir/tonemap-cpu-zscale-hable.png" "$outdir/tonemap-$ref.png" "cpu vs $ref"
      fi
    done
  fi
}

case $mode in
  encode) mode_encode ;;
  latency) mode_latency ;;
  concurrency) mode_concurrency ;;
  tonemap) mode_tonemap ;;
  all)
    mode_encode
    mode_latency
    mode_concurrency
    mode_tonemap
    ;;
  *)
    echo "mode lạ: $mode" >&2
    exit 1
    ;;
esac
