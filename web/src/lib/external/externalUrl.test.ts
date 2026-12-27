import { describe, expect, it } from "vitest";

import {
  failureForApiLoadError,
  failureForDirectVideoError,
  failureFromYouTubeError,
  formatExternalUrlSelectionHint,
  parseExternalUrlTarget,
} from "~/lib/external/externalUrl";

describe("externalUrl", () => {
  it("parses empty, invalid, YouTube, and direct HTTP(S) video targets cleanly", () => {
    expect(parseExternalUrlTarget(null)).toEqual({ kind: "empty" });
    expect(parseExternalUrlTarget("   ")).toEqual({ kind: "empty" });

    expect(parseExternalUrlTarget("not a url").kind).toBe("invalid");
    expect(parseExternalUrlTarget("javascript:alert(1)").kind).toBe("invalid");
    expect(parseExternalUrlTarget("ftp://example.com/video.mp4").kind).toBe("invalid");

    expect(parseExternalUrlTarget("  https://www.youtube.com/watch?v=M7lc1UVf-VE&t=30s  ")).toEqual({
      kind: "youtube",
      url: "https://www.youtube.com/watch?v=M7lc1UVf-VE&t=30s",
      videoId: "M7lc1UVf-VE",
    });
    expect(parseExternalUrlTarget("https://youtu.be/dQw4w9WgXcQ")).toEqual({
      kind: "youtube",
      url: "https://youtu.be/dQw4w9WgXcQ",
      videoId: "dQw4w9WgXcQ",
    });

    expect(parseExternalUrlTarget("https://cdn.example.com/sample.mp4")).toEqual({
      kind: "directVideo",
      url: "https://cdn.example.com/sample.mp4",
    });
  });

  it("formats Host preview hints and suggests Virtual Browser on embed-blocked or referer failures", () => {
    expect(formatExternalUrlSelectionHint(parseExternalUrlTarget("https://youtu.be/M7lc1UVf-VE")).status).toBe(
      "success",
    );
    expect(formatExternalUrlSelectionHint(parseExternalUrlTarget("javascript:void(0)")).status).toBe("error");

    const blocked150 = failureFromYouTubeError(150);
    expect(blocked150.kind).toBe("embedBlocked");
    expect(blocked150.suggestVirtualBrowser).toBe(true);
    expect(blocked150.message).toContain("Virtual Browser");

    const missingRef153 = failureFromYouTubeError(153);
    expect(missingRef153.kind).toBe("missingReferer");
    expect(missingRef153.suggestVirtualBrowser).toBe(true);

    const notFound100 = failureFromYouTubeError(100);
    expect(notFound100.kind).toBe("notFoundOrRemoved");
    expect(notFound100.suggestVirtualBrowser).toBe(false);

    expect(failureForApiLoadError().suggestVirtualBrowser).toBe(true);
    expect(failureForDirectVideoError(null).suggestVirtualBrowser).toBe(true);
  });
});
