#!/usr/bin/env bash
# Tái hiện các con số trong docs/research/sfu-anatomy.md: lấy mã nguồn đúng commit đã đọc, in số dòng và các hằng số
# được trích, rồi tính cửa sổ NACK suy ra từ cỡ buffer.
# Dùng: docs/research/scripts/sfu-anatomy.sh <thư-mục-làm-việc> [bitrate-Mbit/s ...]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: $0 <workdir> [bitrate-mbps ...]" >&2
  exit 1
fi

workdir=$1
shift
bitrates=("$@")
if [[ ${#bitrates[@]} -eq 0 ]]; then
  bitrates=(5 10 20 40)
fi

repos=(
  "livekit https://github.com/livekit/livekit.git a8a97d4b0fa313c167163d8b036e019c3aeda76f"
  "neko https://github.com/m1k1o/neko.git a6788900099ace2695fdf8371198ee2b590f29b1"
  "webrtc https://github.com/pion/webrtc.git 3ac6c796a462100baacbfe84aa09379b2d2bd0a3"
  "interceptor https://github.com/pion/interceptor.git 82fda559e19336350074dc4dc37077415d7347e3"
  "rtp https://github.com/pion/rtp.git b1c5abc1bf4fefea362a9b8f6802bb78dd17aa31"
)

mkdir -p "$workdir"
for entry in "${repos[@]}"; do
  read -r name url sha <<<"$entry"
  dir="$workdir/$name"
  if [[ ! -d "$dir/.git" ]]; then
    git init -q "$dir"
    git -C "$dir" remote add origin "$url"
  fi
  if [[ "$(git -C "$dir" rev-parse -q --verify HEAD 2>/dev/null || true)" != "$sha" ]]; then
    git -C "$dir" fetch -q --depth 1 origin "$sha"
    git -C "$dir" checkout -q --detach FETCH_HEAD
  fi
  echo "$name $(git -C "$dir" rev-parse HEAD)"
done

echo
echo "== Số dòng (wc -l)"
(
  cd "$workdir/livekit"
  wc -l pkg/sfu/forwarder.go pkg/sfu/downtrack.go pkg/sfu/streamallocator/streamallocator.go \
    pkg/sfu/videolayerselector/simulcast.go pkg/sfu/sequencer.go
)
(
  cd "$workdir/neko/server/internal"
  wc -l webrtc/track.go webrtc/peer.go capture/streamsink.go capture/streamselector.go
)

echo
echo "== Hằng số được trích"
grep -n "pliThrottle:" "$workdir/livekit/pkg/sfu/buffer/buffer_base.go"
grep -n "time.Sleep(3 \* time.Second)" "$workdir/livekit/pkg/rtc/participant.go"
grep -n "jitterMultiToDelay\|maxDelayChangePerSec =" "$workdir/livekit/pkg/sfu/playoutdelay.go"
grep -n "ignoreRetransmission =" "$workdir/livekit/pkg/sfu/sequencer.go"
grep -n "rtcpPLIInterval =" "$workdir/neko/server/internal/webrtc/manager.go"
grep -n "jitterBufferTarget = 0" "$workdir/neko/client/core/src/transport/webrtc.ts"
grep -n "webrtc.estimator\.[a-z_]*\", [0-9]" "$workdir/neko/server/internal/config/webrtc.go"
grep -n "outboundMTU = " "$workdir/webrtc/constants.go"
grep -n "interval: 1 \* time.Second" "$workdir/interceptor/pkg/report/sender_interceptor.go"
grep -n "size:          1024" "$workdir/interceptor/pkg/nack/responder_interceptor.go"
grep -n "IsPowerOfTwo" "$workdir/interceptor/internal/rtpbuffer/rtpbuffer.go"
grep -n "interval:           3 \* time.Second" "$workdir/interceptor/pkg/intervalpli/generator_interceptor.go"
grep -n "minStartCount: 50" "$workdir/interceptor/pkg/jitterbuffer/jitter_buffer.go"

echo
echo "== Cận trên cửa sổ NACK (giây): số gói buffer x 1200 B x 8 / bitrate; gói thật nhỏ hơn 1200 B nên cửa sổ thật ngắn hơn"
printf "%-12s %-10s %-10s\n" "Mbit/s" "1024 gói" "4096 gói"
for mbps in "${bitrates[@]}"; do
  awk -v r="$mbps" 'BEGIN { printf "%-12s %-10.2f %-10.2f\n", r, 1024*1200*8/(r*1e6), 4096*1200*8/(r*1e6) }'
done
