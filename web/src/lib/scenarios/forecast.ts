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
  skewSummary: RoomSkewSummary | null;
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

function formatAudiencePart(input: RoomForecastInput): string {
  const { source, deliveryMode, viewers, viewerCapabilities, sourceSeq } = input;
  const onlineViewers = viewers.filter((v) => v.online);
  if (onlineViewers.length === 0) {
    return "Nhóm hiện tại: chưa có Viewer trong phòng (dự báo tương thích từng máy sẽ cập nhật khi mọi người vào Room).";
  }

  if (source === "mediaFile" && deliveryMode === "clientPlayback") {
    const activeCaps =
      sourceSeq === undefined ? viewerCapabilities : viewerCapabilities.filter((c) => c.sourceSeq === sourceSeq);
    const capById = new Map(activeCaps.map((c) => [c.viewerId, c]));
    const probed = onlineViewers.filter((v) => capById.has(v.viewerId));
    if (probed.length === 0) {
      return `Client Playback: đang dò khả năng phát cho ${onlineViewers.length} Viewer trong phòng.`;
    }
    const originalCount = probed.filter((v) => capById.get(v.viewerId)?.originalSupported).length;
    const notes = probed
      .map((v) => {
        const cap = capById.get(v.viewerId)!;
        return cap.originalSupported ? null : `${v.displayName}: ${cap.methodLabel} (${cap.reason})`;
      })
      .filter((x): x is string => x !== null);
    const pendingCount = onlineViewers.length - probed.length;
    const pendingNote = pendingCount > 0 ? ` (${pendingCount} Viewer chưa dò xong)` : "";
    const detailNote = notes.length > 0 ? ` — ${notes.join("; ")}` : "";
    return `Client Playback: ${originalCount}/${onlineViewers.length} Viewer phát Original${pendingNote}${detailNote}.`;
  }

  if (deliveryMode === "serverStream") {
    return `Server Stream: ${onlineViewers.length} Viewer nhận cùng luồng WebRTC (âm thanh Opus stereo); server mã hoá theo số Variant đang có người chọn.`;
  }

  return `External URL: ${onlineViewers.length} Viewer tự tải từ bên thứ ba trên trình duyệt riêng; chất lượng do bên thứ ba quyết định.`;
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
