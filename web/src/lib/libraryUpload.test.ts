import { describe, expect, it } from "vitest";

import { currentUpload, remainingUploadMs, uploadProblem, type UploadItem } from "~/lib/libraryUpload";

const item = (id: number, status: UploadItem["status"]): UploadItem => ({
  id,
  file: new File(["x"], `${id}.mp4`),
  status,
  error: null,
});

describe("libraryUpload", () => {
  it("chặn trước file không phải video, file trống, file quá chỗ còn lại và file trùng tên", () => {
    const taken = new Set(["a.mp4"]);
    expect(uploadProblem({ name: "Phim.MKV", size: 1 }, taken, 100)).toBeNull();
    expect(uploadProblem({ name: "phim.srt", size: 1 }, taken, 100)).toContain("Không phải file video");
    expect(uploadProblem({ name: "b.mp4", size: 0 }, taken, 100)).toBe("File trống.");
    expect(uploadProblem({ name: "b.mp4", size: 101 }, taken, 100)).toContain("chỉ còn nhận được");
    expect(uploadProblem({ name: "a.mp4", size: 1 }, taken, 100)).toContain("trùng tên");
  });

  it("tải lần lượt theo thứ tự chọn, bỏ qua file đã xong, lỗi hoặc huỷ", () => {
    expect(currentUpload([item(1, "done"), item(2, "failed"), item(3, "cancelled"), item(4, "waiting")])?.id).toBe(4);
    expect(currentUpload([item(1, "done")])).toBeNull();
  });

  it("ước tính thời gian còn lại theo tốc độ trung bình, và không đoán khi chưa gửi được gì", () => {
    expect(remainingUploadMs({ id: 1, loadedBytes: 25, elapsedMs: 1_000 }, 100)).toBe(3_000);
    expect(remainingUploadMs({ id: 1, loadedBytes: 0, elapsedMs: 1_000 }, 100)).toBeNull();
  });
});
