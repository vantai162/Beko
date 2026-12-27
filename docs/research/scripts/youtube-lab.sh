#!/usr/bin/env bash
# Tái hiện số đo YouTube IFrame API và prototype 2–5 tab đồng bộ trên Chrome/Edge (Windows).
# Cần: Node 22+, `npm ci` trong web/, PowerShell (Windows), Chrome/Edge (hoặc BEKO_CHROME / BEKO_EDGE).
# Dùng: docs/research/scripts/youtube-lab.sh <outdir> [both|chrome|edge|mixed=both] [probe|sync|all=all] [repeats=3] [--viewers 5] [--verify]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <outdir> [both|chrome|edge|mixed=both] [probe|sync|all=all] [repeats=3] [tuỳ chọn thêm...]" >&2
  exit 1
fi

outdir=$1
browser=${2:-both}
suite=${3:-all}
repeats=${4:-3}
shift $(( $# >= 4 ? 4 : $# ))
root=$(cd "$(dirname "$0")/../../.." && pwd)

exec node "$root/docs/research/scripts/youtube-lab.mjs" \
  --outdir "$outdir" \
  --browser "$browser" \
  --suite "$suite" \
  --repeats "$repeats" \
  "$@"
