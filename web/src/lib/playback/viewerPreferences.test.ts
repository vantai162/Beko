import { describe, expect, it } from "vitest";

import {
  chooseTrackIndexByLanguage,
  DEFAULT_VIEWER_PREFERENCES,
  formatLanguagePriority,
  loadViewerPreferences,
  prependLanguagePriority,
  saveViewerPreferences,
  VIEWER_PREFERENCES_STORAGE_KEY,
} from "~/lib/playback/viewerPreferences";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

describe("viewerPreferences", () => {
  it("mặc định không ép chất lượng và không bật phụ đề", () => {
    expect(loadViewerPreferences(memoryStorage())).toEqual(DEFAULT_VIEWER_PREFERENCES);
  });

  it("nhớ lựa chọn chất lượng và ưu tiên ngôn ngữ trong trình duyệt", () => {
    const storage = memoryStorage();
    const saved = {
      quality: { kind: "variant" as const, height: 720, maxFps: 24 },
      audioLanguages: ["jpn", "eng"],
      subtitleLanguages: ["vie", "eng"],
      subtitleEnabled: true,
    };
    saveViewerPreferences(saved, storage);
    expect(storage.getItem(VIEWER_PREFERENCES_STORAGE_KEY)).toContain("720");
    expect(loadViewerPreferences(storage)).toEqual(saved);
  });

  it("bỏ qua dữ liệu hỏng thay vì làm hỏng lựa chọn của Viewer", () => {
    const storage = memoryStorage();
    storage.setItem(VIEWER_PREFERENCES_STORAGE_KEY, "{không phải JSON");
    expect(loadViewerPreferences(storage)).toEqual(DEFAULT_VIEWER_PREFERENCES);
    storage.setItem(
      VIEWER_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ quality: { kind: "variant", height: -1 }, audioLanguages: [123, "eng"] }),
    );
    expect(loadViewerPreferences(storage)).toEqual({ ...DEFAULT_VIEWER_PREFERENCES, audioLanguages: ["eng"] });
  });

  it("chọn track đúng ngôn ngữ ưu tiên, rơi về track đầu khi file không có", () => {
    const tracks = [{ language: "eng" }, { language: "jpn" }, { language: "vie" }];
    expect(chooseTrackIndexByLanguage(tracks, ["vie", "eng"])).toBe(2);
    expect(chooseTrackIndexByLanguage(tracks, ["fra"])).toBe(0);
    expect(chooseTrackIndexByLanguage([], ["vie"])).toBe(-1);
  });

  it("đưa ngôn ngữ vừa chọn lên đầu danh sách ưu tiên", () => {
    expect(prependLanguagePriority(["eng", "vie"], "VIE")).toEqual(["vie", "eng"]);
    expect(formatLanguagePriority(["vie", "eng"])).toBe("vie, eng");
    expect(formatLanguagePriority([])).toContain("mặc định");
  });
});
