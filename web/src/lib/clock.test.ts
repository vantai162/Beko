import { describe, expect, it } from "vitest";

import { clockSample } from "~/lib/clock";

describe("clockSample", () => {
  it("removes server hold time from RTT and splits the path symmetrically for offset", () => {
    // Server đi trước 500 ms, mỗi chiều 50 ms, server giữ 10 ms.
    const pong = { clientSendMs: 1000, serverReceiveMs: 1550, serverSendMs: 1560 };

    expect(clockSample(pong, 1110)).toEqual({ rttMs: 100, offsetMs: 500 });
  });
});
