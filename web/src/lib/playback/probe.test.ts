import { describe, expect, it } from "vitest";

import { decidePlaybackMethod, trackProbe } from "~/lib/playback/capability";
import { probeFile, probeTrack, trackMime, type CapabilitySource } from "~/lib/playback/probe";

const video = trackProbe({ kind: "video", codec: "avc1.640028", container: "mp4", width: 1920, height: 1080 });
const audio = trackProbe({ kind: "audio", codec: "ac-3", container: "mp4", channels: 6 });

function source(overrides: Partial<CapabilitySource> = {}): CapabilitySource {
  return {
    decodingInfo: async () => ({ supported: true, smooth: true, powerEfficient: true, keySystemAccess: null }),
    isTypeSupported: () => true,
    canPlayType: () => "probably",
    ...overrides,
  };
}

describe("probeTrack", () => {
  it("ghép MIME đúng container và codec cho hình và âm thanh", () => {
    expect(trackMime(video)).toBe('video/mp4; codecs="avc1.640028"');
    expect(trackMime(audio)).toBe('audio/mp4; codecs="ac-3"');
    expect(trackMime({ ...video, container: "mkv" })).toBe('video/x-matroska; codecs="avc1.640028"');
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
    const capability = await probeTrack(video, source({ decodingInfo: () => new Promise(() => {}) }), 20);
    expect(capability.verdict).toEqual({ kind: "unavailable" });
  });

  it("làm fallback khi thiếu mediaCapabilities thay vì làm vỡ UI", async () => {
    const capability = await probeTrack(video, source({ decodingInfo: undefined }));
    expect(capability.verdict).toEqual({ kind: "unavailable" });
  });
});

describe("probeFile", () => {
  it("dò MSE trên fMP4 đích khi nguồn là MKV, vì MKV không qua MSE trực tiếp", async () => {
    const probed: string[] = [];
    const file = await probeFile(
      { container: "mkv", video, audio, needsMse: true },
      source({
        isTypeSupported: (mime) => {
          probed.push(mime);
          return true;
        },
        canPlayType: () => "probably",
      }),
    );
    expect(probed).toEqual(['video/mp4; codecs="avc1.640028"']);
    expect(file.mseSupported).toBe(true);
    expect(decidePlaybackMethod(file).method).toEqual({ kind: "remux" });
  });

  it("mã hoá lại khi cả fMP4 đích cũng không qua MSE", async () => {
    const file = await probeFile(
      { container: "mkv", video, audio, needsMse: true },
      source({ isTypeSupported: () => false, canPlayType: () => "" }),
    );
    expect(decidePlaybackMethod(file).method.kind).toBe("transcodeVideo");
  });

  it("canPlayType rỗng nghĩa là không phát tĩnh được", async () => {
    const file = await probeFile(
      { container: "mkv", video, audio, needsMse: false },
      source({ isTypeSupported: () => false, canPlayType: () => "" }),
    );
    expect(file.canPlayStatic).toBe(false);
  });

  it("dò được track âm thanh null khi file không có âm thanh", async () => {
    const file = await probeFile({ container: "mp4", video, audio: null, needsMse: false }, source());
    expect(file.audio).toBeNull();
    expect(decidePlaybackMethod(file).method).toEqual({ kind: "directPlay" });
  });
});
