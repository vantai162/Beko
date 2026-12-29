import { describe, expect, it } from "vitest";

import { mergeLibrary, needsAnalysis } from "~/lib/library";
import type { MediaAnalysis } from "~/modules/library/library.types";

const analysisOf = (path: string, sizeBytes: number, modifiedAtMs: number) =>
  ({ path, sizeBytes, modifiedAtMs }) as MediaAnalysis;

describe("library", () => {
  const entries = mergeLibrary(
    {
      truncated: false,
      upload: { lockedReason: null, maxBytes: 100 },
      files: [
        { path: "/media/a.mkv", name: "a.mkv", sizeBytes: 10, modifiedAtMs: 1 },
        { path: "/media/b.mkv", name: "b.mkv", sizeBytes: 20, modifiedAtMs: 2 },
        { path: "/media/c.mkv", name: "c.mkv", sizeBytes: 30, modifiedAtMs: 3 },
      ],
    },
    [analysisOf("/media/a.mkv", 10, 1), analysisOf("/media/b.mkv", 20, 1), analysisOf("/media/da-xoa.mkv", 1, 1)],
  );

  it("chỉ hiện file còn trong thư mục, và bỏ kết quả phân tích của bản file cũ", () => {
    expect(entries.map((e) => [e.name, e.analysis !== null])).toEqual([
      ["a.mkv", true],
      ["b.mkv", false],
      ["c.mkv", false],
    ]);
  });

  it("đòi phân tích trước khi đặt Media File chưa phân tích làm Source", () => {
    expect(needsAnalysis("mediaFile", "/media/a.mkv", entries)).toBe(false);
    expect(needsAnalysis("mediaFile", "a.mkv", entries)).toBe(false);
    expect(needsAnalysis("mediaFile", "/media/b.mkv", entries)).toBe(true);
    expect(needsAnalysis("mediaFile", "go-tay.mkv", entries)).toBe(true);
    expect(needsAnalysis("mediaFile", "", entries)).toBe(false);
    expect(needsAnalysis("externalUrl", "https://example.org/a.mp4", entries)).toBe(false);
  });
});
