import { describe, expect, it } from "vitest";

import {
  CLOCK_BURST_PING_MS,
  CLOCK_FILTER_SIZE,
  CLOCK_STEADY_PING_MS,
  clockReport,
  clockSample,
  filteredClockSample,
  nextPingDelayMs,
} from "~/lib/clock";

describe("clockSample", () => {
  it("removes server hold time from RTT and splits the path symmetrically for offset", () => {
    // Server đi trước 500 ms, mỗi chiều 50 ms, server giữ 10 ms.
    const pong = { clientSendMs: 1000, serverReceiveMs: 1550, serverSendMs: 1560 };

    expect(clockSample(pong, 1110)).toEqual({ rttMs: 100, offsetMs: 500 });
  });
});

describe("filteredClockSample", () => {
  it("keeps the lowest-RTT sample among the most recent ones", () => {
    const samples = [
      { rttMs: 1, offsetMs: 0 },
      { rttMs: 30, offsetMs: 12 },
      { rttMs: 4, offsetMs: 2 },
      { rttMs: 9, offsetMs: -3 },
    ];

    expect(filteredClockSample(samples, 3)).toEqual({ rttMs: 4, offsetMs: 2 });
    expect(filteredClockSample([])).toBeUndefined();
  });
});

describe("clock schedule and report", () => {
  it("pings fast until the filter is full, then slowly", () => {
    expect(nextPingDelayMs(0)).toBe(CLOCK_BURST_PING_MS);
    expect(nextPingDelayMs(CLOCK_FILTER_SIZE - 1)).toBe(CLOCK_BURST_PING_MS);
    expect(nextPingDelayMs(CLOCK_FILTER_SIZE)).toBe(CLOCK_STEADY_PING_MS);
  });

  it("keeps the cadence by subtracting the time the last ping took", () => {
    expect(nextPingDelayMs(0, 40)).toBe(CLOCK_BURST_PING_MS - 40);
    expect(nextPingDelayMs(0, CLOCK_BURST_PING_MS + 100)).toBe(0);
  });

  it("reports the filtered sample and the worst recent RTT", () => {
    const samples = [
      { rttMs: 90, offsetMs: 9 },
      { rttMs: 6, offsetMs: 1 },
      { rttMs: 40, offsetMs: 4 },
    ];

    expect(clockReport(samples)).toEqual({ offsetMs: 1, rttMs: 6, maxRttMs: 90, sampleCount: 3 });
    expect(clockReport([])).toBeUndefined();
  });
});
