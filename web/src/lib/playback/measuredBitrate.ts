import { useEffect, useState } from "react";

import type { MeasuredBitrate } from "~/lib/playback/sourceAndPlaying";

// Cửa sổ đo và chu kỳ đẩy lên UI: lựa chọn UX, tránh nhảy số liên tục (AGENTS.md: state đổi vài ms để trong ref).
export const BITRATE_WINDOW_MS = 4_000;
export const BITRATE_PUBLISH_MS = 1_000;
type ResourceEntryLike = {
  name: string;
  encodedBodySize: number;
  transferSize: number;
  responseEnd: number;
};

function readResources(): readonly ResourceEntryLike[] {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
    return [];
  }
  return performance.getEntriesByType("resource") as unknown as ResourceEntryLike[];
}

// Tính bitrate trung bình từ byte tải thực tế của các resource thuộc URL phát (Media File direct hoặc segment).
export function measureBitrateFromResources(entries: readonly ResourceEntryLike[], urlMatch: string, nowMs: number) {
  let totalBytes = 0;
  let minResponseEnd = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    if (!entry.name.includes(urlMatch)) {
      continue;
    }
    const bytes = entry.encodedBodySize > 0 ? entry.encodedBodySize : entry.transferSize;
    if (bytes <= 0 || entry.responseEnd > nowMs || entry.responseEnd + BITRATE_WINDOW_MS < nowMs) {
      continue;
    }
    totalBytes += bytes;
    minResponseEnd = Math.min(minResponseEnd, entry.responseEnd);
  }
  if (totalBytes <= 0 || !Number.isFinite(minResponseEnd)) {
    return null;
  }
  const windowMs = Math.max(BITRATE_WINDOW_MS, nowMs - minResponseEnd + BITRATE_PUBLISH_MS);
  return { bps: Math.round((totalBytes * 8_000) / windowMs), bytes: totalBytes, windowMs };
}

function pathOfUrl(playbackUrl: string | null): string | null {
  if (!playbackUrl) {
    return null;
  }
  try {
    const parsed = new URL(playbackUrl, typeof window === "undefined" ? undefined : window.location.href);
    return parsed.pathname;
  } catch {
    return playbackUrl;
  }
}

export function useMeasuredBitrate(playbackUrl: string | null): MeasuredBitrate | null {
  const urlMatch = pathOfUrl(playbackUrl);
  const [sample, setSample] = useState<{ key: string | null; value: MeasuredBitrate | null }>({
    key: urlMatch,
    value: null,
  });

  useEffect(() => {
    if (urlMatch === null) {
      return undefined;
    }
    const tick = () => {
      const next = measureBitrateFromResources(readResources(), urlMatch, performance.now());
      if (next) {
        setSample({ key: urlMatch, value: next });
      }
    };
    const timer = window.setInterval(tick, BITRATE_PUBLISH_MS);
    tick();
    return () => window.clearInterval(timer);
  }, [urlMatch]);

  return sample.key === urlMatch ? sample.value : null;
}
