import { describe, expect, it } from "vitest";
import { trackProbe, type PlaybackMethod } from "~/lib/playback/capability";
import { playbackRequestFor, type PlayedTrack } from "~/lib/playback/playbackRequest";

const track = (
  kind: "video" | "audio",
  codec: string,
  method: PlaybackMethod,
  channels: number | null = null,
): PlayedTrack => ({
  probe: trackProbe({ kind, codec, container: "mkv", channels }),
  method,
});
const direct = { kind: "directPlay" } as const;
const remux = { kind: "remux" } as const;
const flac: PlaybackMethod = { kind: "transcodeAudio", target: { codec: "flac", channels: 6 } } as PlaybackMethod;

describe("yêu cầu phát của cả file", () => {
  it("mọi track phát thẳng được và mốc bắt đầu từ 0 thì Direct Play", () => {
    const request = playbackRequestFor(
      { startTimeMs: 0 },
      track("video", "avc1.640028", direct),
      track("audio", "mp4a.40.2", direct, 8),
    );
    expect(request).toMatchObject({ method: "directPlay", audioCodec: "copy" });
  });

  it("một track cần đổi container là cả file phát bằng MSE", () => {
    const request = playbackRequestFor({ startTimeMs: 0 }, track("video", "avc1.640028", remux), null);
    expect(request).toMatchObject({ method: "remux", audioMime: "" });
    expect(request.videoMime).toContain("video/mp4");
  });

  it("mốc lệch thì Remux, và AAC 7.1 thành FLAC vì Chrome từ chối qua MSE", () => {
    const video = track("video", "avc1.640028", direct);
    expect(playbackRequestFor({ startTimeMs: 83 }, video, track("audio", "mp4a.40.2", direct, 2)).method).toBe("remux");
    expect(playbackRequestFor({ startTimeMs: 83 }, video, track("audio", "mp4a.40.2", direct, 8))).toMatchObject({
      method: "transcodeAudio",
      audioCodec: "flac",
      audioMime: 'audio/mp4; codecs="flac"',
    });
  });

  it("DTS dùng codec đích đã chọn cho Viewer; hình phải mã hoá lại thì báo Transcode hình", () => {
    const dts = track("audio", "dts", flac, 6);
    expect(playbackRequestFor({ startTimeMs: 0 }, track("video", "avc1.640028", remux), dts)).toMatchObject({
      method: "transcodeAudio",
      audioCodec: "flac",
    });
    const video = track("video", "avc1.640028", { kind: "transcodeVideo" } as PlaybackMethod);
    expect(playbackRequestFor({ startTimeMs: 0 }, video, dts).method).toBe("transcodeVideo");
  });
});
