#!/usr/bin/env bash
# Kiểm ba service đã nối với nhau qua đúng đường của trình duyệt: web (proxy của Caddy, hoặc Vite khi dev) → coordinator → media server,
# và SignalR hub đi qua proxy. Sau đó đo độ trễ một chặng HTTP coordinator → media server (mediaRttMs của /api/health).
# Chạy sau `docker compose up --build -d`.
# Dùng: scripts/dev-smoke.sh [web-url=http://localhost:5173] [số-lần-đo=100] [chờ-tối-đa-giây=300]
set -euo pipefail

url=${1:-http://localhost:5173}
runs=${2:-100}
wait_s=${3:-300}

deadline=$((SECONDS + wait_s))
body=""
until body=$(curl -fsS "$url/api/health" 2>/dev/null) && grep -q '"bootId"' <<<"$body"; do
  if ((SECONDS >= deadline)); then
    echo "quá ${wait_s}s mà $url/api/health chưa thấy media server; trả lời cuối: ${body:-không có}" >&2
    exit 1
  fi
  sleep 2
done
echo "health: $body"

negotiate=$(curl -fsS -X POST "$url/hubs/room/negotiate?negotiateVersion=1")
grep -q '"connectionId"' <<<"$negotiate" || { echo "SignalR negotiate không có connectionId: $negotiate" >&2; exit 1; }
echo "SignalR /hubs/room: negotiate được qua proxy"

for ((i = 0; i < runs; i++)); do
  curl -fsS "$url/api/health"
  echo
done | python3 -I -c '
import json, statistics, sys
rtts = sorted(json.loads(line)["mediaRttMs"] for line in sys.stdin if line.strip())
pick = lambda p: rtts[min(len(rtts) - 1, round(p / 100 * (len(rtts) - 1)))]
print(f"coordinator → media server, {len(rtts)} lần GET /v1/health: "
      f"p50 {pick(50):.2f} ms, p99 {pick(99):.2f} ms, lớn nhất {rtts[-1]:.2f} ms")
'
