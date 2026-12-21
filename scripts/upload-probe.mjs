// Đo upload/server egress bằng HTTP thuần, chạy được với Node 22 (không cần iperf3).
// Cách dùng: node scripts/upload-probe.mjs [server|client] --host 127.0.0.1 --port 9911 --mb 64 --seconds 5
// Kết quả in ra stdout dạng JSON để script khác đọc; không ghi file, không giữ state.

import { createServer } from "node:http";
import { request } from "node:http";

const args = process.argv.slice(2);
const mode = args[0] ?? "server";
const flag = (name, fallback) => {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const host = flag("--host", "127.0.0.1");
const port = Number(flag("--port", "9911"));
const mb = Number(flag("--mb", "64"));
const seconds = Number(flag("--seconds", "5"));
const CHUNK_BYTES = 64 * 1024;

if (!Number.isFinite(port) || port <= 0 || !Number.isFinite(mb) || mb <= 0 || !Number.isFinite(seconds) || seconds <= 0) {
  console.error("Tham số không hợp lệ: --host --port --mb --seconds");
  process.exit(2);
}

if (mode === "server") {
  const chunk = Buffer.alloc(CHUNK_BYTES, 0x62);
  let servedBytes = 0;
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
    let sent = 0;
    const limit = Math.round(mb * 1024 * 1024);
    const write = () => {
      while (sent < limit && res.write(chunk)) {
        sent += chunk.length;
        servedBytes += chunk.length;
      }
      if (sent >= limit) {
        res.end();
      } else {
        res.once("drain", write);
      }
    };
    write();
  });
  server.listen(port, host, () => {
    console.log(JSON.stringify({ role: "server", host, port, limitMb: mb, servedBytes }));
  });
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} else if (mode === "client") {
  const deadline = Date.now() + seconds * 1000;
  let received = 0;
  const req = request({ hostname: host, port, path: "/upload-probe", method: "GET" }, (res) => {
    const started = Date.now();
    res.on("data", (chunk) => {
      received += chunk.length;
      if (Date.now() >= deadline) {
        res.destroy();
      }
    });
    res.on("close", () => {
      const elapsedMs = Math.max(1, Date.now() - started);
      const mbps = (received * 8) / elapsedMs / 1000;
      console.log(
        JSON.stringify({
          role: "client",
          bytes: received,
          elapsedMs,
          mbps: Number(mbps.toFixed(2)),
          note: "Mbps = megabit/s (10^6 bit/s); TCP throughput đo được, không phải upload ISP tối đa.",
        }),
      );
    });
  });
  req.on("error", (err) => {
    console.error(err.message);
    process.exit(1);
  });
  req.end();
} else {
  console.error("mode phải là server hoặc client");
  process.exit(2);
}
