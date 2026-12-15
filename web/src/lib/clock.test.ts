import { describe, expect, it } from "vitest";

import { clockSample, filteredClockSample } from "~/lib/clock";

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
