import type { ClockPong } from "~/lib/contracts";

export type ClockSample = { rttMs: number; offsetMs: number };

// Một mẫu kiểu NTP (RFC 5905 §8). offsetMs dương: đồng hồ server đi trước client. Lọc nhiều mẫu thuộc #8.
export function clockSample(pong: ClockPong, clientReceiveMs: number): ClockSample {
  const serverHoldMs = pong.serverSendMs - pong.serverReceiveMs;
  return {
    rttMs: clientReceiveMs - pong.clientSendMs - serverHoldMs,
    offsetMs: (pong.serverReceiveMs - pong.clientSendMs + (pong.serverSendMs - clientReceiveMs)) / 2,
  };
}
