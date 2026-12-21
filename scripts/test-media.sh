#!/usr/bin/env bash
# Bộ file test dùng chung (#50): tải một clip nguồn có license mở rồi tạo các biến thể
# cần cho Media Analysis, Variant và test tự động. Đáp án của từng file nằm ở
# testdata/media/manifest.json và được kiểm bằng ffprobe (--verify).
# Dùng: scripts/test-media.sh [--out <dir>] [--source <file>] [--duration <giây>]
#        [--only <id>[,...]] [--font <file>] [--sup <file>] [--large] [--force] [--verify]
set -euo pipefail

root_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
out_dir="$root_dir/testdata/media/out"
manifest="$root_dir/testdata/media/manifest.json"
source_file=""
duration=10
only=""
font_file=""
sup_file=""
make_large=0
force=0
verify_only=0
default_source_url="${BEKO_TESTDATA_SOURCE_URL:-https://download.blender.org/durian/trailer/sintel_trailer-1080p.mp4}"

usage() {
  cat <<'EOF'
dùng: scripts/test-media.sh [tuỳ chọn]

  --out <dir>        thư mục ra (mặc định testdata/media/out)
  --source <file>    clip nguồn, bỏ qua bước tải
  --duration <giây>  độ dài mỗi file (mặc định 10)
  --only <id>[,...]  chỉ làm một số file, id lấy từ manifest
  --font <file>      font đính kèm cho file anime ASS (mặc định tự dò font hệ thống)
  --sup <file>       file PGS (.sup) để thêm track phụ đề bitmap vào file nhiều track
  --large            tạo thêm file > 50 GB (tốn đĩa và thời gian)
  --force            làm lại file đã có
  --verify           chỉ kiểm đáp án của file đã có, không tạo mới
  -h, --help         in hướng dẫn này
EOF
}

die() {
  echo "lỗi: $*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) out_dir="$2"; shift 2 ;;
    --source) source_file="$2"; shift 2 ;;
    --duration) duration="$2"; shift 2 ;;
    --only) only="$2"; shift 2 ;;
    --font) font_file="$2"; shift 2 ;;
    --sup) sup_file="$2"; shift 2 ;;
    --large) make_large=1; shift ;;
    --force) force=1; shift ;;
    --verify) verify_only=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "tham số lạ: $1 (xem --help)" ;;
  esac
done

mkdir -p "$out_dir"

want() {
  [[ -z "$only" ]] && return 0
  [[ ",$only," == *",$1,"* ]]
}

exists_skip() {
  local file="$1"
  [[ -f "$file" && $force -eq 0 ]]
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "thiếu $1 (cài rồi chạy lại)"
}

# --- nguồn ---------------------------------------------------------------

prepare_source() {
  if [[ -n "$source_file" ]]; then
    [[ -f "$source_file" ]] || die "không thấy file nguồn: $source_file"
    src="$source_file"
    return
  fi
  src="$out_dir/source.mp4"
  if [[ -f "$src" ]]; then
    echo "dùng lại nguồn đã tải: $src"
    return
  fi
  need curl
  echo "tải nguồn: $default_source_url"
  curl -fL --retry 3 -o "$src.part" "$default_source_url" ||
    die "tải nguồn thất bại; kiểm URL hoặc dùng --source <file>"
  mv "$src.part" "$src"
  (cd "$out_dir" && sha256sum source.mp4 2>/dev/null || shasum -a 256 source.mp4) >"$out_dir/source.sha256"
}

# --- công cụ phụ ---------------------------------------------------------

