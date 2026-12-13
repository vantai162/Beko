#!/usr/bin/env bash
# Số đo cho docs/research/state-persistence.md, bằng SQLite của Python (không cần coordinator):
# 1. Sai số vị trí khi khôi phục Room: một process "đang phát" ghi mốc playhead và last_alive_ms mỗi chu kỳ, bị kill
#    (SIGKILL: sập; SIGTERM: docker stop) ở thời điểm ngẫu nhiên; so vị trí thật lúc kill với vị trí khôi phục từ DB.
# 2. Tốc độ ghi telemetry theo lô và độ trễ một lần ghi mốc Room, ở hai chế độ journal (mặc định DELETE và WAL).
# Chỉ tạo và xoá file trong <workdir>/state-persistence-bench.
# Dùng: docs/research/scripts/state-persistence.sh <workdir> [số-lần-kill] [chu-kỳ-ms] [số-dòng-telemetry] [dòng-mỗi-lô]
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "dùng: $0 <workdir> [số-lần-kill=10] [chu-kỳ-ms=5000] [số-dòng-telemetry=360000] [dòng-mỗi-lô=10]" >&2
  exit 1
fi

dir="$1/state-persistence-bench"
mkdir -p "$dir"
fs=$(stat -f -c %T "$dir")
echo "workdir $dir ($fs)"
if [[ "$fs" == "tmpfs" ]]; then
  echo "cảnh báo: tmpfs nằm trong RAM, fsync không chạm đĩa; số ghi sẽ đẹp hơn thật. Dùng thư mục trên đĩa thật." >&2
fi

python3 -I - "$dir" "${2:-10}" "${3:-5000}" "${4:-360000}" "${5:-10}" <<'PY'
import json, os, random, signal, sqlite3, statistics, subprocess, sys, time

workdir, runs, interval_ms, rows, batch = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
now_ms = lambda: time.time_ns() // 1_000_000

def fresh(path):
    for suffix in ("", "-wal", "-shm", "-journal"):
        if os.path.exists(path + suffix):
            os.remove(path + suffix)

def pct(values, p):
    values = sorted(values)
    return values[min(len(values) - 1, int(round(p / 100 * (len(values) - 1))))]

print(f"Python {sys.version.split()[0]}, SQLite {sqlite3.sqlite_version}")

# Process con: Room đang phát từ positionMs = 0 tại atServerMs = start; ghi last_alive_ms mỗi chu kỳ,
# và ghi mốc cuối khi nhận SIGTERM (như coordinator làm trong ApplicationStopping).
CHILD = r'''
import signal, sqlite3, sys, time
db, interval_ms = sys.argv[1], int(sys.argv[2])
now_ms = lambda: time.time_ns() // 1_000_000
con = sqlite3.connect(db, isolation_level=None)
con.execute("CREATE TABLE rooms (id TEXT PRIMARY KEY, anchor_position_ms INTEGER, anchor_at_server_ms INTEGER, playing INTEGER, last_alive_ms INTEGER)")
start = now_ms()
con.execute("INSERT INTO rooms VALUES ('r1', 0, ?, 1, ?)", (start, start))
def stop(*_):
    con.execute("UPDATE rooms SET last_alive_ms = ? WHERE id = 'r1'", (now_ms(),))
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
print(start, flush=True)
while True:
    time.sleep(interval_ms / 1000)
    con.execute("UPDATE rooms SET last_alive_ms = ? WHERE id = 'r1'", (now_ms(),))
'''

print(f"\n1. Sai số vị trí khi khôi phục, chu kỳ {interval_ms} ms, {runs} lần mỗi kiểu")
print(f"{'kiểu':<8} {'lần':<4} {'kill sau ms':<12} {'vị trí thật':<12} {'khôi phục':<12} {'lệch ms':<8}")
for sig_name, sig in (("SIGKILL", signal.SIGKILL), ("SIGTERM", signal.SIGTERM)):
    errors = []
    for i in range(1, runs + 1):
        db = os.path.join(workdir, "restore.db")
        fresh(db)
        child = subprocess.Popen([sys.executable, "-I", "-c", CHILD, db, str(interval_ms)], stdout=subprocess.PIPE, text=True)
        start = int(child.stdout.readline())
        time.sleep(random.uniform(interval_ms, 2 * interval_ms) / 1000)
        killed_at = now_ms()
        child.send_signal(sig)
        child.wait()
        con = sqlite3.connect(db)
        position_ms, at_server_ms, playing, last_alive_ms = con.execute(
            "SELECT anchor_position_ms, anchor_at_server_ms, playing, last_alive_ms FROM rooms WHERE id = 'r1'").fetchone()
        con.close()
        restored = position_ms + (last_alive_ms - at_server_ms if playing else 0)
        true_position = killed_at - start
        errors.append(true_position - restored)
        print(f"{sig_name:<8} {i:<4} {killed_at - start:<12} {true_position:<12} {restored:<12} {true_position - restored:<8}")
    print(f"{sig_name}: lệch nhỏ nhất {min(errors)} ms, trung vị {statistics.median(errors):.0f} ms, lớn nhất {max(errors)} ms")

print(f"\n2. Ghi telemetry: {rows} dòng, {batch} dòng mỗi transaction; ghi mốc Room: 1000 lần UPDATE")
print(f"{'journal':<16} {'dòng/s':<10} {'lô p50 ms':<10} {'lô p99 ms':<10} {'Room p50 ms':<12} {'Room p99 ms':<12} {'byte/dòng':<10}")
for journal, sync in (("DELETE", "FULL"), ("WAL", "NORMAL")):
    db = os.path.join(workdir, "telemetry.db")
    fresh(db)
    con = sqlite3.connect(db, isolation_level=None)
    con.execute(f"PRAGMA journal_mode={journal}")
    con.execute(f"PRAGMA synchronous={sync}")
    con.execute("CREATE TABLE telemetry (id INTEGER PRIMARY KEY, room_id TEXT, viewer_id INTEGER, at_server_ms INTEGER, kind TEXT, payload_json TEXT)")
    con.execute("CREATE TABLE rooms (id TEXT PRIMARY KEY, last_alive_ms INTEGER)")
    con.execute("INSERT INTO rooms VALUES ('r1', 0)")
    batch_ms, t0, base = [], time.perf_counter(), now_ms()
    for b in range(0, rows, batch):
        n = min(batch, rows - b)
        values = [("r1", (b + k) % 5, base + b + k, "frameTiming",
                   json.dumps({"positionMs": (b + k) * 41, "presentedAtServerMs": base + (b + k) * 41})) for k in range(n)]
        s = time.perf_counter()
        con.execute("BEGIN")
        con.executemany("INSERT INTO telemetry (room_id, viewer_id, at_server_ms, kind, payload_json) VALUES (?, ?, ?, ?, ?)", values)
        con.execute("COMMIT")
        batch_ms.append((time.perf_counter() - s) * 1000)
    rate = rows / (time.perf_counter() - t0)
    room_ms = []
    for i in range(1000):
        s = time.perf_counter()
        con.execute("UPDATE rooms SET last_alive_ms = ? WHERE id = 'r1'", (base + i,))
        room_ms.append((time.perf_counter() - s) * 1000)
    if journal == "WAL":
        con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    con.close()
    size = os.path.getsize(db)
    print(f"{journal + '/' + sync:<16} {rate:<10.0f} {pct(batch_ms, 50):<10.2f} {pct(batch_ms, 99):<10.2f} "
          f"{pct(room_ms, 50):<12.2f} {pct(room_ms, 99):<12.2f} {size / rows:<10.0f}")
PY
