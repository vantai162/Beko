#!/usr/bin/env bash
# Kiểm tra container đọc cùng đồng hồ giờ thực (CLOCK_REALTIME) với máy host, cho docs/research/service-boundary.md.
# Mỗi lần: lấy giờ host trước, giờ trong container, giờ host sau (UTC epoch ms). Đồng hồ chung thì giờ container nằm
# trong khoảng [trước, sau]; độ rộng khoảng là thời gian khởi động container, không phải sai số đồng hồ.
# Dùng: docs/research/scripts/container-clock.sh [số-lần] [image-có-node]
set -euo pipefail

runs=${1:-10}
image=${2:-node:22-alpine}

if ! docker image inspect "$image" >/dev/null 2>&1; then
  echo "image $image chưa có trên máy; chạy 'docker pull $image' hoặc truyền image khác có node" >&2
  exit 1
fi

inside=0
printf "%-4s %-15s %-15s %-15s %-8s\n" "lần" "host trước" "container" "host sau" "trong?"
for ((i = 1; i <= runs; i++)); do
  before=$(date +%s%3N)
  container=$(docker run --rm --network none "$image" node -e 'console.log(Date.now())')
  after=$(date +%s%3N)
  ok="không"
  if ((container >= before && container <= after)); then
    ok="có"
    inside=$((inside + 1))
  fi
  printf "%-4s %-15s %-15s %-15s %-8s\n" "$i" "$before" "$container" "$after" "$ok"
done
echo "$inside/$runs lần giờ container nằm trong khoảng giờ host"
