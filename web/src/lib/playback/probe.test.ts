import { describe, expect, it } from "vitest";

import { decidePlaybackMethod, trackProbe } from "~/lib/playback/capability";
import { detectDisplayHdr, probeFile, probeTrack, trackMime, type CapabilitySource } from "~/lib/playback/probe";

const video = trackProbe({ kind: "video", codec: "avc1.640028", container: "mp4", width: 1920, height: 1080 });
const audio = trackProbe({ kind: "audio", codec: "ac-3", container: "mp4", channels: 6 });

function source(overrides: Partial<CapabilitySource> = {}): CapabilitySource {
  return {
    decodingInfo: async () => ({ supported: true, smooth: true, powerEfficient: true, keySystemAccess: null }),
    isTypeSupported: () => true,
    matchMedia: () => ({ matches: false }),
    ...overrides,
  };
}

describe("probeTrack", () => {
  it("ghép MIME đúng container và codec cho hình và âm thanh", () => {
    expect(trackMime(video)).toBe('video/mp4; codecs="avc1.640028"');
    expect(trackMime(audio)).toBe('audio/mp4; codecs="ac-3"');
    expect(trackMime({ ...video, container: "mkv" })).toBe('video/x-matroska; codecs="avc1.640028"');
  });

  it("bổ sung tham số màu (primaries/transfer/matrix) cho chuỗi codec AV1 và VP9 HDR", () => {
    const av1Hdr10 = trackProbe({ kind: "video", codec: "av01.0.09M.10", container: "mp4", hdr: "hdr10" });
    const av1Hlg = trackProbe({ kind: "video", codec: "av01.0.09M.10", container: "mp4", hdr: "hlg" });
    const vp9Hdr10 = trackProbe({ kind: "video", codec: "vp09.02.10.10", container: "mp4", hdr: "hdr10" });
    const vp9Hlg = trackProbe({ kind: "video", codec: "vp09.02.10.10", container: "mp4", hdr: "hlg" });

    expect(trackMime(av1Hdr10)).toBe('video/mp4; codecs="av01.0.09M.10.0.110.09.16.09.0"');
    expect(trackMime(av1Hlg)).toBe('video/mp4; codecs="av01.0.09M.10.0.110.09.18.09.0"');
    expect(trackMime(vp9Hdr10)).toBe('video/mp4; codecs="vp09.02.10.10.01.09.16.09.00"');
    expect(trackMime(vp9Hlg)).toBe('video/mp4; codecs="vp09.02.10.10.01.09.18.09.00"');
  });

  it("truyền transferFunction và colorGamut cùng type: media-source khi dò HDR qua MSE", async () => {
    const configs: MediaDecodingConfiguration[] = [];
    const av1Hdr10 = trackProbe({
      kind: "video",
      codec: "av01.0.09M.10",
      container: "mkv",
      hdr: "hdr10",
      width: 3840,
      height: 2160,
    });
    await probeTrack(
      av1Hdr10,
      source({
        decodingInfo: async (config) => {
          configs.push(config);
          return { supported: true, smooth: true, powerEfficient: true, keySystemAccess: null };
        },
      }),
      { decodingType: "media-source" },
    );
    expect(configs).toHaveLength(1);
    expect(configs[0]!.type).toBe("media-source");
    expect(configs[0]!.video?.contentType).toBe('video/mp4; codecs="av01.0.09M.10.0.110.09.16.09.0"');
    expect(configs[0]!.video?.transferFunction).toBe("pq");
    expect(configs[0]!.video?.colorGamut).toBe("rec2020");
  });

  it("đọc kết quả từ decodingInfo", async () => {
    const capability = await probeTrack(video, source());
    expect(capability.verdict).toEqual({ kind: "supported", smooth: true, powerEfficient: true });
  });

  it("phân biệt 'không hỗ trợ' với TypeError vì contentType sai cú pháp", async () => {
    const unsupported = await probeTrack(
      video,
      source({
        decodingInfo: async () => ({ supported: false, smooth: false, powerEfficient: false, keySystemAccess: null }),
      }),
    );
    const invalid = await probeTrack(
      video,
      source({
        decodingInfo: async () => {
          throw new TypeError("contentType sai");
        },
      }),
    );
    expect(unsupported.verdict).toEqual({ kind: "unsupported" });
    expect(invalid.verdict).toEqual({ kind: "invalidContentType", message: "contentType sai" });
  });

  it("không treo khi decodingInfo không bao giờ trả về", async () => {
    const capability = await probeTrack(video, source({ decodingInfo: () => new Promise(() => {}) }), {
      timeoutMs: 20,
    });
    expect(capability.verdict).toEqual({ kind: "unavailable" });
  });

  it("làm fallback khi thiếu mediaCapabilities thay vì làm vỡ UI", async () => {
    const capability = await probeTrack(video, source({ decodingInfo: undefined }));
    expect(capability.verdict).toEqual({ kind: "unavailable" });
  });
});

