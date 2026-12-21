import { describe, expect, it } from "vitest";

import { containerOf, createSessionCache, trackKey } from "~/lib/playback/capabilityCache";
import { trackProbe } from "~/lib/playback/capability";

describe("trackKey", () => {
  it("gộp loại, container, codec, số kênh và HDR thành một khoá", () => {
    const probe = trackProbe({ kind: "audio", codec: "ac-3", container: "mp4", channels: 6 });
    expect(trackKey(probe)).toBe("audio|mp4|ac-3|6|sdr");
  });

  it("hai track khác codec khác khoá, cùng track thì cùng khoá", () => {
    const a = trackProbe({ kind: "video", codec: "avc1.640028", container: "mp4" });
    const b = trackProbe({ kind: "video", codec: "hvc1.2.4.L120.B0", container: "mp4" });
    expect(trackKey(a)).not.toBe(trackKey(b));
    expect(trackKey(a)).toBe(trackKey({ ...a }));
  });
});

describe("containerOf", () => {
  it("nhận ra mkv, webm và mp4 từ MIME", () => {
    expect(containerOf("video/x-matroska")).toBe("mkv");
    expect(containerOf("video/webm")).toBe("webm");
    expect(containerOf("audio/webm")).toBe("webm");
    expect(containerOf("video/mp4")).toBe("mp4");
    expect(containerOf("audio/mp4")).toBe("mp4");
  });
});

describe("createSessionCache", () => {
  it("nhớ kết quả đã dò trong phiên để không dò lại", () => {
    const cache = createSessionCache<number>();
    cache.put("k", 1);
    expect(cache.get("k")).toBe(1);
    expect(cache.get("khác")).toBeUndefined();
    expect(cache.size()).toBe(1);
    cache.clear();
    expect(cache.size()).toBe(0);
  });
});