font_path() {
  if [[ -n "$font_file" ]]; then
    [[ -f "$font_file" ]] || die "không thấy font: $font_file"
    echo "$font_file"
    return
  fi
  local candidate
  for candidate in \
    /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf \
    /usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf \
    /usr/share/fonts/TTF/DejaVuSans.ttf \
    /System/Library/Fonts/Supplemental/Arial.ttf \
    "C:/Windows/Fonts/arial.ttf" \
    /usr/share/fonts/truetype/noto/NotoSans-Regular.ttf; do
    if [[ -f "$candidate" ]]; then
      echo "$candidate"
      return
    fi
  done
  if command -v fc-match >/dev/null 2>&1; then
    candidate=$(fc-match -f '%{file}' sans 2>/dev/null || true)
    if [[ -n "$candidate" && -f "$candidate" ]]; then
      echo "$candidate"
      return
    fi
  fi
  die "không tìm thấy font để đính kèm; dùng --font <file.ttf>"
}

av1_encoder_args() {
  local encoders
  encoders=$(ffmpeg -hide_banner -encoders 2>/dev/null || true)
  if grep -q ' libsvtav1 ' <<<"$encoders"; then
    echo "-c:v libsvtav1 -crf 40 -preset 8"
  elif grep -q ' libaom-av1 ' <<<"$encoders"; then
    echo "-c:v libaom-av1 -crf 40 -b:v 0 -cpu-used 8"
  else
    die "ffmpeg không có encoder AV1 (libsvtav1 hoặc libaom-av1)"
  fi
}

