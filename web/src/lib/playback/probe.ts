// Dò khả năng phát bằng API của trình duyệt (docs/research/playback-method.md mục 3, #105). Đây là lớp duy nhất chạm
// tới API; quyết định nằm ở capability.ts. Thứ tự ưu tiên: mediaCapabilities.decodingInfo là nguồn chính,
// MediaSource.isTypeSupported chỉ để chọn MSE hay tĩnh, canPlayType chỉ làm fallback khi thiếu mediaCapabilities.
// Không đọc User-Agent hay tên trình duyệt ở bất kỳ đâu trong đường quyết định (quality.md mục 10).

import type {
  ContainerKind,
  DecodingVerdict,
  FileCapability,
  TrackCapability,
  TrackProbe,
} from "~/lib/playback/capability";

// Timeout để không treo UI khi trình duyệt treo (playback-method.md §7: 2000 là lựa chọn UX).
export const DIRECT_PLAY_PROBE_TIMEOUT_MS = 2000;

export type CapabilitySource = {
  decodingInfo?: ((config: MediaDecodingConfiguration) => Promise<MediaCapabilitiesDecodingInfo>) | undefined;
  isTypeSupported?: ((mime: string) => boolean) | undefined;
  canPlayType?: ((mime: string) => CanPlayTypeResult) | undefined;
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
    canPlayType: (mime) => document.createElement("video").canPlayType(mime),
  };
}

const CONTAINER_MIME: Record<ContainerKind, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
};

const AUDIO_CONTAINER_MIME: Record<ContainerKind, string> = {
  mp4: "audio/mp4",
  webm: "audio/webm",
  mkv: "audio/x-matroska",
};

export function trackMime(probe: TrackProbe): string {
  const base = probe.kind === "video" ? CONTAINER_MIME[probe.container] : AUDIO_CONTAINER_MIME[probe.container];
  return probe.codec ? `${base}; codecs="${probe.codec}"` : base;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | "timeout"> {
  return Promise.race([promise, new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), timeoutMs))]);
}

// decodingInfo ném TypeError khi contentType sai cú pháp: phân biệt với "không hỗ trợ" thay vì làm vỡ UI.
export async function probeTrack(
  probe: TrackProbe,
  source: CapabilitySource = browserCapabilitySource(),
  timeoutMs = DIRECT_PLAY_PROBE_TIMEOUT_MS,
): Promise<TrackCapability> {
  const contentType = trackMime(probe);
  if (!source.decodingInfo) {
    return { probe, verdict: { kind: "unavailable" } };
  }
  const config: MediaDecodingConfiguration =
    probe.kind === "video"
      ? {
          type: "file",
          video: {
            contentType,
            width: probe.width ?? 1920,
            height: probe.height ?? 1080,
            framerate: probe.framerate ?? 23.976,
            bitrate: probe.bitrateBps ?? 20_000_000,
          },
        }
      : {
          type: "file",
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
  const [video, audio] = await Promise.all([
    probeTrack(input.video, source),
    input.audio ? probeTrack(input.audio, source) : Promise.resolve(null),
  ]);
  // MKV không bao giờ qua MSE trực tiếp ([R0]: `video/x-matroska` MSE = không ở cả Chrome và Edge). Câu hỏi của
  // bước Remux là fMP4 đích có qua MSE không, nên với MKV phải dò trên mime fMP4 của cùng codec.
  const playMime = input.container === "mkv" ? trackMime({ ...input.video, container: "mp4" }) : trackMime(input.video);
  return {
    container: input.container,
    video,
    audio,
    mseSupported: source.isTypeSupported ? source.isTypeSupported(playMime) : null,
    canPlayStatic: source.canPlayType ? source.canPlayType(trackMime(input.video)) !== "" : false,
    needsMse: input.needsMse,
  };
}

export type { DecodingVerdict };
