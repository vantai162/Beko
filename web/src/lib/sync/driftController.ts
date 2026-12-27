// Vòng Drift Correction của một Viewer Client Playback (#9): mỗi frame đo lệch so với Room và quyết định nhích rate hay
// seek (client-playback-sync.md); mỗi tick tính vùng In sync / Correcting / Lagging (sync-zones.md). Không đụng tới
// video: hook làm theo quyết định.

import type { Anchor, SyncPolicy } from "~/lib/contracts";
import { playheadErrorMs } from "~/lib/sync/anchor";
import {
  DEFAULT_DRIFT_CORRECTION,
  DRIFT_ERROR_WINDOW_MS,
  INITIAL_SEEK_LEAD_MS,
  decideCorrection,
  median,
  nextSeekLeadMs,
  type Correction,
  type DriftCorrectionConfig,
} from "~/lib/sync/driftCorrection";
import { initialZoneState, nextZoneState, startRecovery, type SyncZone, type ZoneThresholds } from "~/lib/sync/zones";

// Drift Correction chạy ở mọi Sync Policy trừ Free (sync-policy.md mục 1, 3).
export function driftCorrectionFor(policy: SyncPolicy): DriftCorrectionConfig {
  return policy === "free" ? { ...DEFAULT_DRIFT_CORRECTION, method: "off" } : DEFAULT_DRIFT_CORRECTION;
}

// sync-policy.md mục 11: Away phát hiện bằng tab bị ẩn (không bằng mất focus); Picture-in-Picture luôn được miễn.
export function isViewerAway(visibilityState: DocumentVisibilityState, inPictureInPicture: boolean): boolean {
  return visibilityState === "hidden" && !inPictureInPicture;
}

// Không có frame mới trong khoảng này thì lệch của cửa sổ đã cũ (24 fps: một frame mỗi 41,7 ms).
export const DRIFT_FRESH_ERROR_MS = 250;
// Cửa sổ đủ 80% độ dài mới quyết định (như lab, client-playback-sync.md mục 3).
const WINDOW_FULL_FRACTION = 0.8;

export type FrameInput = {
  mediaTimeMs: number;
  // Lúc frame hiện (rVFC expectedDisplayTime), giờ server.
  shownAtMs: number;
  anchor: Anchor;
  // false lúc đang seek, Joining, Away: frame không phản ánh vị trí Viewer đang giữ.
  measuring: boolean;
};

// videoStopped: video không chạy (pause hoặc thiếu dữ liệu) lúc Room đang phát. positionMs, buffered: vị trí video và đủ
// dữ liệu để phát tiếp hay chưa, dùng lúc Room dừng.
export type TickInput = {
  atMs: number;
  anchor: Anchor;
  measuring: boolean;
  videoStopped: boolean;
  positionMs: number;
  buffered: boolean;
};

export type AudioSampleInput = {
  positionMs: number;
  atMs: number;
  anchor: Anchor;
  // true khi tab ẩn (Away), đã vào Room, không đang seek/Joining và âm thanh vẫn đang phát (sync-policy.md mục 14).
  measuring: boolean;
};

export type DriftController = {
  frame: (input: FrameInput) => Correction | null;
  // Khi tab ẩn, trình duyệt dừng rVFC nhưng âm thanh vẫn chạy: lấy mẫu vị trí currentTime từ Worker để giữ âm thanh đúng nhịp.
  audioSample: (input: AudioSampleInput) => Correction | null;
  tick: (input: TickInput) => SyncZone;
  // Gọi khi Viewer vừa seek (lệnh hay sửa lệch) hoặc vừa play: bỏ cửa sổ cũ; afterSeek thì học lead từ cửa sổ kế tiếp.
  restart: (afterSeek: boolean) => void;
  seekLeadMs: () => number;
  // Room vừa seek: xoá Lagging, Correcting tới khi về In sync (sync-policy.md mục 15).
  recoverFromSeek: (atMs: number) => void;
  // Host đổi Sync Policy giữa chừng: áp dụng ngay (sync-policy.md mục 5).
  setConfig: (next: DriftCorrectionConfig) => void;
  setZones: (next: ZoneThresholds) => void;
  currentZone: () => SyncZone;
};

export function createDriftController(
  initialConfig: DriftCorrectionConfig,
  initialZones: ZoneThresholds,
  startMs: number,
): DriftController {
  let config = initialConfig;
  let zones = initialZones;
  let errors: { atMs: number; errorMs: number }[] = [];
  let zone = initialZoneState(startMs);
  let leadMs = INITIAL_SEEK_LEAD_MS;
  let learnLead = false;

  const windowErrorMs = (atMs: number): number | null => {
    const last = errors[errors.length - 1];
    if (!last || atMs - last.atMs >= DRIFT_FRESH_ERROR_MS) {
      return null;
    }
    const full = last.atMs - errors[0].atMs >= DRIFT_ERROR_WINDOW_MS * WINDOW_FULL_FRACTION;
    return full ? median(errors.map((e) => e.errorMs)) : null;
  };

  return {
    frame({ mediaTimeMs, shownAtMs, anchor, measuring }) {
      if (!measuring || !anchor.playing) {
        return null;
      }
      errors.push({ atMs: shownAtMs, errorMs: playheadErrorMs(mediaTimeMs, shownAtMs, anchor) });
      errors = errors.filter((e) => e.atMs >= shownAtMs - DRIFT_ERROR_WINDOW_MS);
      const error = windowErrorMs(shownAtMs);
      if (error === null) {
        return null;
      }
      if (learnLead) {
        learnLead = false;
        leadMs = nextSeekLeadMs(leadMs, error);
      }
      return decideCorrection(error, config);
    },

    audioSample({ positionMs, atMs, anchor, measuring }) {
      if (!measuring || !anchor.playing) {
        return null;
      }
      errors.push({ atMs, errorMs: playheadErrorMs(positionMs, atMs, anchor) });
      errors = errors.filter((e) => e.atMs >= atMs - DRIFT_ERROR_WINDOW_MS);
      const error = windowErrorMs(atMs);
      return error === null ? null : decideCorrection(error, config);
    },

    tick({ atMs, anchor, measuring, videoStopped, positionMs, buffered }) {
      // Room dừng: In sync khi đứng đúng vị trí dừng và đủ dữ liệu để phát tiếp; thiếu dữ liệu tính như đứng hình. Wait
      // for All chờ tới lúc này mới cho cả phòng chạy lại (#10).
      const input = !measuring
        ? { atMs, errorMs: null, stalled: false }
        : anchor.playing
          ? { atMs, errorMs: windowErrorMs(atMs), stalled: videoStopped }
          : { atMs, errorMs: positionMs - anchor.positionMs, stalled: !buffered };
      zone = nextZoneState(zone, input, zones);
      // Free không sửa nên không có gì "đang kéo về": lệch ngoài In sync là Lagging (sync-zones.md, đề xuất 3).
      return config.method === "off" && zone.zone === "correcting" ? "lagging" : zone.zone;
    },

    restart(afterSeek) {
      errors = [];
      learnLead = afterSeek && config.method !== "off";
    },

    seekLeadMs: () => leadMs,

    recoverFromSeek(atMs) {
      zone = startRecovery(zone, atMs);
    },

    setConfig(next) {
      config = next;
      learnLead = learnLead && next.method !== "off";
    },

    setZones(next) {
      zones = next;
    },

    currentZone: () => (config.method === "off" && zone.zone === "correcting" ? "lagging" : zone.zone),
  };
}
