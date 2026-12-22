import { describe, expect, it } from "vitest";

import {
  AAC_MULTICHANNEL_MAX_BITRATE_BPS,
  AAC_STEREO_MAX_BITRATE_BPS,
  chooseAudioTarget,
  decidePlaybackMethod,
  playbackMethodLabel,
  trackProbe,
  type DecodingVerdict,
  type FileCapability,
} from "~/lib/playback/capability";

const ok: DecodingVerdict = { kind: "supported", smooth: true, powerEfficient: true };
const no: DecodingVerdict = { kind: "unsupported" };

const video = trackProbe({ kind: "video", codec: "avc1.640028", container: "mp4", width: 1920, height: 1080 });
const hevcHdr10 = trackProbe({
  kind: "video",
  codec: "hvc1.2.4.L150.B0",
  container: "mkv",
  hdr: "hdr10",
  width: 3840,
  height: 2160,
});
const dolbyVision = trackProbe({
  kind: "video",
  codec: "dvh1.08.07",
  container: "mkv",
  hdr: "dolbyVision",
  width: 3840,
  height: 2160,
});
const audio = trackProbe({ kind: "audio", codec: "ac-3", container: "mp4", channels: 6 });

function file(overrides: Partial<FileCapability> = {}): FileCapability {
  return {
    container: "mp4",
    video: { probe: video, verdict: ok },
    audio: { probe: audio, verdict: ok },
    mseSupported: true,
    needsMse: false,
    displayHdr: false,
    ...overrides,
  };
}

describe("decidePlaybackMethod", () => {
  it("cho Direct Play khi hình và âm thanh đều phát được trong MP4/WebM", () => {
    expect(decidePlaybackMethod(file()).method).toEqual({ kind: "directPlay" });
    expect(decidePlaybackMethod(file({ container: "webm" })).method).toEqual({ kind: "directPlay" });
  });

  it("MKV luôn mặc định Remux → fMP4 (MSE) khi codec phát được, không dùng canPlayType để phát tĩnh", () => {
    const decision = decidePlaybackMethod(file({ container: "mkv", needsMse: false, mseSupported: true }));
    expect(decision.method).toEqual({ kind: "remux" });
    expect(decision.reason).toContain("fMP4");
  });

  it("MKV rơi sang Transcode hình nếu fMP4 đích không qua được MSE", () => {
    const decision = decidePlaybackMethod(file({ container: "mkv", mseSupported: false }));
    expect(decision.method).toEqual({ kind: "transcodeVideo", alsoAudio: false });
  });

  it("chỉ mã hoá lại âm thanh khi hình phát được", () => {
    const decision = decidePlaybackMethod(file({ audio: { probe: audio, verdict: no } }));
    expect(decision.method.kind).toBe("transcodeAudio");
    expect(decision.reason).toContain("âm thanh");
  });

  it("mã hoá lại hình khi hình không phát được", () => {
    const decision = decidePlaybackMethod(file({ video: { probe: video, verdict: no } }));
    expect(decision.method).toEqual({ kind: "transcodeVideo", alsoAudio: false });
  });

  it("mã hoá lại cả hình và âm thanh khi cả hai không phát được", () => {
    const decision = decidePlaybackMethod(
      file({ video: { probe: video, verdict: no }, audio: { probe: audio, verdict: no } }),
    );
    expect(decision.method).toEqual({ kind: "transcodeVideo", alsoAudio: true });
  });

  it("cho kết quả khác nhau trên Chrome và Edge đúng như bảng [R0] khi chỉ khác khả năng phát AC-3", () => {
    const edge = decidePlaybackMethod(file({ audio: { probe: audio, verdict: ok } }));
    const chrome = decidePlaybackMethod(file({ audio: { probe: audio, verdict: no } }));
    expect(edge.method).toEqual({ kind: "directPlay" });
    expect(chrome.method).toEqual({
      kind: "transcodeAudio",
      target: { codec: "flac", channels: 6, maxBitrateBps: null },
    });
  });

  it("không tự hạ chất lượng khi không dò được khả năng phát", () => {
    const decision = decidePlaybackMethod(
      file({ video: { probe: video, verdict: { kind: "unavailable" } }, audio: null }),
    );
    expect(decision.method).toEqual({ kind: "directPlay" });
  });

  it("coi contentType sai cú pháp là không phát được nhưng nói rõ lý do", () => {
    const decision = decidePlaybackMethod(
      file({ video: { probe: video, verdict: { kind: "invalidContentType", message: "bad mime" } } }),
    );
    expect(decision.method.kind).toBe("transcodeVideo");
    expect(decision.reason).toContain("sai cú pháp");
  });

  it("không bao giờ đọc User-Agent hay tên trình duyệt trong đường quyết định", () => {
    expect(JSON.stringify(decidePlaybackMethod(file()))).toBe(JSON.stringify(decidePlaybackMethod(file())));
    expect(Object.keys(file())).not.toContain("userAgent");
    expect(Object.keys(file())).not.toContain("canPlayStatic");
  });
});

