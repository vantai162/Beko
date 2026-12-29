import type { PlaybackMethodKind, RoomSourceSpec, VariantOption } from "~/lib/contracts";
import type { VariantStep } from "~/lib/playback/degradeSteps";

export type MeasuredBitrate = {
  bps: number;
  // Số byte đã nhận được trong cửa sổ đo (để UI giải thích nguồn số liệu).
  bytes: number;
  windowMs: number;
};

export type SourceAndPlayingInput = {
  sourceSpec: RoomSourceSpec;
  sourceSeq: number;
  playing: {
    method: PlaybackMethodKind;
    // Mức đang phát thật (từ PlaybackGrant), null khi là bản gốc hoặc chưa rõ.
    step: VariantStep | null;
    options: readonly VariantOption[];
    chosen: boolean;
    degradedFrom: string | null;
    reason: string | null;
    // Bitrate đo được từ byte tải thực tế của lượt phát hiện tại; null khi chưa có mẫu.
    measuredBitrate: MeasuredBitrate | null;
  } | null;
  // Thông số thực của phần tử video (sau khi đổi mức/Away), null khi chưa có metadata.
  videoDims: { width: number; height: number } | null;
  // Các lý do từ capability/degrade/Away của chính Viewer này.
  reasons: readonly string[];
};

export type ComparisonRow = {
  label: string;
  source: string;
  playing: string;
  changed: boolean;
  reason: string | null;
};

export type SourceAndPlayingModel = {
  rows: readonly ComparisonRow[];
  hasDifference: boolean;
  summary: string;
};

export function formatBitrateMbps(bps: number | null | undefined): string | null {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps <= 0) {
    return null;
  }
  return `${(bps / 1_000_000).toFixed(2)} Mbit/s`;
}

function formatFps(fps: number): string {
  return fps > 0 ? `${fps.toFixed(3).replace(/\.?0+$/, "")} fps` : "—";
}

function sourceRowValues(input: SourceAndPlayingInput): {
  height: number | null;
  fps: number | null;
  hdr: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  audioChannels: number | null;
  container: string | null;
  bitrate: string | null;
  method: string;
} {
  const media = input.sourceSpec.media;
  return {
    height: media?.video?.height ?? null,
    fps: media?.fps?.trueFps && media.fps.trueFps > 0 ? media.fps.trueFps : null,
    hdr: media?.video?.hdr?.toUpperCase() ?? null,
    videoCodec: media?.video?.codec ?? null,
    audioCodec: media?.audio?.[0]?.codec ?? null,
    audioChannels: media?.audio?.[0]?.channels ?? null,
    container: media?.formatName?.split(",")[0]?.trim() ?? null,
    bitrate: formatBitrateMbps(media?.video?.bitrateBps),
    method: "Direct Play",
  };
}

function findOption(options: readonly VariantOption[], step: VariantStep): VariantOption | null {
  return options.find((o) => o.height === step.height && o.maxFps === step.maxFps) ?? null;
}

function parseMbps(text: string | null): number | null {
  if (text === null) {
    return null;
  }
  const value = Number.parseFloat(text);
  return Number.isFinite(value) ? value : null;
}

