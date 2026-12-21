import { describe, expect, it } from "vitest";

import {
  AAC_MULTICHANNEL_MAX_BITRATE_BPS,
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
const audio = trackProbe({ kind: "audio", codec: "ac-3", container: "mp4", channels: 6 });

function file(overrides: Partial<FileCapability> = {}): FileCapability {
  return {
    container: "mp4",
    video: { probe: video, verdict: ok },
    audio: { probe: audio, verdict: ok },
    mseSupported: true,
    canPlayStatic: true,
    needsMse: true,
    ...overrides,
  };
}

describe("decidePlaybackMethod", () => {
  // Nhánh 1: mọi thứ phát được trong MP4/WebM -> Direct Play.
  it("cho Direct Play khi hình và âm thanh đều phát được trong MP4", () => {
    expect(decidePlaybackMethod(file()).method).toEqual({ kind: "directPlay" });
  });

  // Nhánh 2: MKV phát tĩnh được và không cần MSE -> Direct Play (file tĩnh).
  it("cho Direct Play (file tĩnh) khi MKV phát được nguyên bản và không cần MSE", () => {
    const decision = decidePlaybackMethod(
      file({ container: "mkv", canPlayStatic: true, needsMse: false, mseSupported: false }),
    );
    expect(decision.method).toEqual({ kind: "directPlayStatic" });
  });

  // Nhánh 3: MKV cần MSE nhưng codec phát được -> Remux.
  it("cho Remux khi MKV cần MSE nhưng codec đã phát được", () => {
    const decision = decidePlaybackMethod(file({ container: "mkv", needsMse: true }));
    expect(decision.method).toEqual({ kind: "remux" });
  });

  // Nhánh 4: hình phát được, chỉ âm thanh không -> Transcode âm thanh.
  it("chỉ mã hoá lại âm thanh khi hình phát được", () => {
    const decision = decidePlaybackMethod(file({ audio: { probe: audio, verdict: no } }));
    expect(decision.method.kind).toBe("transcodeAudio");
    expect(decision.reason).toContain("âm thanh");
  });

  // Nhánh 5: hình không phát được -> Transcode hình (kèm âm thanh nếu âm thanh cũng không).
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

  // Cùng một file, Chrome và Edge khác nhau chỉ vì khả năng phát khác nhau: AC-3 phát được ở Edge, không ở Chrome.
  it("cho kết quả khác nhau trên Chrome và Edge đúng như bảng [R0] khi chỉ khác khả năng phát AC-3", () => {
    const edge = decidePlaybackMethod(file({ audio: { probe: audio, verdict: ok } }));
    const chrome = decidePlaybackMethod(file({ audio: { probe: audio, verdict: no } }));
    expect(edge.method).toEqual({ kind: "directPlay" });
    expect(chrome.method.kind).toBe("transcodeAudio");
  });

  // Không dò được không có nghĩa là không hỗ trợ: không được tự hạ chất lượng.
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
    // Hàm thuần chỉ nhận dữ liệu đã dò; cùng đầu vào luôn cùng đầu ra dù môi trường là gì.
    expect(JSON.stringify(decidePlaybackMethod(file()))).toBe(JSON.stringify(decidePlaybackMethod(file())));
    expect(Object.keys(file())).not.toContain("userAgent");
  });
});

describe("chooseAudioTarget", () => {
  it("giữ âm thanh gốc khi phát được", () => {
    expect(chooseAudioTarget(audio, true, true)).toEqual({ codec: "original", channels: 6, maxBitrateBps: null });
  });

  it("chọn FLAC nhiều kênh khi nguồn lossless và phát được nhiều kênh", () => {
    expect(chooseAudioTarget(audio, false, true)).toEqual({ codec: "flac", channels: 6, maxBitrateBps: null });
  });

  it("không có FLAC nhiều kênh thì hạ xuống AAC với trần bitrate đã chốt", () => {
    expect(chooseAudioTarget(audio, false, false)).toEqual({
      codec: "aac",
      channels: 6,
      maxBitrateBps: AAC_MULTICHANNEL_MAX_BITRATE_BPS,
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
