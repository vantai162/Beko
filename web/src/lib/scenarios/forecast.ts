import type {
  DeliveryMode,
  InstanceOverview,
  PlayoutPriority,
  RoomSkewSummary,
  RoomViewer,
  SourceKind,
  SourceMediaSummary,
  ViewerCapabilitySnapshot,
} from "~/lib/contracts";

export type RoomForecastInput = {
  source: SourceKind;
  deliveryMode: DeliveryMode;
  playoutPriority: PlayoutPriority | null;
  mediaSummary: SourceMediaSummary | null;
  overview: InstanceOverview | null;
  viewers: readonly RoomViewer[];
  viewerCapabilities: readonly ViewerCapabilitySnapshot[];
  sourceSeq?: number;
  isDraftPreview?: boolean;
  skewSummary: RoomSkewSummary | null;
};

export type ViewerForecastOutcome =
  "original" | "transcode" | "probing" | "draft" | "serverStream" | "externalUrl" | "unanalyzed";

export type ViewerForecastRow = {
  viewerId: string;
  displayName: string;
  isHost: boolean;
  outcome: ViewerForecastOutcome;
  label: string;
  detail: string;
};

export type RoomAudienceForecast = {
  headline: string;
  rows: ViewerForecastRow[];
  onlineCount: number;
  originalCount: number;
  transcodeCount: number;
  pendingCount: number;
};

function formatMediaAnalysisPart(media: SourceMediaSummary | null): string | null {
  if (!media) {
    return null;
  }
  const fpsDiffers =
    media.fps.trueFps > 0 && Math.abs(media.fps.claimedFps - media.fps.trueFps) / media.fps.trueFps > 0.01;
  const videoPart = media.video
    ? `${media.video.codec.toUpperCase()} ${media.video.width}×${media.video.height} ${media.video.hdr.toUpperCase()} · ${media.fps.trueFps.toFixed(3)} fps${fpsDiffers ? ` (khai ${media.fps.claimedFps.toFixed(3)})` : ""}`
    : "Không có track hình";
  const audioPart =
    media.audio.length > 0
      ? media.audio.map((a) => `${a.codec.toUpperCase()} ${a.channels}ch`).join(", ")
      : "không có âm thanh";
  const warningsPart = media.warnings.length > 0 ? ` · Cảnh báo: ${media.warnings.map((w) => w.kind).join(", ")}` : "";
  return `Media Analysis: ${videoPart} · Âm thanh: ${audioPart}${warningsPart}.`;
}

// Nguồn sự thật duy nhất cho dự báo từng Viewer đang online (quality.md mục 13, 31):
// cập nhật tức thì khi có người vào/ra và không bao giờ suy đoán Original khi chưa có Media Analysis.
export function buildPerViewerForecast(input: RoomForecastInput): RoomAudienceForecast {
  const { source, deliveryMode, viewers, viewerCapabilities, sourceSeq, mediaSummary, isDraftPreview = false } = input;
  const onlineViewers = viewers.filter((v) => v.online);
  if (onlineViewers.length === 0) {
    return {
      headline:
        "Nhóm hiện tại: chưa có Viewer trong phòng (dự báo tương thích từng máy sẽ cập nhật khi mọi người vào Room).",
      rows: [],
      onlineCount: 0,
      originalCount: 0,
      transcodeCount: 0,
      pendingCount: 0,
    };
  }

  if (source === "mediaFile" && deliveryMode === "clientPlayback") {
    if (!mediaSummary) {
      return {
        headline: "Client Playback: chưa có Media Analysis nên chưa dự báo được ai phát Original.",
        rows: onlineViewers.map((v) => ({
          viewerId: v.viewerId,
          displayName: v.displayName,
          isHost: v.isHost,
          outcome: "unanalyzed",
          label: "Chưa phân tích",
          detail: "Cần chạy Media Analysis cho file này để dò tương thích từng máy.",
        })),
        onlineCount: onlineViewers.length,
        originalCount: 0,
        transcodeCount: 0,
        pendingCount: onlineViewers.length,
      };
    }

    if (isDraftPreview) {
      return {
        headline: `Client Playback: sẽ dò khả năng phát cho ${onlineViewers.length} Viewer khi áp dụng Source này.`,
        rows: onlineViewers.map((v) => ({
          viewerId: v.viewerId,
          displayName: v.displayName,
          isHost: v.isHost,
          outcome: "draft",
          label: "Chưa áp dụng",
          detail: "Sẽ dò khả năng phát theo từng track khi Host áp dụng Source mới.",
        })),
        onlineCount: onlineViewers.length,
        originalCount: 0,
        transcodeCount: 0,
        pendingCount: onlineViewers.length,
      };
    }

    const activeCaps =
      sourceSeq === undefined ? viewerCapabilities : viewerCapabilities.filter((c) => c.sourceSeq === sourceSeq);
    const capById = new Map(activeCaps.map((c) => [c.viewerId, c]));
    let originalCount = 0;
    let transcodeCount = 0;
    let pendingCount = 0;
    const notes: string[] = [];

    const rows: ViewerForecastRow[] = onlineViewers.map((v) => {
      const cap = capById.get(v.viewerId);
      if (!cap) {
        pendingCount += 1;
        return {
          viewerId: v.viewerId,
          displayName: v.displayName,
          isHost: v.isHost,
          outcome: "probing",
          label: "Đang dò",
          detail: "Đang dò khả năng phát theo từng track.",
        };
      }
      if (cap.originalSupported) {
        originalCount += 1;
        return {
          viewerId: v.viewerId,
          displayName: v.displayName,
          isHost: v.isHost,
          outcome: "original",
          label: "Original",
          detail: cap.methodLabel,
        };
      }
      transcodeCount += 1;
      notes.push(`${v.displayName}: ${cap.methodLabel} (${cap.reason})`);
      return {
        viewerId: v.viewerId,
        displayName: v.displayName,
        isHost: v.isHost,
        outcome: "transcode",
        label: cap.methodLabel,
        detail: cap.reason,
      };
    });

    if (originalCount === 0 && transcodeCount === 0) {
      return {
        headline: `Client Playback: đang dò khả năng phát cho ${onlineViewers.length} Viewer trong phòng.`,
        rows,
        onlineCount: onlineViewers.length,
        originalCount: 0,
        transcodeCount: 0,
        pendingCount,
      };
    }

    const pendingNote = pendingCount > 0 ? ` (${pendingCount} Viewer chưa dò xong)` : "";
    const detailNote = notes.length > 0 ? ` — ${notes.join("; ")}` : "";
    return {
      headline: `Client Playback: ${originalCount}/${onlineViewers.length} Viewer phát Original${pendingNote}${detailNote}.`,
      rows,
      onlineCount: onlineViewers.length,
      originalCount,
      transcodeCount,
      pendingCount,
    };
  }

  if (deliveryMode === "serverStream") {
    return {
      headline: `Server Stream: 0/${onlineViewers.length} Viewer phát Original; ${onlineViewers.length} Viewer nhận luồng mã hoá lại từ server (âm thanh Opus stereo); server mã hoá theo số Variant đang có người chọn.`,
      rows: onlineViewers.map((v) => ({
        viewerId: v.viewerId,
        displayName: v.displayName,
        isHost: v.isHost,
        outcome: "serverStream",
        label: "Mã hoá ở server",
        detail: "Nhận luồng WebRTC (âm thanh Opus stereo).",
      })),
      onlineCount: onlineViewers.length,
      originalCount: 0,
      transcodeCount: onlineViewers.length,
      pendingCount: 0,
    };
  }

  return {
    headline: `External URL: ${onlineViewers.length} Viewer tự tải từ bên thứ ba trên trình duyệt riêng; chất lượng do bên thứ ba quyết định.`,
    rows: onlineViewers.map((v) => ({
      viewerId: v.viewerId,
      displayName: v.displayName,
      isHost: v.isHost,
      outcome: "externalUrl",
      label: "Bên thứ ba",
      detail: "Tự tải từ bên thứ ba trên trình duyệt riêng.",
    })),
    onlineCount: onlineViewers.length,
    originalCount: 0,
    transcodeCount: 0,
    pendingCount: 0,
  };
}

