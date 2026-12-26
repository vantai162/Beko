// Dò khả năng phát bằng API của trình duyệt (docs/research/playback-method.md mục 3, #105, #128). Đây là lớp duy nhất
// chạm tới API; quyết định nằm ở capability.ts. Nguồn chính là mediaCapabilities.decodingInfo (type: "media-source"
// cho nhánh MSE / MKV Remux, type: "file" chỉ cho Direct Play tĩnh MP4/WebM); MediaSource.isTypeSupported kiểm đường
// MSE; matchMedia("(dynamic-range: high)") dò màn hình HDR. Loại bỏ hoàn toàn canPlayType khỏi nhánh quyết định và
// không đọc User-Agent hay tên trình duyệt ở bất kỳ đâu (quality.md mục 10).

import { needsRemux } from "~/lib/playback/capability";
import type {
  ContainerKind,
  DecodingVerdict,
  FileCapability,
  HdrKind,
  TrackCapability,
  TrackProbe,
} from "~/lib/playback/capability";

// Timeout để không treo UI khi trình duyệt treo (playback-method.md §7: 2000 là lựa chọn UX).
export const DIRECT_PLAY_PROBE_TIMEOUT_MS = 2000;

export type DecodingType = "file" | "media-source";

export type CapabilitySource = {
  decodingInfo?: ((config: MediaDecodingConfiguration) => Promise<MediaCapabilitiesDecodingInfo>) | undefined;
  isTypeSupported?: ((mime: string) => boolean) | undefined;
  matchMedia?: ((query: string) => { matches: boolean }) | undefined;
};

// Lấy từ trình duyệt đang chạy; lab/tests truyền nguồn giả để cố định kết quả.
export function browserCapabilitySource(): CapabilitySource {
  return {
    decodingInfo: navigator.mediaCapabilities
      ? (config) => navigator.mediaCapabilities.decodingInfo(config)
      : undefined,
    isTypeSupported:
      typeof MediaSource !== "undefined" && typeof MediaSource.isTypeSupported === "function"
        ? (mime) => MediaSource.isTypeSupported(mime)
        : undefined,
    matchMedia:
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? (query) => window.matchMedia(query)
        : undefined,
  };
}

export function detectDisplayHdr(source: CapabilitySource = browserCapabilitySource()): boolean | null {
  if (!source.matchMedia) {
    return null;
  }
  try {
    return source.matchMedia("(dynamic-range: high)").matches;
  } catch {
    return null;
  }
}

const CONTAINER_MIME: Record<ContainerKind, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  other: "application/octet-stream",
};

const AUDIO_CONTAINER_MIME: Record<ContainerKind, string> = {
  mp4: "audio/mp4",
  webm: "audio/webm",
  mkv: "audio/x-matroska",
  other: "application/octet-stream",
};

// Bổ sung tham số màu (colorPrimaries=09 BT.2020, transferCharacteristics=16 PQ / 18 HLG, matrixCoefficients=09
// BT.2020 NCL) cho chuỗi codec AV1/VP9 HDR ngắn để mediaCapabilities.decodingInfo không từ chối nhầm (#128).
export function formatCodecWithColor(codec: string, hdr: HdrKind): string {
  if (!codec || (hdr !== "hdr10" && hdr !== "hlg")) {
    return codec;
  }
  const tc = hdr === "hdr10" ? "16" : "18";
  if (/^av01\.\d+\.\d+[MH]\.\d+$/.test(codec)) {
    return `${codec}.0.110.09.${tc}.09.0`;
  }
  if (/^vp09\.\d{2}\.\d{2}\.\d{2}$/.test(codec)) {
    return `${codec}.01.09.${tc}.09.00`;
  }
  return codec;
}

export function trackMime(probe: TrackProbe): string {
  const base = probe.kind === "video" ? CONTAINER_MIME[probe.container] : AUDIO_CONTAINER_MIME[probe.container];
  const codec = probe.kind === "video" ? formatCodecWithColor(probe.codec, probe.hdr) : probe.codec;
  return codec ? `${base}; codecs="${codec}"` : base;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | "timeout"> {
  return Promise.race([promise, new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), timeoutMs))]);
}

