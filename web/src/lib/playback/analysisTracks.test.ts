import { describe, expect, it } from "vitest";

import { tracksFromMediaAnalysis } from "~/lib/playback/analysisTracks";

describe("tracksFromMediaAnalysis", () => {
  it("maps MediaAnalysis video and audio streams into browser TrackProbes", () => {
    const tracks = tracksFromMediaAnalysis({
      path: "phim/sample.mkv",
      formatName: "matroska,webm",
      durationMs: 60_000,
      fps: {
        trueFps: 23.976,
        claimedFps: 23.976,
        kind: "cfr",
        tier: "pts",
        fieldOrder: "progressive",
        framesAnalyzed: 240,
        telecineFrames: 0,
      },
      video: {
        codec: "hevc",
        width: 3840,
        height: 2160,
        pixFmt: "yuv420p10le",
        hdr: "hdr10",
        interlaced: false,
        bitrateBps: 25_000_000,
      },
      audio: [
        { codec: "ac3", channels: 6, language: "eng" },
        { codec: "aac", channels: 2, language: "vie" },
      ],
      warnings: [],
    });

    expect(tracks).toHaveLength(3);
    expect(tracks[0]!.probe.container).toBe("mkv");
    expect(tracks[0]!.probe.codec).toBe("hvc1.2.4.L150.B0");
    expect(tracks[0]!.probe.hdr).toBe("hdr10");
    expect(tracks[1]!.probe.codec).toBe("ac-3");
    expect(tracks[1]!.probe.channels).toBe(6);
    expect(tracks[2]!.probe.codec).toBe("mp4a.40.2");
    expect(tracks[2]!.label).toContain("vie");
  });

  it.each([
    ["avi", "phim/a.avi", "other"],
    ["mpegts", "phim/a.ts", "other"],
    ["matroska,webm", "phim/a.mkv", "mkv"],
    ["matroska,webm", "phim/a.webm", "webm"],
    ["mov,mp4,m4a,3gp,3g2,mj2", "phim/a.mp4", "mp4"],
  ])("reads %s (%s) as container %s", (formatName, path, container) => {
    const [video] = tracksFromMediaAnalysis({
      path,
      formatName,
      durationMs: 1_000,
      fps: {
        trueFps: 24,
        claimedFps: 24,
        kind: "cfr",
        tier: "pts",
        fieldOrder: "progressive",
        framesAnalyzed: 24,
        telecineFrames: 0,
      },
      video: {
        codec: "h264",
        width: 1920,
        height: 1080,
        pixFmt: "yuv420p",
        hdr: "sdr",
        interlaced: false,
        bitrateBps: 0,
      },
      audio: [],
      warnings: [],
    });
    expect(video!.probe.container).toBe(container);
  });
});
