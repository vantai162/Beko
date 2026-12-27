import type { AwayModeSetting } from "~/lib/away/away";
import type { PlaybackMethodKind, RoomSourceSpec, RoomViewer, VariantChangeReason, ViewerState } from "~/lib/contracts";
import { parseExternalUrlTarget } from "~/lib/external/externalUrl";
import { DELIVERY_MODE_LABELS, SOURCE_LABELS } from "~/lib/source/sourceRules";
import type { ViewerTrackDecision } from "~/modules/player/player.hooks";

export type ViewerStateBadgeMeta = {
  label: string;
  color: "success" | "warning" | "error" | "processing" | "default";
  hint: string;
};

// Chip trạng thái của sync-policy.md (mục 18 và gợi ý 06).
export const VIEWER_STATE_META: Record<ViewerState, ViewerStateBadgeMeta> = {
  inSync: { label: "In sync", color: "success", hint: "đang khớp nhịp phòng" },
  correcting: { label: "Correcting", color: "warning", hint: "máy đang tự kéo về nhịp phòng" },
  lagging: { label: "Lagging", color: "error", hint: "đứng hình hoặc lệch quá lâu" },
  joining: { label: "Joining", color: "processing", hint: "đang nạp để nhập vào phòng" },
  away: { label: "Away", color: "default", hint: "đang ở tab khác, vẫn giữ âm thanh" },
};

export type ActiveViewerQualityReport = {
  variantId: string;
  reason: VariantChangeReason;
  degradedFrom: string | null;
  detail: string | null;
};

// label khác null khi hình được mã hoá lại. chosen: Viewer tự chọn mức này. detail: vì sao không phải bản gốc.
export type PlayingMedia = {
  method: PlaybackMethodKind;
  label: string | null;
  chosen: boolean;
  detail: string | null;
  // Đang bị tạm hạ vì lag: mức Viewer chọn, label null là bản gốc; null: không bị hạ.
  laggedFrom?: { label: string | null } | null;
};

export type ViewerQualityInput = {
  sourceSpec: RoomSourceSpec;
  // Thứ server đã cấp để phát; null: chưa có gì.
  playing: PlayingMedia | null;
  videoDims: { width: number; height: number } | null;
  trackDecisions: readonly ViewerTrackDecision[];
  isAway: boolean;
  awayFeatureEnabled: boolean;
  awayMode: AwayModeSetting;
};

function resolveBaseMediaQuality(input: ViewerQualityInput): {
  label: string;
  hasVideo: boolean;
  reason: VariantChangeReason;
  detail: string | null;
} {
  const { sourceSpec, playing, videoDims, trackDecisions } = input;
  if (sourceSpec.source === "externalUrl") {
    const parsed = parseExternalUrlTarget(sourceSpec.target);
    const kindLabel =
      parsed.kind === "youtube" ? "YouTube IFrame" : parsed.kind === "directVideo" ? "Video trực tiếp" : "Chưa có link";
    return {
      label: `${SOURCE_LABELS.externalUrl} · ${kindLabel} · ${DELIVERY_MODE_LABELS[sourceSpec.deliveryMode]}`,
      hasVideo: parsed.kind !== "empty",
      reason: "auto",
      detail: parsed.kind === "invalid" ? parsed.reason : null,
    };
  }
  if (sourceSpec.source !== "mediaFile") {
    const modeLabel = DELIVERY_MODE_LABELS[sourceSpec.deliveryMode];
    const extra = sourceSpec.deliveryMode === "serverStream" ? " · WebRTC Opus stereo" : "";
    return {
      label: `${SOURCE_LABELS[sourceSpec.source]} · ${modeLabel}${extra}`,
      hasVideo: true,
      reason: "auto",
      detail: null,
    };
  }

  const videoTrack = trackDecisions.find((t) => t.id === "video");
  const degradedTrack = trackDecisions.find((t) => t.degraded);
  const methodLabel = degradedTrack
    ? degradedTrack.methodLabel
    : (videoTrack?.methodLabel ??
      (sourceSpec.deliveryMode === "serverStream" ? "Server Stream · Opus stereo" : "Direct Play"));

  if (!playing) {
    return {
      label: "Chưa phát",
      hasVideo: false,
      reason: "auto",
      detail: degradedTrack?.reason ?? null,
    };
  }

  if (playing.method === "audioOnly") {
    return { label: "Chỉ âm thanh", hasVideo: false, reason: "viewer", detail: playing.detail };
  }

  if (playing.label !== null) {
    return {
      label: `${playing.label} · Transcode hình`,
      hasVideo: true,
      reason: playing.chosen ? "viewer" : "degrade",
      detail: playing.detail ?? degradedTrack?.reason ?? null,
    };
  }

  const mediaVideo = sourceSpec.media?.video;
  const mediaFps = sourceSpec.media?.fps;
  if (mediaVideo) {
    const hdrText = mediaVideo.hdr !== "sdr" ? ` ${mediaVideo.hdr.toUpperCase()}` : " SDR";
    const fpsText = mediaFps && mediaFps.trueFps > 0 ? ` · ${mediaFps.trueFps.toFixed(3)} fps` : "";
    return {
      label: `${mediaVideo.height}p${hdrText}${fpsText} · ${methodLabel}`,
      hasVideo: true,
      reason: degradedTrack ? "degrade" : "auto",
      detail: degradedTrack?.reason ?? null,
    };
  }

  if (videoDims && videoDims.height > 0) {
    return {
      label: `${videoDims.height}p · ${methodLabel}`,
      hasVideo: true,
      reason: degradedTrack ? "degrade" : "auto",
      detail: degradedTrack?.reason ?? null,
    };
  }

  return {
    label: `Đang nạp file (${methodLabel})`,
    hasVideo: true,
    reason: degradedTrack ? "degrade" : "auto",
    detail: degradedTrack?.reason ?? null,
  };
}

