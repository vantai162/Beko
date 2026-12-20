#!/usr/bin/env bash
# Phân tích timeline Skew của một Room (#20): Skew cặp Viewer xấu nhất, thời gian hồi phục sau mỗi seek (#15), sự kiện. Không phá huỷ: chỉ đọc file timeline và ghi file CSV nếu được chỉ định.
# Timeline lấy từ nút "Tải timeline" ở trang chủ (admin), hoặc:
#   curl -H "X-Beko-Admin-Token: $TOKEN" http://localhost:5080/api/rooms/<roomId>/telemetry > timeline.ndjson
# Dùng: scripts/skew-report.sh <timeline.ndjson> [cửa-sổ-ms,...=500] [series.csv]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <timeline.ndjson> [cửa-sổ-ms,...=500] [series.csv]" >&2
  exit 1
fi
root=$(cd "$(dirname "$0")/.." && pwd)
exec node --experimental-strip-types --no-warnings "$root/scripts/skew-report.mjs" "$@"
