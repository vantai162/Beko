import type { ClockPong } from "~/lib/contracts";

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
