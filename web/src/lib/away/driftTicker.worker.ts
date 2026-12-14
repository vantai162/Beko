// Dedicated Web Worker giữ nhịp Drift Correction và hẹn giờ Away khỏi main-thread timer throttling (#7).

type WorkerCommand = { type: "start"; intervalMs: number } | { type: "stop" };

let timerId: number | null = null;

self.onmessage = (event: MessageEvent<WorkerCommand>) => {
  const msg = event.data;
  if (msg.type === "start") {
    if (timerId !== null) {
      self.clearInterval(timerId);
    }
    const intervalMs = Math.max(50, msg.intervalMs);
    timerId = self.setInterval(() => {
      self.postMessage({ type: "tick" });
    }, intervalMs);
  } else if (msg.type === "stop") {
    if (timerId !== null) {
      self.clearInterval(timerId);
      timerId = null;
    }
  }
};