// Bảng "Nguồn và đang phát" (quality.md mục 9, 11, 21): mỗi dòng khác biệt đều có lý do, không hứa "luôn 4K HDR".
export function buildSourceAndPlayingModel(input: SourceAndPlayingInput): SourceAndPlayingModel {
  if (input.sourceSpec.source !== "mediaFile" || !input.sourceSpec.media) {
    return {
      rows: [],
      hasDifference: false,
      summary: "Nguồn không phải Media File: thông số do bên thứ ba hoặc thiết bị phát quyết định.",
    };
  }

  const src = sourceRowValues(input);
  const playing = input.playing;
  const step = playing?.step ?? null;
  const option = step && playing ? findOption(playing.options, step) : null;
  const dims = input.videoDims;
  const capabilityReason = input.reasons.find((r) => r.length > 0) ?? null;
  const degraded = playing?.reason === "degrade" || playing?.degradedFrom !== null;
  const primaryReason = playing?.reason ?? capabilityReason ?? (degraded ? "Bị tạm hạ chất lượng để giữ nhịp phòng." : null);
  const videoTranscoded = degraded || option !== null || playing?.method === "transcodeVideo" || capabilityReason !== null;

  const playingHeight = dims?.height ?? step?.height ?? src.height;
  const playingFps = step?.maxFps && step.maxFps > 0 ? step.maxFps : src.fps;
  const playingHdr =
    playing?.method === "audioOnly"
      ? null
      : videoTranscoded && src.hdr !== null && src.hdr !== "SDR"
        ? "SDR"
        : src.hdr;
  const playingVideoCodec = videoTranscoded ? "H.264" : src.videoCodec;
  const playingAudioCodec = src.audioCodec;
  const playingMethod =
    playing?.method === "audioOnly"
      ? "Chỉ âm thanh"
      : videoTranscoded
        ? "Transcode"
        : src.method;
  const measured = formatBitrateMbps(playing?.measuredBitrate?.bps);

  const sourceBitrateMbps = parseMbps(src.bitrate);
  const playingBitrateMbps = parseMbps(measured);
  const bitrateChanged =
    sourceBitrateMbps !== null &&
    playingBitrateMbps !== null &&
    Math.abs(sourceBitrateMbps - playingBitrateMbps) > 0.05;

  const rows: ComparisonRow[] = [
    {
      label: "Độ phân giải",
      source: src.height ? `${src.height}p` : "—",
      playing: playingHeight ? `${playingHeight}p` : "—",
      changed: src.height !== null && playingHeight !== src.height,
      reason: playingHeight !== src.height ? primaryReason : null,
    },
    {
      label: "Tỉ lệ khung hình",
      source: formatFps(src.fps ?? 0),
      playing: formatFps(playingFps ?? 0),
      changed: src.fps !== null && playingFps !== null && Math.abs(src.fps - playingFps) > 0.05,
      reason: src.fps !== null && playingFps !== null && Math.abs(src.fps - playingFps) > 0.05 ? primaryReason : null,
    },
    {
      label: "HDR",
      source: src.hdr ?? "SDR",
      playing: playingHdr ?? "—",
      changed: (src.hdr ?? "SDR") !== (playingHdr ?? "—"),
      reason: (src.hdr ?? "SDR") !== (playingHdr ?? "—")
        ? primaryReason ?? "Trình duyệt hoặc server đổi sang SDR để phát được."
        : null,
    },
    {
      label: "Codec hình",
      source: src.videoCodec ?? "—",
      playing: playingVideoCodec ?? "—",
      changed: src.videoCodec !== null && playingVideoCodec !== src.videoCodec,
      reason: src.videoCodec !== null && playingVideoCodec !== src.videoCodec ? primaryReason : null,
    },
    {
      label: "Codec âm thanh",
      source: src.audioCodec ? `${src.audioCodec.toUpperCase()}${src.audioChannels ? ` ${src.audioChannels}ch` : ""}` : "—",
      playing: playingAudioCodec
        ? `${playingAudioCodec.toUpperCase()}${src.audioChannels ? ` ${src.audioChannels}ch` : ""}`
        : "—",
      changed: false,
      reason: null,
    },
    {
      label: "Bitrate",
      source: src.bitrate ? `${src.bitrate} (Media Analysis)` : "—",
      playing: measured ? `${measured} (đo được)` : src.bitrate ? `${src.bitrate} (chưa có mẫu đo)` : "—",
      changed: bitrateChanged,
      reason: bitrateChanged ? "Bitrate thực tế thay đổi theo mức đang phát và nội dung khung hình." : null,
    },
    {
      label: "Container / cách phát",
      source: `${src.container ?? "—"} · Direct Play`,
      playing: playingMethod,
      changed: playingMethod !== src.method,
      reason: playingMethod !== src.method ? primaryReason : null,
    },
  ];

  const hasDifference = rows.some((r) => r.changed);
  const summary = hasDifference
    ? "Đang phát không giữ nguyên bản gốc: xem lý do ở từng dòng bên dưới."
    : "Đang phát đúng thông số của bản gốc.";

  return { rows, hasDifference, summary };
}
