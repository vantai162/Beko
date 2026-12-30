import { describe, expect, it } from "vitest";

import { measureBitrateFromResources } from "~/lib/playback/measuredBitrate";

const entries = [
  {
    name: "http://localhost:5080/api/playback/film-720.ts?seg=1",
    encodedBodySize: 300_000,
    transferSize: 300_100,
    responseEnd: 3_800,
  },
  {
    name: "http://localhost:5080/api/playback/film-720.ts?seg=2",
    encodedBodySize: 300_000,
    transferSize: 300_100,
    responseEnd: 4_900,
  },
  { name: "http://localhost:5080/api/other", encodedBodySize: 999_999, transferSize: 999_999, responseEnd: 4_900 },
];

describe("measureBitrateFromResources", () => {
  it("chỉ đếm byte của resource thuộc URL phát trong cửa sổ đo", () => {
    const result = measureBitrateFromResources(entries, "/api/playback/film-720.ts", 5_000);
    expect(result?.bytes).toBe(600_000);
    expect(result?.bps).toBeGreaterThan(0);
    expect(result?.bps).toBeLessThan(2_000_000);
  });

  it("trả null khi không có resource phù hợp", () => {
    expect(measureBitrateFromResources(entries, "/api/not-found", 5_000)).toBeNull();
  });
});