function formatAudiencePart(input: RoomForecastInput): string {
  return buildPerViewerForecast(input).headline;
}

function formatInstancePart(input: RoomForecastInput): string {
  const { overview, deliveryMode, source } = input;
  if (!overview) {
    return "Tài nguyên server: chưa đọc được từ coordinator (Upload thực tế: chưa đo).";
  }
  const { usage, ceiling, uploadBudget, hasGpu, encodeBackend } = overview;
  const uploadMeasuredNote =
    uploadBudget.measuredMbps === null
      ? `băng thông upload thực tế: chưa đo (đang dùng mức khai báo ${uploadBudget.effectiveMbps.toFixed(1)} Mbit/s)`
      : `băng thông còn ${usage.remainingUploadMbps.toFixed(1)}/${uploadBudget.effectiveMbps.toFixed(1)} Mbit/s (đã đo)`;

  if (deliveryMode === "clientPlayback") {
    const budgetWarn =
      overview.budgetDegrade.degrade && overview.budgetDegrade.message ? ` · ${overview.budgetDegrade.message}` : "";
    return `Server: ${uploadMeasuredNote}${budgetWarn}.`;
  }

  const gpuNote =
    source === "hostScreen"
      ? "Capture + simulcast chạy trên máy Host; server chỉ chuyển tiếp SFU"
      : hasGpu
        ? `GPU sẵn sàng (${encodeBackend})`
        : `Server chỉ có CPU (${encodeBackend}), chưa có GPU`;
  return `Server: ${gpuNote} · Slot mã hoá còn ${usage.remainingEncodeSlots}/${ceiling.maxConcurrentEncodeSlots} · ${uploadMeasuredNote}.`;
}

function formatSkewPart(skewSummary: RoomSkewSummary | null): string {
  if (!skewSummary || skewSummary.worstPairP99Ms === null) {
    return "Skew thực tế của Room này: chưa đo.";
  }
  const p50 = skewSummary.worstPairP50Ms !== null ? `${skewSummary.worstPairP50Ms.toFixed(1)} ms` : "chưa đo";
  return `Skew thực tế của Room này: p50 ${p50}, p99 ${skewSummary.worstPairP99Ms.toFixed(1)} ms (${skewSummary.windows} cửa sổ).`;
}

// Dựng dòng "Dự báo cho Room này" trên thẻ pros/cons (#35, quality.md mục 31, docs/scenarios.md):
// mọi đại lượng chưa có số đo thực tế phải ghi rõ "chưa đo", không thay bằng số ước đoán hay 0.
export function computeRoomForecast(input: RoomForecastInput): string {
  const parts: string[] = [];
  const mediaPart = formatMediaAnalysisPart(input.mediaSummary);
  if (mediaPart) {
    parts.push(mediaPart);
  }
  parts.push(formatAudiencePart(input));
  parts.push(formatInstancePart(input));
  parts.push(formatSkewPart(input.skewSummary));
  return parts.join(" ");
}