// Tính chất lượng đang phát thật sự của Viewer để gửi qua RoomViewers (quality.md mục 5, 21; sync-policy.md mục 13, 18).
export function buildViewerQualityReport(input: ViewerQualityInput): ActiveViewerQualityReport {
  const base = resolveBaseMediaQuality(input);

  if (input.isAway && input.awayFeatureEnabled && input.sourceSpec.source === "externalUrl") {
    return {
      variantId: base.label,
      reason: "auto",
      degradedFrom: null,
      detail: "Tab ẩn (Away): External URL giữ nguyên luồng bên thứ ba, âm thanh tiếp tục phát.",
    };
  }

  if (input.isAway && input.awayFeatureEnabled) {
    if (input.awayMode === "audioOnly") {
      return {
        variantId: "Chỉ âm thanh (Away)",
        reason: "viewer",
        degradedFrom: base.hasVideo ? base.label : null,
        detail: "Tab ẩn (Away): tắt hình, giữ nguyên âm thanh để nhẹ máy.",
      };
    }
    if (input.awayMode === "lowestVariant") {
      if (input.sourceSpec.deliveryMode === "serverStream") {
        return {
          variantId: "Mức thấp nhất (Away · Server Stream)",
          reason: "degrade",
          degradedFrom: base.hasVideo ? base.label : null,
          detail: "Tab ẩn (Away): Server Stream hạ hình xuống mức thấp nhất.",
        };
      }
      return {
        variantId: base.label,
        reason: base.reason,
        degradedFrom: null,
        detail: "Tab ẩn (Away): Client Playback không ép transcode, trình duyệt tự tiết kiệm giải mã hình.",
      };
    }
  }

  const { playing } = input;
  if (playing?.laggedFrom) {
    const chosen = { ...playing, method: "directPlay", label: playing.laggedFrom.label } as const;
    return {
      variantId: base.label,
      reason: "degrade",
      degradedFrom: resolveBaseMediaQuality({ ...input, playing: chosen }).label,
      detail: playing.detail,
    };
  }

  return {
    variantId: base.label,
    reason: base.reason,
    degradedFrom: null,
    detail: base.detail,
  };
}

// Nội dung tooltip trên chip trạng thái (gợi ý 06, sync-policy.md mục 18, quality.md mục 21).
export function formatViewerChipTooltip(viewer: RoomViewer): string {
  const statusPart = viewer.online
    ? `Trạng thái: ${VIEWER_STATE_META[viewer.state].label} — ${VIEWER_STATE_META[viewer.state].hint}`
    : "Mất kết nối — giữ tên và vai trò để vào lại";

  const qualityLabel = viewer.quality?.label ?? "Chưa phát";
  const fromPart = viewer.quality?.degradedFrom ? ` (tạm hạ từ ${viewer.quality.degradedFrom})` : "";
  const detailPart = viewer.quality?.detail ? ` · Lý do: ${viewer.quality.detail}` : "";
  return `${statusPart} · Chất lượng đang phát: ${qualityLabel}${fromPart}${detailPart}`;
}
