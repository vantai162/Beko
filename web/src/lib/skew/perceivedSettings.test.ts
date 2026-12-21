import { describe, expect, it } from "vitest";

import { clampManualOffset } from "~/lib/skew/perceived";
import {
  loadPerceivedSettings,
  PERCEIVED_STORAGE_KEY,
  savePerceivedSettings,
  type StorageLike,
} from "~/lib/skew/perceivedSettings";

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("perceived settings", () => {
  it("lưu và đọc lệch thủ công theo trình duyệt", () => {
    const storage = memoryStorage();
    savePerceivedSettings({ manualOffsetMs: 120 }, storage);
    expect(storage.data.get(PERCEIVED_STORAGE_KEY)).toBe('{"manualOffsetMs":120}');
    expect(loadPerceivedSettings(storage)).toEqual({ manualOffsetMs: 120 });
  });

  it("rơi về 0 khi dữ liệu hỏng hoặc nằm ngoài khoảng", () => {
    const storage = memoryStorage();
    storage.setItem(PERCEIVED_STORAGE_KEY, "{not json");
    expect(loadPerceivedSettings(storage)).toEqual({ manualOffsetMs: 0 });
    storage.setItem(PERCEIVED_STORAGE_KEY, '{"manualOffsetMs":9999}');
    expect(clampManualOffset(loadPerceivedSettings(storage).manualOffsetMs)).toBe(500);
  });

  it("không lưu được thì vẫn trả về mặc định", () => {
    expect(loadPerceivedSettings(null)).toEqual({ manualOffsetMs: 0 });
    expect(() => savePerceivedSettings({ manualOffsetMs: 50 }, null)).not.toThrow();
  });
});
