import { describe, expect, it } from "vitest";

import type { InstanceOverview, RoomSkewSummary, RoomViewer, ViewerCapabilitySnapshot } from "~/lib/contracts";
import { buildPerViewerForecast, computeRoomForecast } from "~/lib/scenarios/forecast";

const baseOverview: InstanceOverview = {
  adminPasswordConfigured: true,
  ceiling: {
    maxHeight: 2160,
    maxFps: 60,
    maxConcurrentEncodeSlots: 4,
    totalUploadMbps: 100,
    allowPreEncode: true,
  },
  usage: {
    activeRoomCount: 1,
    maxConcurrentRooms: 4,
    usedUploadMbps: 15,
    remainingUploadMbps: 85,
    usedEncodeSlots: 0,
    remainingEncodeSlots: 4,
  },
  uploadBudget: {
    effectiveMbps: 100,
    source: "declared",
    declaredMbps: 100,
    measuredMbps: null,
    measuredAtMs: null,
    overrideMbps: null,
  },
  budgetDegrade: {
    degrade: false,
    action: "none",
    reason: "",
    message: "",
  },
  authPolicy: {
    maxFailedAttempts: 5,
    failureWindowMs: 300_000,
    lockoutDurationMs: 300_000,
  },
  rooms: [],
  encodeBackend: "libx264",
  hasGpu: false,
};

const sampleViewers: RoomViewer[] = [
  { viewerId: "v-1", displayName: "Minh", isHost: true, state: "inSync", online: true },
  { viewerId: "v-2", displayName: "Lan", isHost: false, state: "inSync", online: true },
];

const sampleCapabilities: ViewerCapabilitySnapshot[] = [
  {
    viewerId: "v-1",
    displayName: "Minh",
    isHost: true,
    sourceSeq: 1,
    originalSupported: true,
    methodKind: "directPlay",
    methodLabel: "Direct Play",
    reason: "Phát được bản gốc.",
    displayHdr: true,
  },
  {
    viewerId: "v-2",
    displayName: "Lan",
    isHost: false,
    sourceSeq: 1,
    originalSupported: false,
    methodKind: "transcodeAudio",
    methodLabel: "Transcode âm thanh → FLAC",
    reason: "Chrome không giải mã được AC-3",
    displayHdr: false,
  },
];