write_ass() {
  local file="$1" font_name="$2"
  cat >"$file" <<ASS
[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,$font_name,64,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,2,40,40,60,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.50,0:00:04.00,Default,,0,0,0,,{\an8\pos(960,120)\fad(300,300)\blur2}Typesetting {\c&H00FFFF&\k30}ka{\k25}ra{\k20}o{\k}ke
Dialogue: 0,0:00:01.00,0:00:05.00,Default,,0,0,0,,{\an5\move(300,900,1400,300,0,4000)\t(\frz360)\bord4\shad2}di chuyển và xoay
Dialogue: 0,0:00:02.00,0:00:06.00,Default,,0,0,0,,{\an2\pos(960,1020)\fs48\c&HFF00FF&\3c&H000000&\b1}sign: {\i1}nghiêng{\i0} · {\u1}gạch chân{\u0}
ASS
}

write_srt() {
  cat >"$1" <<'SRT'
1
00:00:00,500 --> 00:00:03,000
Phụ đề SRT mẫu

2
00:00:03,500 --> 00:00:06,000
Dòng thứ hai
SRT
}

# --- từng file -----------------------------------------------------------

common_audio_aac="-c:a aac -b:a 160k -ac 2 -ar 48000"

gen_1080p_h264_sdr() {
  local file="$out_dir/1080p-h264-sdr.mp4"
  exists_skip "$file" && return
  ffmpeg -y -hide_banner -loglevel error -i "$src" -t "$duration" \
    -vf "scale=1920:1080:flags=lanczos,fps=24000/1001" \
    -c:v libx264 -preset veryfast -crf 20 -profile:v high -pix_fmt yuv420p \
    $common_audio_aac "$file"
}

gen_2160p_hevc_hdr10() {
  local file="$out_dir/2160p-hevc-hdr10.mkv"
  exists_skip "$file" && return
  # Chuyển không gian màu BT.709 SDR sang BT.2020 PQ (100 nit reference white ánh xạ chuẩn sang SMPTE ST 2084) bằng
  # zscale thay vì gắn nhãn HDR10 giả lên pixel SDR; lưu ý đây vẫn là clip tổng hợp từ nguồn SDR 100 nit, không phải
  # master HDR 1000 nit thật.
  ffmpeg -y -hide_banner -loglevel error -t "$duration" -i "$src" \
    -vf "scale=3840:2160:flags=lanczos,fps=24000/1001,zscale=pin=bt709:min=bt709:tin=bt709:rin=tv:p=bt2020:m=bt2020nc:t=smpte2084:r=tv:npl=100,format=yuv420p10le" \
    -c:v libx265 -preset veryfast -crf 24 \
    -color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc -color_range tv \
    -x265-params "log-level=error:hdr10=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400" \
    $common_audio_aac -t "$duration" "$file"
}

gen_av1_1080p() {
  local file="$out_dir/av1-1080p.mkv"
  exists_skip "$file" && return
  # shellcheck disable=SC2086
  ffmpeg -y -hide_banner -loglevel error -i "$src" -t "$duration" \
    -vf "scale=1920:1080:flags=lanczos,fps=24000/1001" \
    $(av1_encoder_args) -pix_fmt yuv420p \
    $common_audio_aac "$file"
}

gen_anime_ass() {
  local file="$out_dir/anime-23.976-ass.mkv"
  exists_skip "$file" && return
  local font ass_tmp
  font=$(font_path)
  ass_tmp="$out_dir/.anime.ass"
  write_ass "$ass_tmp" "$(basename "${font%.*}")"
  ffmpeg -y -hide_banner -loglevel error -t "$duration" -i "$src" -i "$ass_tmp" \
    -map 0:v:0 -map 0:a:0 -map 1:s:0 \
    -vf "scale=1920:1080:flags=lanczos,fps=24000/1001" \
    -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p \
    $common_audio_aac -c:s ass -metadata:s:s:0 language=jpn \
    -attach "$font" -metadata:s:t:0 mimetype=application/x-truetype-font \
    -t "$duration" "$file"
  rm -f "$ass_tmp"
}

gen_vfr() {
  local file="$out_dir/vfr.mp4"
  exists_skip "$file" && return
  # MKV ghi lại r_frame_rate từ timestamp nên VFR bị "làm phẳng"; MP4 giữ nguyên, avg_frame_rate mới thấp hơn.
  ffmpeg -y -hide_banner -loglevel error -i "$src" -t "$duration" \
    -vf "fps=24000/1001,select='not(eq(mod(n\,5)\,2))'" -fps_mode vfr \
    -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p -an "$file"
}

gen_telecine() {
  local file="$out_dir/telecine-29.97.mkv"
  exists_skip "$file" && return
  # 23.976 progressive → 2:3 pulldown → khai 29.97. Nội dung thật vẫn 23.976 (idet báo TFF, không phải progressive).
  ffmpeg -y -hide_banner -loglevel error -i "$src" -t "$duration" \
    -vf "fps=24000/1001,telecine" -r 30000/1001 \
    -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p \
    -flags +ildct+ilme -x264opts tff=1 \
    $common_audio_aac "$file"
}

gen_audio_variant() {
  local file="$out_dir/$1" encoder="$2" layout="$3"
  shift 3
  exists_skip "$file" && return
  ffmpeg -y -hide_banner -loglevel error -i "$src" -t "$duration" \
    -f lavfi -t "$duration" -i "sine=frequency=440:sample_rate=48000" \
    -map 0:v:0 -map 1:a:0 \
    -vf "scale=1280:720:flags=lanczos,fps=24000/1001" \
    -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p \
    -af "aformat=channel_layouts=$layout" -c:a "$encoder" "$@" -t "$duration" "$file"
}

gen_multi_track() {
  local file="$out_dir/multi-track.mkv"
  exists_skip "$file" && return
  local srt_tmp ass_tmp
  srt_tmp="$out_dir/.multi.srt"
  ass_tmp="$out_dir/.multi.ass"
  write_srt "$srt_tmp"
  write_ass "$ass_tmp" "Test Font"
  local maps=(-map 0:v:0 -map 1:a:0 -map 2:a:0 -map 3:s:0 -map 4:s:0)
  local codec_s2=() sup_in=()
  if [[ -n "$sup_file" ]]; then
    [[ -f "$sup_file" ]] || die "không thấy file PGS: $sup_file"
    maps+=(-map 5:s:0)
    sup_in=(-i "$sup_file")
    codec_s2=(-c:s:2 copy)
  fi
  ffmpeg -y -hide_banner -loglevel error -t "$duration" -i "$src" \
    -f lavfi -t "$duration" -i "sine=frequency=440:sample_rate=48000" \
    -f lavfi -t "$duration" -i "sine=frequency=220:sample_rate=48000" \
    -i "$srt_tmp" -i "$ass_tmp" "${sup_in[@]}" \
    "${maps[@]}" \
    -vf "scale=1280:720:flags=lanczos,fps=24000/1001" \
    -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p \
    -c:a:0 aac -b:a:0 160k -ac:a:0 2 \
    -c:a:1 aac -b:a:1 96k -ac:a:1 2 \
    -c:s:0 srt -c:s:1 ass "${codec_s2[@]}" \
    -metadata:s:a:0 language=eng -metadata:s:a:0 title="Main" \
    -metadata:s:a:1 language=eng -metadata:s:a:1 title="Commentary" \
    -metadata:s:s:0 language=eng \
    -metadata:s:s:1 language=eng -disposition:s:1 forced \
    -t "$duration" "$file"
  rm -f "$srt_tmp" "$ass_tmp"
}

gen_external_subs() {
  local file="$out_dir/external-subs.mp4"
  exists_skip "$file" && return
  ffmpeg -y -hide_banner -loglevel error -i "$src" -t "$duration" \
    -vf "scale=1280:720:flags=lanczos,fps=24000/1001" \
    -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p \
    $common_audio_aac "$file"
  write_srt "$out_dir/external-subs.srt"
  write_ass "$out_dir/external-subs.ass" "Test Font"
}

gen_large() {
  local file="$out_dir/large-50gb.mkv"
  exists_skip "$file" && return
  local base="$out_dir/1080p-h264-sdr.mp4"
  [[ -f "$base" ]] || die "cần $base trước khi tạo file lớn"
  local size loops
  size=$(wc -c <"$base")
  loops=$(( (52 * 1024 * 1024 * 1024) / size + 2 ))
  echo "tạo file > 50 GB bằng cách lặp $loops lần (tốn đĩa)"
  ffmpeg -y -hide_banner -loglevel error -stream_loop "$loops" -i "$base" -c copy "$file"
}

# --- kiểm đáp án ---------------------------------------------------------

verify() {
  need ffprobe
  need ffmpeg
  command -v node >/dev/null 2>&1 || die "cần node để kiểm đáp án"
  node - "$manifest" "$out_dir" <<'JS'
const fs = require("fs");
const { execFileSync, spawnSync } = require("child_process");

const [manifestPath, outDir] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
let checks = 0;
let failures = 0;

function check(id, label, expected, actual) {
  checks++;
  if (String(expected) !== String(actual)) {
    failures++;
    console.log(`SAI  ${id}: ${label} mong ${expected}, thấy ${actual}`);
  }
}

function fps(value) {
  const [n, d] = String(value).split("/").map(Number);
  return d ? n / d : n;
}

for (const entry of manifest.files) {
  const id = entry.id;
  const path = `${outDir}/${entry.file}`;
  if (!fs.existsSync(path)) {
    if (entry.onlyWithLargeFlag) {
      console.log(`bỏ qua ${id}: chỉ tạo khi chạy --large`);
      continue;
    }
    failures++;
    console.log(`THIẾU ${id}: ${entry.file}`);
    continue;
  }
  const probe = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", path], { encoding: "utf8" }),
  );
  const video = probe.streams.find((s) => s.codec_type === "video");
  const audios = probe.streams.filter((s) => s.codec_type === "audio");
  const subs = probe.streams.filter((s) => s.codec_type === "subtitle");
  const attachments = probe.streams.filter((s) => s.codec_type === "attachment");

  check(id, "codec video", entry.video.codec, video.codec_name);
  check(id, "rộng", entry.video.width, video.width);
  check(id, "cao", entry.video.height, video.height);
  check(id, "pix_fmt", entry.video.pixFmt, video.pix_fmt);
  if (entry.video.hdr === "hdr10") {
    check(id, "HDR10 transfer", "smpte2084", video.color_transfer);
    check(id, "HDR10 primaries", "bt2020", video.color_primaries);
  } else if (entry.video.hdr === "sdr") {
    check(id, "SDR không phải PQ", false, video.color_transfer === "smpte2084");
  }
  check(id, "fps danh nghĩa", fps(entry.video.fps).toFixed(3), fps(video.r_frame_rate).toFixed(3));
  if (entry.video.fpsKind === "vfr") {
    const isVfr = fps(video.avg_frame_rate) < fps(video.r_frame_rate) * 0.95;
    check(id, "là VFR", true, isVfr);
  } else {
    check(id, "fps trung bình = danh nghĩa", fps(video.r_frame_rate).toFixed(3), fps(video.avg_frame_rate).toFixed(3));
  }
  if (entry.video.idet) {
    const run = spawnSync("ffmpeg", ["-hide_banner", "-i", path, "-vf", "idet", "-an", "-f", "null", "-"], {
      encoding: "utf8",
    });
    const line = String(run.stderr).split("\n").filter((l) => l.includes("Multi frame detection")).pop() || "";
    const tff = Number((line.match(/TFF:\s*(\d+)/) || [])[1] || 0);
    const progressive = Number((line.match(/Progressive:\s*(\d+)/) || [])[1] || 0);
    check(id, "idet thấy TFF nhiều hơn progressive", true, tff > progressive);
  }

  check(id, "số track âm thanh", entry.audio.length, audios.length);
  entry.audio.forEach((expected, index) => {
    const actual = audios[index] || {};
    check(id, `âm thanh ${index} codec`, expected.codec, actual.codec_name);
    check(id, `âm thanh ${index} kênh`, expected.channels, actual.channels);
    if (expected.title) {
      check(id, `âm thanh ${index} title`, expected.title, (actual.tags || {}).title);
    }
  });

  const requiredSubs = subs.filter((s) => entry.subtitles.includes(s.codec_name));
  check(id, "số track phụ đề bắt buộc", entry.subtitles.length, requiredSubs.length);
  entry.subtitles.forEach((expected, index) => {
    check(id, `phụ đề ${index} codec`, expected, (subs[index] || {}).codec_name);
  });
  const extraSubs = subs.slice(entry.subtitles.length);
  for (const extra of extraSubs) {
    check(id, "phụ đề thêm là PGS", "hdmv_pgs_subtitle", extra.codec_name);
  }
  if (id === "multi-track" && subs[1]) {
    check(id, "phụ đề 1 disposition forced", 1, (subs[1].disposition || {}).forced);
  }

  check(id, "số attachment", entry.attachments || 0, attachments.length);
  for (const external of entry.externalFiles || []) {
    check(id, `file rời ${external}`, true, fs.existsSync(`${outDir}/${external}`));
  }
}
console.log(`\n${checks} lần kiểm, ${failures} sai`);
process.exit(failures ? 1 : 0);
JS
}

