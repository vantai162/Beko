// Proxy TCP giả lập mạng cho playout lab (docs/research/client-playback-sync.md): mỗi profile nghe một cổng và chuyển
// tới coordinator, cộng độ trễ một chiều + jitter cho từng chiều. Jitter là phân phối mũ (đuôi dài); gói giữ đúng thứ
// tự như TCP, nên jitter của gói trước dồn sang gói sau (head-of-line).
// Dùng: node netem-proxy.mjs <cổng-coordinator> <profile>:<cổng> ...
import { createConnection, createServer } from "node:net";

// upMs: trình duyệt → coordinator; downMs: chiều về. Giá trị là kịch bản của lab, nguồn ghi trong tài liệu.
export const PROFILES = {
  lan: { upMs: 1, downMs: 1, jitterMs: 1 },
  wan: { upMs: 20, downMs: 20, jitterMs: 5 },
  "wan-asym": { upMs: 40, downMs: 10, jitterMs: 5 },
  slow4g: { upMs: 75, downMs: 75, jitterMs: 30 },
};

const [target, ...listeners] = process.argv.slice(2);
if (!target || listeners.length === 0) {
  console.error("dùng: node netem-proxy.mjs <cổng-coordinator> <profile>:<cổng> ...");
  process.exit(1);
}

const exponential = (mean) => (mean > 0 ? -mean * Math.log(1 - Math.random()) : 0);

function delayedPipe(from, to, baseMs, jitterMs) {
  let lastAt = 0;
  from.on("data", (chunk) => {
    const at = Math.max(lastAt, performance.now() + baseMs + exponential(jitterMs));
    lastAt = at;
    setTimeout(() => to.write(chunk), at - performance.now());
  });
  from.on("end", () => setTimeout(() => to.end(), Math.max(0, lastAt - performance.now())));
  from.on("error", () => to.destroy());
}

for (const listener of listeners) {
  const [name, port] = listener.split(":");
  const profile = PROFILES[name];
  if (!profile) {
    console.error(`profile lạ: ${name}`);
    process.exit(1);
  }
  createServer((client) => {
    client.setNoDelay(true);
    const upstream = createConnection({ port: Number(target), host: "127.0.0.1" });
    upstream.setNoDelay(true);
    delayedPipe(client, upstream, profile.upMs, profile.jitterMs);
    delayedPipe(upstream, client, profile.downMs, profile.jitterMs);
  }).listen(Number(port), "127.0.0.1", () => console.error(`${name} :${port} → :${target}`));
}