describe("computeRoomForecast", () => {
  it("marks unmeasured upload and room skew explicitly as 'chưa đo' and reports mixed viewer capabilities", () => {
    const forecast = computeRoomForecast({
      source: "mediaFile",
      deliveryMode: "clientPlayback",
      playoutPriority: null,
      mediaSummary: {
        path: "phim/anime.mkv",
        formatName: "matroska,webm",
        durationMs: 1_440_000,
        fps: {
          trueFps: 23.976,
          claimedFps: 29.97,
          kind: "telecine",
          tier: "idet",
          fieldOrder: "progressive",
          framesAnalyzed: 240,
          telecineFrames: 48,
        },
        video: {
          codec: "hevc",
          width: 3840,
          height: 2160,
          pixFmt: "yuv420p10le",
          hdr: "hdr10",
          interlaced: false,
          bitrateBps: 28_000_000,
        },
        audio: [{ codec: "ac3", channels: 6, language: "jpn" }],
        warnings: [{ kind: "telecine", detail: "Telecine 2:3 pulldown" }],
      },
      overview: baseOverview,
      viewers: sampleViewers,
      viewerCapabilities: sampleCapabilities,
      sourceSeq: 1,
      skewSummary: null,
    });

    expect(forecast).toContain("23.976 fps (khai 29.970)");
    expect(forecast).toContain("Client Playback: 1/2 Viewer phát Original");
    expect(forecast).toContain("Lan: Transcode âm thanh → FLAC (Chrome không giải mã được AC-3)");
    expect(forecast).toContain("băng thông upload thực tế: chưa đo");
    expect(forecast).toContain("Skew thực tế của Room này: chưa đo.");
  });

  it("reports CPU vs GPU status for Server Stream and prints measured skew/upload when available", () => {
    const skew: RoomSkewSummary = {
      roomId: "r-1",
      windowMs: 500,
      windows: 12,
      worstPairP50Ms: 18.4,
      worstPairP99Ms: 52.7,
      worstPairMaxMs: 61.2,
      lastWorstPair: "Minh-Lan",
      lastWorstPairMs: 21.0,
    };
    const measuredOverview: InstanceOverview = {
      ...baseOverview,
      uploadBudget: {
        ...baseOverview.uploadBudget,
        source: "measured",
        measuredMbps: 75,
        measuredAtMs: 1_765_000_000_000,
        effectiveMbps: 75,
      },
      usage: { ...baseOverview.usage, remainingUploadMbps: 60 },
    };

    const forecast = computeRoomForecast({
      source: "mediaFile",
      deliveryMode: "serverStream",
      playoutPriority: null,
      mediaSummary: null,
      overview: measuredOverview,
      viewers: sampleViewers,
      viewerCapabilities: [],
      skewSummary: skew,
    });

    expect(forecast).toContain(
      "Server Stream: 0/2 Viewer phát Original; 2 Viewer nhận luồng mã hoá lại từ server (âm thanh Opus stereo)",
    );
    expect(forecast).toContain("Server chỉ có CPU (libx264), chưa có GPU");
    expect(forecast).toContain("60.0/75.0 Mbit/s (đã đo)");
    expect(forecast).toContain("p50 18.4 ms, p99 52.7 ms");
  });

  it("updates per-viewer forecast as viewers join or leave and refuses false Original claims on unanalyzed or draft media", () => {
    const media = {
      path: "phim/anime.mkv",
      formatName: "matroska,webm",
      durationMs: 1_440_000,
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
        width: 1920,
        height: 1080,
        pixFmt: "yuv420p",
        hdr: "sdr",
        interlaced: false,
        bitrateBps: 10_000_000,
      },
      audio: [{ codec: "truehd", channels: 8, language: "eng" }],
      warnings: [],
    };

    const withNewAndOffline = buildPerViewerForecast({
      source: "mediaFile",
      deliveryMode: "clientPlayback",
      playoutPriority: null,
      mediaSummary: media,
      overview: baseOverview,
      viewers: [
        ...sampleViewers,
        { viewerId: "v-3", displayName: "Hoa", isHost: false, state: "inSync", online: true },
        { viewerId: "v-4", displayName: "Tuan", isHost: false, state: "inSync", online: false },
      ],
      viewerCapabilities: [
        ...sampleCapabilities,
        {
          viewerId: "v-4",
          displayName: "Tuan",
          isHost: false,
          sourceSeq: 1,
          originalSupported: true,
          methodKind: "directPlay",
          methodLabel: "Direct Play",
          reason: "Phát được bản gốc.",
          displayHdr: false,
        },
      ],
      sourceSeq: 1,
      skewSummary: null,
    });
    expect(withNewAndOffline.onlineCount).toBe(3);
    expect(withNewAndOffline.originalCount).toBe(1);
    expect(withNewAndOffline.transcodeCount).toBe(1);
    expect(withNewAndOffline.pendingCount).toBe(1);
    expect(withNewAndOffline.rows.map((r) => [r.displayName, r.outcome])).toEqual([
      ["Minh", "original"],
      ["Lan", "transcode"],
      ["Hoa", "probing"],
    ]);
    expect(withNewAndOffline.headline).toContain("1/3 Viewer phát Original (1 Viewer chưa dò xong)");
    expect(withNewAndOffline.headline).toContain("Lan: Transcode âm thanh → FLAC");

    const unanalyzed = buildPerViewerForecast({
      source: "mediaFile",
      deliveryMode: "clientPlayback",
      playoutPriority: null,
      mediaSummary: null,
      overview: baseOverview,
      viewers: sampleViewers,
      viewerCapabilities: sampleCapabilities,
      sourceSeq: 1,
      skewSummary: null,
    });
    expect(unanalyzed.originalCount).toBe(0);
    expect(unanalyzed.rows.every((r) => r.outcome === "unanalyzed")).toBe(true);
    expect(unanalyzed.headline).toContain("chưa có Media Analysis");

    const draft = buildPerViewerForecast({
      source: "mediaFile",
      deliveryMode: "clientPlayback",
      playoutPriority: null,
      mediaSummary: media,
      overview: baseOverview,
      viewers: sampleViewers,
      viewerCapabilities: [],
      isDraftPreview: true,
      skewSummary: null,
    });
    expect(draft.rows.every((r) => r.outcome === "draft")).toBe(true);
    expect(draft.headline).toContain("sẽ dò khả năng phát cho 2 Viewer khi áp dụng Source này");
  });
});
