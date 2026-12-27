import { expect, it } from "vitest";

import { loadVolume, saveVolume, VOLUME_STORAGE_KEY } from "~/lib/playback/volume";

it("nhớ âm lượng, kể cả khi tắt tiếng, và về mức to nhất khi giá trị lưu hỏng", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };

  expect(loadVolume(storage)).toBe(1);
  saveVolume(0, storage);
  expect(loadVolume(storage)).toBe(0);
  for (const broken of ["abc", "7", "-1"]) {
    values.set(VOLUME_STORAGE_KEY, broken);
    expect(loadVolume(storage)).toBe(1);
  }
});
