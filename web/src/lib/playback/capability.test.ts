import { describe, expect, it } from "vitest";

import { decidePlaybackMethod, probeViewerCapabilities, type MediaCapabilitiesLike } from "~/lib/playback/capability";

describe("viewer capability probe & Playback Method decision (#61)", () => {
  it("chooses Direct Play, static MKV, Remux fMP4, Audio Transcode, or Video Transcode per track", () => {
    expect(
      decidePlaybackMethod({
        container: "mp4",
        videoSupported: true,
        audioSupported: true,
        needsDynamicTrackOrSubs: true,
        audioLosslessSource: false,
      }).method,
    ).toBe("directPlay");

    expect(
      decidePlaybackMethod({
        container: "mkv",
        videoSupported: true,
        audioSupported: true,
        needsDynamicTrackOrSubs: false,
        audioLosslessSource: false,
      }).method,
    ).toBe("directPlayStatic");

    expect(
      decidePlaybackMethod({
        container: "mkv",
        videoSupported: true,
        audioSupported: true,
        needsDynamicTrackOrSubs: true,
        audioLosslessSource: false,
      }).method,
    ).toBe("remux");

    const audioTranscode = decidePlaybackMethod({
      container: "mkv",
      videoSupported: true,
      audioSupported: false,
      needsDynamicTrackOrSubs: false,
      audioLosslessSource: true,
    });
    expect(audioTranscode.method).toBe("transcodeAudio");
    expect(audioTranscode.reason).toContain("FLAC");

    expect(
      decidePlaybackMethod({
        container: "mp4",
        videoSupported: false,
        audioSupported: true,
        needsDynamicTrackOrSubs: false,
        audioLosslessSource: false,
      }).method,
    ).toBe("transcodeVideo");
  });

  it("probes codec support per device via decodingInfo and MediaSource without User-Agent", async () => {
    const fakeMediaCapabilities: MediaCapabilitiesLike = {
      decodingInfo: async (config) => {
        const mime = config.video?.contentType ?? config.audio?.contentType ?? "";
        const supported = !mime.includes("ac-3");
        return { supported, smooth: supported, powerEfficient: supported };
      },
    };
    const fakeMediaSource = {
      isTypeSupported: (mime: string) => mime.includes("mp4") || mime.includes("webm"),
    };

    const report = await probeViewerCapabilities({
      mediaCapabilities: fakeMediaCapabilities,
      mediaSource: fakeMediaSource,
      now: () => 1_765_000_000_000,
    });

    expect(report.usedFallbackApi).toBe(false);
    expect(report.mseMp4).toBe(true);
    expect(report.mseMkv).toBe(false);
    expect(report.audio.find((a) => a.id === "flac-8ch")?.supported).toBe(true);
    expect(report.audio.find((a) => a.id === "ac3-6ch")?.supported).toBe(false);
    expect(report.video.find((v) => v.id === "hevc-hdr10")?.supported).toBe(true);
  });
});
