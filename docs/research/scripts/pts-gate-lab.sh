#!/usr/bin/env bash
# Cổng đo PTS cho Remux và Transcode (docs/research/media-delivery.md mục 9, #47): tạo nguồn thử có số thứ tự frame in
# trong hình và tiếng nhiễu trắng, rồi chạy pts-gate-lab.mjs. Kết quả JSON và bảng Markdown ghi vào <outdir>.
# Cần: ffmpeg (libx264, libx265), Chrome, Node 22+; `proxy` cần thêm .NET 10 SDK; `latency` tạo file thử khoảng 600 MB.
# Dùng: docs/research/scripts/pts-gate-lab.sh <outdir> gate|controls|latency|proxy|all
# Biến môi trường: CHROME, HEADED=1 (mở cửa sổ thật), LAB_FFMPEG (ffmpeg tạo luồng, mặc định `ffmpeg`; nguồn thử luôn
# tạo bằng `ffmpeg` trên máy), SOURCES / COMBOS / POINTS (lọc tổ hợp, cách nhau bằng dấu phẩy), JOBS (số Chrome chạy
# song song, mặc định 4), REPEATS (số lượt mỗi ô).
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "dùng: $0 <outdir> gate|controls|latency|proxy|all" >&2
  exit 1
fi
outdir=$(mkdir -p "$1" && cd "$1" && pwd)
experiment=$2
scripts=$(cd "$(dirname "$0")" && pwd)
media="$outdir/media"
mkdir -p "$media"

ff() { ffmpeg -nostdin -y -loglevel error "$@"; }
# Ghi ra file tạm rồi đổi tên, để lần chạy bị ngắt không để lại nguồn dở.
make_source() {
  local name=$1
  shift
  [[ -f $media/$name ]] && return
  ff "$@" "$media/tmp-$name"
  mv "$media/tmp-$name" "$media/$name"
}

if [[ $experiment == gate || $experiment == controls || $experiment == all ]]; then
  # Dải 12 ô ở mép trên mã hoá số thứ tự frame, giống playout-lab.sh.
  strip="geq=lum='if(lt(Y,H/15),255*mod(floor(N/pow(2,floor(X*12/W))),2),lum(X,Y))':cb='if(lt(Y,H/15),128,cb(X,Y))':cr='if(lt(Y,H/15),128,cr(X,Y))'"
  # Nhiễu trắng: tương quan chéo cho đúng một đỉnh nhọn, nên biết được vị trí tuyệt đối của đoạn tiếng thu được.
  make_source master.mkv -f lavfi -i "testsrc2=size=640x360:rate=24000/1001" \
    -f lavfi -i "anoisesrc=color=white:seed=47:amplitude=0.4:sample_rate=48000,lowpass=f=3000" -t 60 \
    -vf "$strip,format=yuv420p" -c:v libx264 -preset ultrafast -qp 0 -c:a pcm_s16le -ac 2
  master="$media/master.mkv"
  h264=(-c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p -bf 3 -sc_threshold 0)
  # x265 mặc định open GOP: keyframe là CRA có frame đứng trước nó theo thứ tự hiển thị, như phần lớn phim HEVC.
  hevc=(-c:v libx265 -preset veryfast -crf 22 -pix_fmt yuv420p -tag:v hvc1 -x265-params "log-level=error:keyint=48:min-keyint=48:scenecut=0")
  aac=(-c:a aac -b:a 192k)
  for ext in mkv mp4; do
    make_source "h264.$ext" -i "$master" "${h264[@]}" -g 48 "${aac[@]}"
    make_source "hevc.$ext" -i "$master" "${hevc[@]}" "${aac[@]}"
    make_source "gop10.$ext" -i "$master" "${h264[@]}" -g 240 "${aac[@]}"
    make_source "start5.$ext" -i "$media/h264.mkv" -c copy -output_ts_offset 5
  done
  # Ngoài ma trận của mục 9: các trường hợp phim thật hay gặp mà Remux/Transcode tiếng phải chịu được.
  make_source mpegts.ts -i "$media/h264.mp4" -c copy
  make_source lateaudio.mkv -i "$media/h264.mkv" -itsoffset 0.5 -i "$media/h264.mkv" -map 0:v -map 1:a -c copy
  make_source latevideo.mkv -itsoffset 0.5 -i "$media/h264.mkv" -i "$media/h264.mkv" -map 0:v -map 1:a -c copy
  make_source latevideo.mp4 -itsoffset 0.5 -i "$media/h264.mkv" -i "$media/h264.mkv" -map 0:v -map 1:a -c copy
  make_source dts.mkv -i "$media/h264.mkv" -c:v copy -c:a dca -strict -2 -ac 6 -b:a 1509k
  make_source truehd.mkv -i "$media/h264.mkv" -c:v copy -c:a truehd -strict -2 -ac 6
  make_source pcm71.mkv -i "$media/h264.mkv" -c:v copy -c:a pcm_s24le -ac 8
fi
if [[ $experiment == latency || $experiment == all ]]; then
  # 4K HEVC khoảng 80 Mbit/s kèm DTS, GOP 10 s: gần mức nặng nhất của phim Blu-ray UHD.
  if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q hevc_videotoolbox; then
    uhd=(-c:v hevc_videotoolbox -b:v 80M)
  else
    uhd=(-c:v libx265 -preset ultrafast -b:v 80M -x265-params "log-level=error:keyint=240:scenecut=0")
  fi
  make_source uhd80.mkv -f lavfi -i "testsrc2=size=3840x2160:rate=24000/1001" \
    -f lavfi -i "anoisesrc=seed=47:amplitude=0.4:sample_rate=48000" -t 60 -vf "noise=alls=40:allf=t,format=yuv420p" \
    "${uhd[@]}" -g 240 -tag:v hvc1 -c:a dca -strict -2 -ac 6 -b:a 1509k
fi

if [[ $experiment == all ]]; then
  for each in gate controls latency proxy; do node "$scripts/pts-gate-lab.mjs" "$outdir" "$each"; done
else
  node "$scripts/pts-gate-lab.mjs" "$outdir" "$experiment"
fi
