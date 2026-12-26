import { expect, it } from "vitest";

import type { StorageLike } from "~/lib/away/awaySettings";
import { loadAllowDegrade, saveAllowDegrade } from "~/lib/playback/degradeSettings";

it("mặc định cho tạm hạ, và nhớ khi Viewer tắt", () => {
  const values = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };

  expect(loadAllowDegrade(storage)).toBe(true);
  saveAllowDegrade(false, storage);
  expect(loadAllowDegrade(storage)).toBe(false);
});