export type ProbeTrackOptions = {
  decodingType?: DecodingType;
  timeoutMs?: number;
};

// decodingInfo ném TypeError khi contentType sai cú pháp: phân biệt với "không hỗ trợ" thay vì làm vỡ UI.
export async function probeTrack(
  probe: TrackProbe,
  source: CapabilitySource = browserCapabilitySource(),
  options: ProbeTrackOptions = {},
): Promise<TrackCapability> {
  const decodingType = options.decodingType ?? (needsRemux(probe.container) ? "media-source" : "file");
  const timeoutMs = options.timeoutMs ?? DIRECT_PLAY_PROBE_TIMEOUT_MS;
  // Khi dò cho MSE với nguồn phải Remux, đích phát là fMP4 nên contentType phải dùng container mp4.
  const effectiveProbe =
    decodingType === "media-source" && needsRemux(probe.container) ? { ...probe, container: "mp4" as const } : probe;
  const contentType = trackMime(effectiveProbe);
  if (!source.decodingInfo) {
    return { probe, verdict: { kind: "unavailable" } };
  }
  const hdrVideoFields: Partial<VideoConfiguration> =
    probe.kind === "video" && (probe.hdr === "hdr10" || probe.hdr === "hlg")
      ? {
          transferFunction: probe.hdr === "hdr10" ? "pq" : "hlg",
          colorGamut: "rec2020",
        }
      : {};
  const config: MediaDecodingConfiguration =
    probe.kind === "video"
      ? {
          type: decodingType,
          video: {
            contentType,
            width: probe.width ?? 1920,
            height: probe.height ?? 1080,
            framerate: probe.framerate ?? 23.976,
            bitrate: probe.bitrateBps ?? 20_000_000,
            ...hdrVideoFields,
          },
        }
      : {
          type: decodingType,
          audio: {
            contentType,
            channels: String(probe.channels ?? 2),
            samplerate: 48_000,
            bitrate: probe.bitrateBps ?? 640_000,
          },
        };
  try {
    const result = await withTimeout(source.decodingInfo(config), timeoutMs);
    if (result === "timeout") {
      return { probe, verdict: { kind: "unavailable" } };
    }
    return {
      probe,
      verdict: result.supported
        ? { kind: "supported", smooth: result.smooth, powerEfficient: result.powerEfficient }
        : { kind: "unsupported" },
    };
  } catch (error) {
    return {
      probe,
      verdict:
        error instanceof TypeError ? { kind: "invalidContentType", message: error.message } : { kind: "unsupported" },
    };
  }
}

export type FileProbeInput = {
  container: ContainerKind;
  video: TrackProbe;
  audio: TrackProbe | null;
  needsMse: boolean;
};

export async function probeFile(
  input: FileProbeInput,
  source: CapabilitySource = browserCapabilitySource(),
): Promise<FileCapability> {
  // MKV luôn Remux → fMP4 (MSE); MP4/WebM chỉ dùng type: "file" cho Direct Play tĩnh khi needsMse = false.
  const decodingType: DecodingType = needsRemux(input.container) || input.needsMse ? "media-source" : "file";
  const [video, audio] = await Promise.all([
    probeTrack(input.video, source, { decodingType }),
    input.audio ? probeTrack(input.audio, source, { decodingType }) : Promise.resolve(null),
  ]);
  const playMime = needsRemux(input.container)
    ? trackMime({ ...input.video, container: "mp4" })
    : trackMime(input.video);
  return {
    container: input.container,
    video,
    audio,
    mseSupported: source.isTypeSupported ? source.isTypeSupported(playMime) : null,
    needsMse: input.needsMse,
    displayHdr: detectDisplayHdr(source),
  };
}

export type { DecodingVerdict };
