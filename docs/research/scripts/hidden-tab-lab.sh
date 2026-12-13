#!/usr/bin/env bash
# Tái hiện số đo và kiểm thử tự động hành vi tab ẩn & native occlusion trên Chrome/Edge (Windows).
# Cần: Node 22+, `npm ci` trong web/, PowerShell (Windows), Chrome/Edge (hoặc đặt BEKO_CHROME / BEKO_EDGE).
# Dùng: docs/research/scripts/hidden-tab-lab.sh <outdir> [both|chrome|edge=both] [suite=all] [repeats=3] [--full] [--verify]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <outdir> [both|chrome|edge=both] [suite=all] [repeats=3] [--full] [--verify]" >&2
  exit 1
fi

outdir=$1
browser=${2:-both}
suite=${3:-all}
repeats=${4:-3}
shift $(( $# >= 4 ? 4 : $# ))
root=$(cd "$(dirname "$0")/../../.." && pwd)

exec node "$root/docs/research/scripts/hidden-tab-lab.mjs" \
  --outdir "$outdir" \
  --browser "$browser" \
  --suite "$suite" \
  --repeats "$repeats" \
  "$@"
