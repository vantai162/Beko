import type { ClockPong, ClockReport } from "~/lib/contracts";

export type ClockSample = { rttMs: number; offsetMs: number };

// Một mẫu kiểu NTP (RFC 5905 §8). offsetMs dương: đồng hồ server đi trước client.
export function clockSample(pong: ClockPong, clientReceiveMs: number): ClockSample {
  const serverHoldMs = pong.serverSendMs - pong.serverReceiveMs;
  return {
    rttMs: clientReceiveMs - pong.clientSendMs - serverHoldMs,
    offsetMs: (pong.serverReceiveMs - pong.clientSendMs + (pong.serverSendMs - clientReceiveMs)) / 2,
  };
}

// Mẫu RTT nhỏ nhất (RFC 5905 §10). 16 mẫu: p99 sai số 2,4 ms trên WAN, 10,9 ms trên Slow 4G (docs/research/client-playback-sync.md).
export const CLOCK_FILTER_SIZE = 16;

export function filteredClockSample(
  samples: readonly ClockSample[],
  size = CLOCK_FILTER_SIZE,
): ClockSample | undefined {
  return samples
    .slice(-size)
    .reduce<ClockSample | undefined>((best, s) => (!best || s.rttMs < best.rttMs ? s : best), undefined);
}

// Nhịp ping: 250 ms cho 16 mẫu đầu (~4 s, trong lúc Joining) rồi 10 s; cửa sổ 16 mẫu × 10 s, đồng hồ lệch 15 ppm trôi
// 2,4 ms (docs/research/client-playback-sync.md, đề xuất 1).
export const CLOCK_BURST_PING_MS = 250;
export const CLOCK_STEADY_PING_MS = 10_000;

// spentMs: lần ping vừa rồi mất bao lâu. Nhịp tính từ lúc bắt đầu ping, nếu không 8 mẫu của Joining dài thêm 8 lần chừng đó.
export function nextPingDelayMs(sampleCount: number, spentMs = 0): number {
  const intervalMs = sampleCount < CLOCK_FILTER_SIZE ? CLOCK_BURST_PING_MS : CLOCK_STEADY_PING_MS;
  return Math.max(0, intervalMs - spentMs);
}

// Offset đúng trong ±rtt/2 của mẫu đã chọn (RFC 5905 §8). maxRttMs cho coordinator chọn lead time của lệnh.
export function clockReport(samples: readonly ClockSample[]): ClockReport | undefined {
  const best = filteredClockSample(samples);
  if (!best) {
    return undefined;
  }
  const recent = samples.slice(-CLOCK_FILTER_SIZE);
  return {
    offsetMs: best.offsetMs,
    rttMs: best.rttMs,
    maxRttMs: Math.max(...recent.map((s) => s.rttMs)),
    sampleCount: samples.length,
  };
}
