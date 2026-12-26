import { describe, expect, it } from "vitest";

import { videoCodecString } from "~/lib/playback/codecString";

describe("videoCodecString", () => {
  it.each([
    ["h264", "yuv420p", "High", 41, "avc1.640029"],
    ["h264", "yuv420p10le", "High 10", 40, "avc1.6E0028"],
    // Kết quả Media Analysis cũ không có profile: pixFmt vẫn đủ để không dò 10-bit như 8-bit.
    ["h264", "yuv420p10le", undefined, undefined, "avc1.6E0028"],
    ["hevc", "yuv420p", "Main", 120, "hvc1.1.6.L120.B0"],
    ["hevc", "yuv420p10le", "Main 10", 153, "hvc1.2.4.L153.B0"],
    ["av1", "yuv420p", "Main", 8, "av01.0.08M.08"],
    ["vp9", "yuv420p", "Profile 0", -99, "vp09.00.41.08"],
  ])("%s %s %s level %s → %s", (codec, pixFmt, profile, level, expected) => {
    expect(videoCodecString({ codec, pixFmt, profile, level }, "sdr")).toBe(expected);
  });
});
