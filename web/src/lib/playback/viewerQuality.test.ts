import { describe, expect, it } from "vitest";

import type { RoomSourceSpec, RoomViewer } from "~/lib/contracts";
import { buildViewerQualityReport, formatViewerChipTooltip } from "~/lib/playback/viewerQuality";

const mediaSourceSpec: RoomSourceSpec = {
  source: "mediaFile",
  deliveryMode: "clientPlayback",
  playoutPriority: null,
  target: "phim/demo.mkv",
  media: {
    path: "phim/demo.mkv",
    formatName: "matroska,webm",
    durationMs: 120_000,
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
      bitrateBps: 24_000_000,
    },
    audio: [{ codec: "ac3", channels: 6, language: "eng" }],
    warnings: [],
  },
};

describe("viewerQuality", () => {
  it("reports real video specs and method, switching to audioOnly/lowestVariant when Away", () => {
    const active = buildViewerQualityReport({
      sourceSpec: mediaSourceSpec,
      hasLocalFile: true,
      videoDims: { width: 3840, height: 2160 },
      trackDecisions: [],
      isAway: false,
      awayFeatureEnabled: true,
      awayMode: "audioOnly",
    });
    expect(active.variantId).toBe("2160p HDR10 · 23.976 fps · Direct Play");
    expect(active.degradedFrom).toBeNull();

    const awayAudioOnly = buildViewerQualityReport({
      sourceSpec: mediaSourceSpec,
      hasLocalFile: true,
      videoDims: { width: 3840, height: 2160 },
      trackDecisions: [],
      isAway: true,
      awayFeatureEnabled: true,
      awayMode: "audioOnly",
    });
    expect(awayAudioOnly.variantId).toBe("Chỉ âm thanh (Away)");
    expect(awayAudioOnly.degradedFrom).toBe("2160p HDR10 · 23.976 fps · Direct Play");
    expect(awayAudioOnly.reason).toBe("viewer");

    const awayServerLowest = buildViewerQualityReport({
      sourceSpec: { ...mediaSourceSpec, deliveryMode: "serverStream" },
      hasLocalFile: true,
      videoDims: { width: 3840, height: 2160 },
      trackDecisions: [],
      isAway: true,
      awayFeatureEnabled: true,
      awayMode: "lowestVariant",
    });
    expect(awayServerLowest.variantId).toBe("Mức thấp nhất (Away · Server Stream)");
    expect(awayServerLowest.reason).toBe("degrade");
  });

  it("formats chip tooltip including status, active quality, degradation source, and reason", () => {
    const viewer: RoomViewer = {
      viewerId: "v-lan",
      displayName: "Lan",
      isHost: false,
      state: "lagging",
      online: true,
      quality: {
        label: "720p SDR · 23.976 fps · Transcode hình",
        reason: "degrade",
        degraded: true,
        degradedFrom: "2160p HDR10 · 23.976 fps · Direct Play",
        detail: "Mạng yếu",
      },
    };
    const tooltip = formatViewerChipTooltip(viewer);
    expect(tooltip).toContain("Lagging");
    expect(tooltip).toContain("720p SDR · 23.976 fps · Transcode hình");
    expect(tooltip).toContain("tạm hạ từ 2160p HDR10 · 23.976 fps · Direct Play");
    expect(tooltip).toContain("Mạng yếu");
  });
});
