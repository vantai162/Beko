import { safeLocalStorage, type StorageLike } from "~/lib/away/awaySettings";
import type { PlaybackChoice } from "~/lib/playback/playbackRequest";

// quality.md mục 28: Viewer Settings nhớ theo trình duyệt, không lưu ở server, Host không ghi đè được.
export const VIEWER_PREFERENCES_STORAGE_KEY = "beko:viewer-settings:preferences:v1";

export type ViewerPreferences = {
  // Chất lượng của riêng Viewer; null là Tự động (không ép mức). Host/Instance Ceiling vẫn giới hạn mức có sẵn.
  quality: PlaybackChoice | null;
  // Ưu tiên ngôn ngữ cho track âm thanh và phụ đề (mã ISO 639-2/3, ví dụ "vie", "eng", "jpn").
  audioLanguages: string[];
  subtitleLanguages: string[];
  // null: phụ đề tắt; chuỗi mã ngôn ngữ: bật và tìm đúng ngôn ngữ đó trước.
  subtitleEnabled: boolean;
};

export const DEFAULT_VIEWER_PREFERENCES: ViewerPreferences = {
  quality: null,
  audioLanguages: [],
  subtitleLanguages: [],
  subtitleEnabled: false,
};

const MAX_LANGUAGES = 5;

function normalizeLanguages(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const code = item.trim().toLowerCase();
    if (!/^[a-z]{2,3}$/.test(code) || seen.has(code)) {
      continue;
    }
    seen.add(code);
    result.push(code);
    if (result.length === MAX_LANGUAGES) {
      break;
    }
  }
  return result;
}

function parseChoice(value: unknown): PlaybackChoice | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const raw = value as Record<string, unknown>;
  if (raw.kind === "auto") {
    return { kind: "auto" };
  }
  if (raw.kind === "audioOnly") {
    return { kind: "audioOnly" };
  }
  if (raw.kind === "variant") {
    const height = Number(raw.height);
    const maxFps = Number(raw.maxFps);
    if (Number.isFinite(height) && height > 0 && Number.isFinite(maxFps) && maxFps > 0) {
      return { kind: "variant", height, maxFps };
    }
  }
  return null;
}

export function loadViewerPreferences(storage: StorageLike | null = safeLocalStorage()): ViewerPreferences {
  try {
    const raw = storage?.getItem(VIEWER_PREFERENCES_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_VIEWER_PREFERENCES };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_VIEWER_PREFERENCES };
    }
    const obj = parsed as Record<string, unknown>;
    return {
      quality: parseChoice(obj.quality),
      audioLanguages: normalizeLanguages(obj.audioLanguages),
      subtitleLanguages: normalizeLanguages(obj.subtitleLanguages),
      subtitleEnabled: obj.subtitleEnabled === true,
    };
  } catch {
    return { ...DEFAULT_VIEWER_PREFERENCES };
  }
}

export function saveViewerPreferences(
  preferences: ViewerPreferences,
  storage: StorageLike | null = safeLocalStorage(),
): void {
  try {
    storage?.setItem(VIEWER_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Hết quota hay cửa sổ ẩn danh: lựa chọn chỉ giữ trong lượt này.
  }
}

export type LanguageTrack = { language: string };

// Ưu tiên ngôn ngữ theo thứ tự Viewer đã lưu; không có trong file thì rơi về track đầu tiên (mặc định của file).
export function chooseTrackIndexByLanguage<T extends LanguageTrack>(
  tracks: readonly T[],
  priority: readonly string[],
): number {
  if (tracks.length === 0) {
    return -1;
  }
  for (const language of priority) {
    const index = tracks.findIndex(
      (t) => typeof t.language === "string" && t.language.trim().toLowerCase() === language,
    );
    if (index >= 0) {
      return index;
    }
  }
  return 0;
}

// Ghép danh sách ưu tiên mới vào đầu, bỏ trùng, tối đa MAX_LANGUAGES.
export function prependLanguagePriority(priority: readonly string[], language: string): string[] {
  const code = language.trim().toLowerCase();
  if (!/^[a-z]{2,3}$/.test(code)) {
    return [...priority];
  }
  return [code, ...priority.filter((item) => item !== code)].slice(0, MAX_LANGUAGES);
}

export function formatLanguagePriority(priority: readonly string[]): string {
  return priority.length > 0 ? priority.join(", ") : "Chưa đặt (dùng ngôn ngữ mặc định của file)";
}
