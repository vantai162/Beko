// Dedicated Worker dùng để đo liệu Chrome/Edge có throttle timer trong Worker khi tab cha bị ẩn hay không.

type WorkerCommand = { type: "start"; intervalMs: number } | { type: "stop" } | { type: "snapshot" };

export type WorkerTickStats = {
  count: number;
  intervalsMs: number[];
  lastTickAtMs: number;
};

const post = (msg: unknown) => {
  (globalThis as unknown as { postMessage: (data: unknown) => void }).postMessage(msg);
};

let timerId: ReturnType<typeof setInterval> | null = null;
let lastAt = 0;
let intervals: number[] = [];

self.addEventListener("message", (event: MessageEvent<WorkerCommand>) => {
  const msg = event.data;
  if (msg.type === "start") {
    if (timerId !== null) clearInterval(timerId);
    intervals = [];
    lastAt = performance.now();
    timerId = setInterval(() => {
      const now = performance.now();
      intervals.push(now - lastAt);
      lastAt = now;
    }, msg.intervalMs);
    post({ type: "started" });
  } else if (msg.type === "snapshot") {
    post({ type: "snapshot", stats: { count: intervals.length, intervalsMs: intervals, lastTickAtMs: lastAt } });
    intervals = [];
  } else if (msg.type === "stop") {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
    post({ type: "stopped", stats: { count: intervals.length, intervalsMs: intervals, lastTickAtMs: lastAt } });
    intervals = [];
  }
});