describe("chính sách HDR trên màn hình SDR/HDR", () => {
  it("giữ nguyên HDR passthrough khi màn hình hỗ trợ HDR và trình duyệt giải mã được 10-bit HDR", () => {
    const decision = decidePlaybackMethod(
      file({ container: "mkv", video: { probe: hevcHdr10, verdict: ok }, displayHdr: true }),
    );
    expect(decision.method).toEqual({ kind: "remux" });
    expect(decision.hdr.mode).toBe("none");
    expect(decision.hdr.serverOption).toBeNull();
  });

  it("mặc định dùng Browser tone-mapping trên màn SDR khi trình duyệt giải mã được 10-bit HDR và khoá tuỳ chọn Server tone-mapping kèm lý do khi server không có GPU/bản tạo trước", () => {
    const decision = decidePlaybackMethod(
      file({ container: "mkv", video: { probe: hevcHdr10, verdict: ok }, displayHdr: false }),
      { serverHasGpu: false, hasPreEncodedSdr: false },
    );
    expect(decision.method).toEqual({ kind: "remux" });
    expect(decision.hdr.mode).toBe("browser");
    expect(decision.hdr.serverOption).toEqual({
      available: false,
      selected: false,
      lockedReason: expect.stringContaining("GPU"),
    });
  });

  it("cho phép Viewer chủ động chọn Server tone-mapping khi server có GPU hoặc bản SDR tạo trước", () => {
    const decision = decidePlaybackMethod(
      file({ container: "mkv", video: { probe: hevcHdr10, verdict: ok }, displayHdr: false }),
      { preferServerToneMap: true, serverHasGpu: true },
    );
    expect(decision.method).toEqual({ kind: "transcodeVideo", alsoAudio: false });
    expect(decision.hdr.mode).toBe("server");
    expect(decision.hdr.serverOption).toEqual({
      available: true,
      selected: true,
      lockedReason: null,
    });
  });

  it("tự rơi về Server tone-mapping khi trình duyệt không giải mã được HDR hoặc Dolby Vision", () => {
    const dvDecision = decidePlaybackMethod(
      file({ container: "mkv", video: { probe: dolbyVision, verdict: no }, displayHdr: false }),
      { serverHasGpu: true },
    );
    expect(dvDecision.method).toEqual({ kind: "transcodeVideo", alsoAudio: false });
    expect(dvDecision.hdr.mode).toBe("server");
    expect(dvDecision.hdr.reason).toContain("Dolby Vision");

    const unsupportedHdr = decidePlaybackMethod(
      file({ container: "mp4", video: { probe: { ...hevcHdr10, container: "mp4" }, verdict: no }, displayHdr: false }),
      { serverHasGpu: false, hasPreEncodedSdr: false },
    );
    expect(unsupportedHdr.method).toEqual({ kind: "transcodeVideo", alsoAudio: false });
    expect(unsupportedHdr.hdr.mode).toBe("server");
    expect(unsupportedHdr.hdr.serverOption?.lockedReason).toContain("GPU");
  });
});

describe("chooseAudioTarget", () => {
  it("giữ âm thanh gốc khi phát được", () => {
    expect(chooseAudioTarget(audio, true, true)).toEqual({ codec: "original", channels: 6, maxBitrateBps: null });
  });

  it("ưu tiên FLAC nhiều kênh cho cả nguồn lossless (TrueHD) lẫn AC-3/E-AC-3/DTS khi upload cho phép", () => {
    for (const codec of ["mlpa", "ac-3", "ec-3", "dtsc", "dtsh"]) {
      const probe = trackProbe({ kind: "audio", codec, container: "mkv", channels: 6 });
      expect(chooseAudioTarget(probe, false, true)).toEqual({ codec: "flac", channels: 6, maxBitrateBps: null });
    }
  });

  it("hạ xuống AAC nhiều kênh trần 640 kbit/s khi không bật FLAC lossless", () => {
    expect(chooseAudioTarget(audio, false, false)).toEqual({
      codec: "aac",
      channels: 6,
      maxBitrateBps: AAC_MULTICHANNEL_MAX_BITRATE_BPS,
    });
  });

  it("hạ xuống AAC stereo khi mạng yếu (lowBandwidth)", () => {
    expect(chooseAudioTarget(audio, false, true, true)).toEqual({
      codec: "aac",
      channels: 2,
      maxBitrateBps: AAC_STEREO_MAX_BITRATE_BPS,
    });
  });
});

describe("playbackMethodLabel", () => {
  it("đặt tên ngắn gọn cho từng phương án", () => {
    expect(playbackMethodLabel({ kind: "directPlay" })).toBe("Direct Play");
    expect(playbackMethodLabel({ kind: "remux" })).toBe("Remux → fMP4");
    expect(
      playbackMethodLabel({
        kind: "transcodeAudio",
        target: { codec: "aac", channels: 6, maxBitrateBps: AAC_MULTICHANNEL_MAX_BITRATE_BPS },
      }),
    ).toBe("Transcode âm thanh → AAC");
  });
});
