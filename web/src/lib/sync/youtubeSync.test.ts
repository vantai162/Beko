import { describe, expect, it } from "vitest";

import {
  DEFAULT_YOUTUBE_SYNC_CONFIG,
  YOUTUBE_INITIAL_SEEK_LEAD_MS,
  YOUTUBE_MAX_SEEK_LEAD_MS,
  YOUTUBE_MIN_SEEK_LEAD_MS,
  classifyYouTubeError,
  decideYouTubeCorrection,
  extractYouTubeVideoId,
  nextYouTubeSeekLeadMs,
  snapYouTubeRate,
} from "~/lib/sync/youtubeSync";

describe("youtubeSync", () => {
  it("snaps fine playback rates matching measured 0.05 behavior and supports legacy rounding", () => {
    expect(snapYouTubeRate(1.04)).toBe(1);
    expect(snapYouTubeRate(1.05)).toBe(1.05);
    expect(snapYouTubeRate(1.09)).toBe(1.05);
    expect(snapYouTubeRate(0.99)).toBe(0.95);
    expect(snapYouTubeRate(1.05, false)).toBe(1);
    expect(snapYouTubeRate(0.95, false)).toBe(1);
    expect(snapYouTubeRate(1.25, false)).toBe(1.25);
  });

  it("uses unidirectional release hysteresis around dead zone and falls back cleanly on free/seek modes", () => {
    expect(decideYouTubeCorrection(500, { ...DEFAULT_YOUTUBE_SYNC_CONFIG, mode: "free" })).toEqual({
      kind: "rate",
      rate: 1,
    });
    expect(decideYouTubeCorrection(120, { ...DEFAULT_YOUTUBE_SYNC_CONFIG, mode: "seek" })).toEqual({
      kind: "rate",
      rate: 1,
    });
    expect(decideYouTubeCorrection(-260, { ...DEFAULT_YOUTUBE_SYNC_CONFIG, mode: "seek" })).toEqual({
      kind: "seek",
    });

    // Ở lệch +40 ms kích rate 0.95; khi kéo về còn +22 ms giữ nguyên 0.95; chạm +10 ms (<= 15) mới nhả về 1.
    expect(decideYouTubeCorrection(40, { ...DEFAULT_YOUTUBE_SYNC_CONFIG, activeRate: 1 })).toEqual({
      kind: "rate",
      rate: 0.95,
    });
    expect(decideYouTubeCorrection(22, { ...DEFAULT_YOUTUBE_SYNC_CONFIG, activeRate: 0.95 })).toEqual({
      kind: "rate",
      rate: 0.95,
    });
    expect(decideYouTubeCorrection(10, { ...DEFAULT_YOUTUBE_SYNC_CONFIG, activeRate: 0.95 })).toEqual({
      kind: "rate",
      rate: 1,
    });
    expect(decideYouTubeCorrection(-20, { ...DEFAULT_YOUTUBE_SYNC_CONFIG, activeRate: 0.95 })).toEqual({
      kind: "rate",
      rate: 1,
    });
  });

  it("clamps learned seek lead inside buffered bounds and ignores cold CUED startup error", () => {
    expect(nextYouTubeSeekLeadMs(YOUTUBE_INITIAL_SEEK_LEAD_MS, -400, true)).toBe(YOUTUBE_INITIAL_SEEK_LEAD_MS);
    expect(nextYouTubeSeekLeadMs(YOUTUBE_INITIAL_SEEK_LEAD_MS, -500, false)).toBe(YOUTUBE_MAX_SEEK_LEAD_MS);
    expect(nextYouTubeSeekLeadMs(YOUTUBE_INITIAL_SEEK_LEAD_MS, 500, false)).toBe(YOUTUBE_MIN_SEEK_LEAD_MS);
  });

  it("classifies YouTube embed blocking and missing referer policy errors", () => {
    expect(classifyYouTubeError(101).category).toBe("embedBlocked");
    expect(classifyYouTubeError(150).category).toBe("embedBlocked");
    expect(classifyYouTubeError(153).category).toBe("missingReferer");
    expect(classifyYouTubeError(100).category).toBe("notFoundOrRemoved");
  });

  it("extracts valid 11-character YouTube video IDs from supported URL formats", () => {
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=M7lc1UVf-VE&t=12s")).toBe("M7lc1UVf-VE");
    expect(extractYouTubeVideoId("https://youtu.be/M7lc1UVf-VE")).toBe("M7lc1UVf-VE");
    expect(extractYouTubeVideoId("https://www.youtube.com/embed/M7lc1UVf-VE")).toBe("M7lc1UVf-VE");
    expect(extractYouTubeVideoId("https://www.youtube.com/shorts/M7lc1UVf-VE")).toBe("M7lc1UVf-VE");
    expect(extractYouTubeVideoId("https://cdn.example.com/movie.mp4")).toBeNull();
  });
});
