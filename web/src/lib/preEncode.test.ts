import { describe, expect, it } from "vitest";

import { formatPreEncodeSize, formatPreEncodeTime, isPreEncodeFinished } from "~/lib/preEncode";

describe("formatPreEncodeSize", () => {
  it("hiện GB với hai chữ số khi từ 1 GB, còn lại hiện MB", () => {
    expect(formatPreEncodeSize(730_000_000)).toBe("730 MB");
    expect(formatPreEncodeSize(1_620_000_000)).toBe("1.62 GB");
    expect(formatPreEncodeSize(120_000_000)).toBe("120 MB");
  });
});

describe("formatPreEncodeTime", () => {
  it("dưới một phút hiện giây, từ một phút hiện phút", () => {
    expect(formatPreEncodeTime(45_000)).toBe("45 giây");
    expect(formatPreEncodeTime(540_000)).toBe("9.0 phút");
  });

  it("không bao giờ hiện 0 giây cho việc có thật", () => {
    expect(formatPreEncodeTime(10)).toBe("1 giây");
  });
});

describe("isPreEncodeFinished", () => {
  it("chỉ done, failed, cancelled là kết thúc", () => {
    expect(isPreEncodeFinished("done")).toBe(true);
    expect(isPreEncodeFinished("failed")).toBe(true);
    expect(isPreEncodeFinished("cancelled")).toBe(true);
    expect(isPreEncodeFinished("queued")).toBe(false);
    expect(isPreEncodeFinished("running")).toBe(false);
  });
});
