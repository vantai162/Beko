import { describe, expect, it } from "vitest";

import type { RoomSourceSpec } from "~/lib/contracts";
import {
  buildSourceAndPlayingModel,
  formatBitrateMbps,
  type SourceAndPlayingInput,
} from "~/lib/playback/sourceAndPlaying";

const sourceSpec: RoomSourceSpec = {
  source: "mediaFile",
  deliveryMode: "clientPlayback",
  playoutPriority: "synchronized",
  target: "film.mkv",
  media: {
    path: "film.mkv",
    formatName: "matroska,webm",
    durationMs: 600_000,
    fps: {
      trueFps: 23.976,
      claimedFps: 24,
      kind: "variable",
      tier: "standard",
      fieldOrder: "progressive",
      framesAnalyzed: 100,
      telecineFrames: 0,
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
    audio: [{ codec: "truehd", channels: 8, language: "eng" }],
    warnings: [],
  },
};

function input(overrides: Partial<SourceAndPlayingInput> = {}): SourceAndPlayingInput {
  return {
    sourceSpec,
    sourceSeq: 1,
    playing: null,
    videoDims: null,
    reasons: [],
    ...overrides,
  };
}

describe("buildSourceAndPlayingModel", () => {
  it("giữ nguyên bản gốc khi không đổi mức và chưa có mẫu bitrate", () => {
    const model = buildSourceAndPlayingModel(
      input({
        playing: {
          method: "directPlay",
          step: null,
          options: [],
          chosen: true,
          degradedFrom: null,
          reason: null,
          measuredBitrate: null,
        },
        videoDims: { width: 3840, height: 2160 },
      }),
    );
    expect(model.hasDifference).toBe(false);
    expect(model.rows.find((r) => r.label === "Độ phân giải")?.playing).toBe("2160p");
    expect(model.rows.find((r) => r.label === "HDR")?.playing).toBe("HDR10");
  });

  it("nêu rõ lý do khi bị tạm hạ từ 2160p xuống 720p", () => {
    const model = buildSourceAndPlayingModel(
      input({
        playing: {
          method: "transcodeVideo",
          step: { height: 720, maxFps: 24 },
          options: [{ height: 720, maxFps: 24, label: "720p", available: true, running: false, lockedReason: null }],
          chosen: false,
          degradedFrom: "2160p",
          reason: "Bị tạm hạ vì tải server.",
          measuredBitrate: { bps: 2_400_000, bytes: 300_000, windowMs: 1000 },
        },
        videoDims: { width: 1280, height: 720 },
      }),
    );
    expect(model.hasDifference).toBe(true);
    const resolution = model.rows.find((r) => r.label === "Độ phân giải");
    expect(resolution?.source).toBe("2160p");
    expect(resolution?.playing).toBe("720p");
    expect(resolution?.reason).toBe("Bị tạm hạ vì tải server.");
    expect(model.rows.find((r) => r.label === "HDR")?.reason).toBeTruthy();
    expect(model.rows.find((r) => r.label === "Bitrate")?.playing).toContain("2.40 Mbit/s (đo được)");
  });

  it("hiện lý do từ capability khi không giữ được codec gốc", () => {
    const model = buildSourceAndPlayingModel(
      input({
        playing: {
          method: "transcodeVideo",
          step: null,
          options: [],
          chosen: false,
          degradedFrom: null,
          reason: null,
          measuredBitrate: null,
        },
        reasons: ["Hình HEVC 10-bit không giải mã được trên máy này, phải mã hoá lại."],
      }),
    );
    expect(model.rows.find((r) => r.label === "Codec hình")?.changed).toBe(true);
    expect(model.rows.find((r) => r.label === "Codec hình")?.reason).toContain("HEVC");
  });

  it("không dựng bảng cho nguồn ngoài", () => {
    const model = buildSourceAndPlayingModel(input({ sourceSpec: { ...sourceSpec, source: "externalUrl" } }));
    expect(model.rows).toEqual([]);
    expect(model.summary).toContain("bên thứ ba");
  });

  it("định dạng bitrate đo được", () => {
    expect(formatBitrateMbps(0)).toBeNull();
    expect(formatBitrateMbps(null)).toBeNull();
    expect(formatBitrateMbps(1_500_000)).toBe("1.50 Mbit/s");
  });
});
