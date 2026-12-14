import { DRIFT_TICK_INTERVAL_MS } from "~/lib/away/away";

export type DriftTickerMode = "worker" | "fallback";

export type DriftTickerHandle = {
  mode: DriftTickerMode;
  stop: () => void;
};

export function startDriftTicker(
  onTick: (nowMs: number) => void,
  options?: { intervalMs?: number; now?: () => number },
): DriftTickerHandle {
  const intervalMs = options?.intervalMs ?? DRIFT_TICK_INTERVAL_MS;
  const now = options?.now ?? Date.now;

  if (typeof Worker !== "undefined") {
    try {
      const worker = new Worker(new URL("./driftTicker.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = () => {
        onTick(now());
      };
      worker.postMessage({ type: "start", intervalMs });
      return {
        mode: "worker",
        stop: () => {
          worker.postMessage({ type: "stop" });
          worker.terminate();
        },
      };
    } catch {
      // Fallback sang timer thường nếu môi trường test không hỗ trợ module Worker.
    }
  }

  const timerId = globalThis.setInterval(() => {
    onTick(now());
  }, intervalMs);
  return {
    mode: "fallback",
    stop: () => {
      globalThis.clearInterval(timerId);
    },
  };
}
