// Cache khả năng phát của một track trong phiên (quality.md mục 10: dò theo từng Viewer, từng track; #105). Kết quả
// của `decodingInfo` không đổi trong một phiên nên cache theo khoá track; đổi máy/trình duyệt là phiên mới, không cần
// lo hết hạn. Hàm thuần, không React, để hook và test dùng chung.

import type { ContainerKind, TrackProbe } from "~/lib/playback/capability";

export type TrackKey = string;

export function trackKey(probe: Pick<TrackProbe, "kind" | "codec" | "container" | "channels" | "hdr">): TrackKey {
  return [probe.kind, probe.container, probe.codec, probe.channels ?? "", probe.hdr].join("|");
}

export function containerOf(mime: string): ContainerKind {
  if (mime.includes("matroska")) {
    return "mkv";
  }
  return mime.startsWith("video/webm") || mime.startsWith("audio/webm") ? "webm" : "mp4";
}

export type SessionCache<T> = {
  get(key: TrackKey): T | undefined;
  put(key: TrackKey, value: T): void;
  size(): number;
  clear(): void;
};

export function createSessionCache<T>(): SessionCache<T> {
  const entries = new Map<TrackKey, T>();
  return {
    get: (key) => entries.get(key),
    put: (key, value) => {
      entries.set(key, value);
    },
    size: () => entries.size,
    clear: () => entries.clear(),
  };
}
