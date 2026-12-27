import { describe, expect, it } from "vitest";

import type { RoomSourceSpec, RoomViewer } from "~/lib/contracts";
import {
  buildViewerQualityReport,
  formatViewerChipTooltip,
  type ViewerQualityInput,
} from "~/lib/playback/viewerQuality";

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

const directPlay = { method: "directPlay", label: null, chosen: false, detail: null } as const;

describe("viewerQuality", () => {
  it("reports real video specs and method, switching to audioOnly/lowestVariant when Away", () => {
    const active = buildViewerQualityReport({
      sourceSpec: mediaSourceSpec,
      playing: directPlay,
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
      playing: directPlay,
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
      playing: directPlay,
      videoDims: { width: 3840, height: 2160 },
      trackDecisions: [],
      isAway: true,
      awayFeatureEnabled: true,
      awayMode: "lowestVariant",
    });
    expect(awayServerLowest.variantId).toBe("Mức thấp nhất (Away · Server Stream)");
    expect(awayServerLowest.reason).toBe("degrade");
  });

  it("bị tạm hạ vì lag: báo mức đang phát, hạ từ mức đã chọn và vì sao", () => {
    const input = {
      sourceSpec: mediaSourceSpec,
      videoDims: null,
      trackDecisions: [],
      isAway: false,
      awayFeatureEnabled: true,
      awayMode: "audioOnly",
    } as const;
    const lagged = { method: "transcodeVideo", label: "480p", chosen: true, detail: "Mạng chậm." } as const;

    expect(buildViewerQualityReport({ ...input, playing: { ...lagged, laggedFrom: { label: null } } })).toEqual({
      variantId: "480p · Transcode hình",
      reason: "degrade",
      degradedFrom: "2160p HDR10 · 23.976 fps · Direct Play",
      detail: "Mạng chậm.",
    });
    expect(
      buildViewerQualityReport({ ...input, playing: { ...lagged, laggedFrom: { label: "720p" } } }).degradedFrom,
    ).toBe("720p · Transcode hình");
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

  it("báo đúng mức server mã hoá lại và Chỉ âm thanh, kèm lý do", () => {
    const report = (playing: ViewerQualityInput["playing"]) =>
      buildViewerQualityReport({
        sourceSpec: mediaSourceSpec,
        playing,
        videoDims: null,
        trackDecisions: [],
        isAway: false,
        awayFeatureEnabled: true,
        awayMode: "audioOnly",
      });
    const transcoded = { method: "transcodeVideo", label: "720p · 24 fps · H.264" } as const;
    expect(report({ ...transcoded, chosen: true, detail: null })?.reason).toBe("viewer");
    expect(report({ ...transcoded, chosen: false, detail: "vượt trần" })).toMatchObject({
      variantId: "720p · 24 fps · H.264 · Transcode hình",
      reason: "degrade",
      detail: "vượt trần",
    });
    expect(report({ method: "audioOnly", label: null, chosen: false, detail: null }).variantId).toBe("Chỉ âm thanh");
  });

  it("reports YouTube / External URL quality cleanly and does not claim transcode when Away", () => {
    const ytSource: RoomSourceSpec = {
      source: "externalUrl",
      deliveryMode: "clientPlayback",
      playoutPriority: null,
      target: "https://www.youtube.com/watch?v=M7lc1UVf-VE",
      media: null,
    };
    const watching = buildViewerQualityReport({
      sourceSpec: ytSource,
      playing: null,
      videoDims: null,
      trackDecisions: [],
      isAway: false,
      awayFeatureEnabled: true,
      awayMode: "lowestVariant",
    });
    expect(watching.variantId).toContain("YouTube IFrame");
    expect(watching.degradedFrom).toBeNull();

    const awayYt = buildViewerQualityReport({
      sourceSpec: ytSource,
      playing: null,
      videoDims: null,
      trackDecisions: [],
      isAway: true,
      awayFeatureEnabled: true,
      awayMode: "audioOnly",
    });
    expect(awayYt.variantId).toContain("YouTube IFrame");
    expect(awayYt.degradedFrom).toBeNull();
    expect(awayYt.detail).toContain("External URL");
  });
});