describe("detectDisplayHdr", () => {
  it("dò màn hình HDR bằng matchMedia('(dynamic-range: high)')", () => {
    const queries: string[] = [];
    const hdr = detectDisplayHdr(
      source({
        matchMedia: (query) => {
          queries.push(query);
          return { matches: true };
        },
      }),
    );
    expect(queries).toEqual(["(dynamic-range: high)"]);
    expect(hdr).toBe(true);
    expect(detectDisplayHdr(source({ matchMedia: () => ({ matches: false }) }))).toBe(false);
    expect(detectDisplayHdr(source({ matchMedia: undefined }))).toBeNull();
  });
});

describe("probeFile", () => {
  it("dùng type: media-source và fMP4 đích khi nguồn là MKV, không gọi canPlayType", async () => {
    const probedMse: string[] = [];
    const decodingTypes: string[] = [];
    const file = await probeFile(
      {
        container: "mkv",
        video: { ...video, container: "mkv" },
        audio: { ...audio, container: "mkv" },
        needsMse: false,
      },
      source({
        decodingInfo: async (config) => {
          decodingTypes.push(config.type);
          return { supported: true, smooth: true, powerEfficient: true, keySystemAccess: null };
        },
        isTypeSupported: (mime) => {
          probedMse.push(mime);
          return true;
        },
      }),
    );
    expect(probedMse).toEqual(['video/mp4; codecs="avc1.640028"']);
    expect(decodingTypes).toEqual(["media-source", "media-source"]);
    expect(file.mseSupported).toBe(true);
    expect(decidePlaybackMethod(file).method).toEqual({ kind: "remux" });
  });

  it("dùng type: file cho Direct Play tĩnh MP4/WebM khi needsMse = false và type: media-source khi needsMse = true", async () => {
    const staticTypes: string[] = [];
    await probeFile(
      { container: "mp4", video, audio: null, needsMse: false },
      source({
        decodingInfo: async (config) => {
          staticTypes.push(config.type);
          return { supported: true, smooth: true, powerEfficient: true, keySystemAccess: null };
        },
      }),
    );
    expect(staticTypes).toEqual(["file"]);

    const mseTypes: string[] = [];
    await probeFile(
      { container: "mp4", video, audio: null, needsMse: true },
      source({
        decodingInfo: async (config) => {
          mseTypes.push(config.type);
          return { supported: true, smooth: true, powerEfficient: true, keySystemAccess: null };
        },
      }),
    );
    expect(mseTypes).toEqual(["media-source"]);
  });

  it("mã hoá lại khi cả fMP4 đích của MKV cũng không qua MSE", async () => {
    const file = await probeFile(
      { container: "mkv", video: { ...video, container: "mkv" }, audio, needsMse: true },
      source({ isTypeSupported: () => false }),
    );
    expect(decidePlaybackMethod(file).method.kind).toBe("transcodeVideo");
  });

  it("dò được track âm thanh null và trạng thái màn hình HDR", async () => {
    const file = await probeFile(
      { container: "mp4", video, audio: null, needsMse: false },
      source({ matchMedia: () => ({ matches: true }) }),
    );
    expect(file.audio).toBeNull();
    expect(file.displayHdr).toBe(true);
    expect(decidePlaybackMethod(file).method).toEqual({ kind: "directPlay" });
  });
});