# --- main ----------------------------------------------------------------

if [[ $verify_only -eq 0 ]]; then
  need ffmpeg
  need ffprobe
  prepare_source

  want 1080p-h264-sdr && gen_1080p_h264_sdr
  want 2160p-hevc-hdr10 && gen_2160p_hevc_hdr10
  want av1-1080p && gen_av1_1080p
  want anime-23.976-ass && gen_anime_ass
  want vfr && gen_vfr
  want telecine-29.97 && gen_telecine
  want truehd-5.1 && gen_audio_variant truehd-5.1.mkv truehd 5.1 -strict -2
  want flac-7.1 && gen_audio_variant flac-7.1.mkv flac 7.1
  want dts-5.1 && gen_audio_variant dts-5.1.mkv dca 5.1 -strict -2
  want ac3-5.1 && gen_audio_variant ac3-5.1.mkv ac3 5.1 -b:a 640k
  want eac3-5.1 && gen_audio_variant eac3-5.1.mkv eac3 5.1 -b:a 384k
  want aac-stereo && gen_audio_variant aac-stereo.mp4 aac stereo
  want multi-track && gen_multi_track
  want external-subs && gen_external_subs
  if [[ $make_large -eq 1 ]] && want large-50gb; then
    gen_large
  fi
  echo
fi

verify
