// Dò khả năng phát theo từng Viewer trước khi phát (quality.md mục 10, user-journey.md mục 10, playback-method.md #51).
// Không đọc navigator.userAgent ở bất kỳ đâu; dùng mediaCapabilities.decodingInfo và MediaSource.isTypeSupported.

// Lựa chọn UX (docs/research/playback-method.md §7): timeout chống treo UI khi dò decodingInfo lúc vào Room.
export const DIRECT_PLAY_PROBE_TIMEOUT_MS = 2_000;

export type PlaybackMethod = "directPlay" | "directPlayStatic" | "remux" | "transcodeAudio" | "transcodeVideo";

export type TrackProbeInput = {
  container: "mp4" | "webm" | "mkv";
  videoSupported: boolean;
  audioSupported: boolean;
  needsDynamicTrackOrSubs: boolean;
  audioLosslessSource: boolean;
};

export type PlaybackMethodDecision = {
  method: PlaybackMethod;
  reason: string;
};

export type CodecProbeSpec = {
  id: string;
  label: string;
  kind: "video" | "audio";
  config: MediaDecodingConfiguration;
};

export type CodecProbeResult = {
  id: string;
  label: string;
  kind: "video" | "audio";
  supported: boolean;
  smooth: boolean;
  powerEfficient: boolean;
};

export type ViewerCapabilityReport = {
  checkedAtMs: number;
  usedFallbackApi: boolean;
  mseMp4: boolean;
  mseWebm: boolean;
  mseMkv: boolean;
  video: CodecProbeResult[];
  audio: CodecProbeResult[];
  summary: string;
};

export const VIEWER_PROBE_SPECS: readonly CodecProbeSpec[] = [
  {
    id: "h264-sdr",
    label: "H.264 SDR",
    kind: "video",
    config: {
      type: "media-source",
      video: {
        contentType: 'video/mp4; codecs="avc1.640028"',
        width: 1920,
        height: 1080,
        bitrate: 8_000_000,
        framerate: 24,
      },
    },
  },
  {
    id: "hevc-hdr10",
    label: "HEVC HDR10",
    kind: "video",
    config: {
      type: "media-source",
      video: {
        contentType: 'video/mp4; codecs="hvc1.2.4.L150.B0"',
        width: 3840,
        height: 2160,
        bitrate: 25_000_000,
        framerate: 24,
        transferFunction: "pq",
        colorGamut: "rec2020",
      },
    },
  },
  {
    id: "av1-sdr",
    label: "AV1 SDR",
    kind: "video",
    config: {
      type: "media-source",
      video: {
        contentType: 'video/mp4; codecs="av01.0.08M.08"',
        width: 1920,
        height: 1080,
        bitrate: 6_000_000,
        framerate: 24,
      },
    },
  },
  {
    id: "aac-6ch",
    label: "AAC 5.1",
    kind: "audio",
    config: {
      type: "media-source",
      audio: {
        contentType: 'audio/mp4; codecs="mp4a.40.2"',
        channels: "6",
        bitrate: 640_000,
        samplerate: 48_000,
      },
    },
  },
  {
    id: "flac-8ch",
    label: "FLAC 7.1",
    kind: "audio",
    config: {
      type: "media-source",
      audio: {
        contentType: 'audio/mp4; codecs="flac"',
        channels: "8",
        bitrate: 4_500_000,
        samplerate: 48_000,
      },
    },
  },
  {
    id: "ac3-6ch",
    label: "AC-3 5.1",
    kind: "audio",
    config: {
      type: "media-source",
      audio: {
        contentType: 'audio/mp4; codecs="ac-3"',
        channels: "6",
        bitrate: 640_000,
        samplerate: 48_000,
      },
    },
  },
];

// Bảng quyết định Playback Method theo docs/research/playback-method.md §4.
export function decidePlaybackMethod(track: TrackProbeInput): PlaybackMethodDecision {
  if (!track.videoSupported) {
    return { method: "transcodeVideo", reason: "Trình duyệt trên máy này không giải mã được codec hình của nguồn." };
  }
  if (!track.audioSupported) {
    const targetAudio = track.audioLosslessSource ? "FLAC nhiều kênh" : "AAC nhiều kênh";
    return {
      method: "transcodeAudio",
      reason: `Trình duyệt không giải mã được track âm thanh gốc; chuyển sang ${targetAudio}.`,
    };
  }
  if (track.container === "mkv") {
    if (track.needsDynamicTrackOrSubs) {
      return {
        method: "remux",
        reason: "MKV không đi qua MSE; Remux sang fragmented MP4 (giữ nguyên hình và tiếng).",
      };
    }
    return {
      method: "directPlayStatic",
      reason: "MKV phát tĩnh trực tiếp khi không cần đổi track/phụ đề động qua MSE.",
    };
  }
  return { method: "directPlay", reason: "Trình duyệt giải mã trực tiếp cả hình và tiếng gốc." };
}

export type MediaCapabilitiesLike = {
  decodingInfo: (configuration: MediaDecodingConfiguration) => Promise<{
    supported: boolean;
    smooth: boolean;
    powerEfficient: boolean;
  }>;
};

export type MediaSourceLike = {
  isTypeSupported: (mimeType: string) => boolean;
};

export async function probeViewerCapabilities(options?: {
  mediaCapabilities?: MediaCapabilitiesLike | null;
  mediaSource?: MediaSourceLike | null;
  timeoutMs?: number;
  now?: () => number;
}): Promise<ViewerCapabilityReport> {
  const now = options?.now ?? Date.now;
  const timeoutMs = options?.timeoutMs ?? DIRECT_PLAY_PROBE_TIMEOUT_MS;
  const mediaCapabilities =
    options?.mediaCapabilities !== undefined
      ? options.mediaCapabilities
      : typeof navigator !== "undefined" && "mediaCapabilities" in navigator
        ? navigator.mediaCapabilities
        : null;
  const mediaSource =
    options?.mediaSource !== undefined ? options.mediaSource : typeof MediaSource !== "undefined" ? MediaSource : null;

  const mseMp4 = Boolean(mediaSource?.isTypeSupported('video/mp4; codecs="avc1.640028, mp4a.40.2"'));
  const mseWebm = Boolean(mediaSource?.isTypeSupported('video/webm; codecs="vp09.00.10.08, opus"'));
  const mseMkv = Boolean(mediaSource?.isTypeSupported('video/x-matroska; codecs="avc1.640028"'));

  const runProbe = async (spec: CodecProbeSpec): Promise<CodecProbeResult> => {
    if (!mediaCapabilities) {
      return {
        id: spec.id,
        label: spec.label,
        kind: spec.kind,
        supported: false,
        smooth: false,
        powerEfficient: false,
      };
    }
    try {
      const info = await mediaCapabilities.decodingInfo(spec.config);
      return {
        id: spec.id,
        label: spec.label,
        kind: spec.kind,
        supported: Boolean(info.supported),
        smooth: Boolean(info.smooth),
        powerEfficient: Boolean(info.powerEfficient),
      };
    } catch {
      return {
        id: spec.id,
        label: spec.label,
        kind: spec.kind,
        supported: false,
        smooth: false,
        powerEfficient: false,
      };
    }
  };

  let timerId: ReturnType<typeof setTimeout> | undefined;
  const results = await Promise.race([
    Promise.all(VIEWER_PROBE_SPECS.map(runProbe)),
    new Promise<CodecProbeResult[]>((resolve) => {
      timerId = setTimeout(() => {
        resolve(
          VIEWER_PROBE_SPECS.map((spec) => ({
            id: spec.id,
            label: spec.label,
            kind: spec.kind,
            supported: false,
            smooth: false,
            powerEfficient: false,
          })),
        );
      }, timeoutMs);
    }),
  ]);
  if (timerId !== undefined) {
    clearTimeout(timerId);
  }

  const video = results.filter((r) => r.kind === "video");
  const audio = results.filter((r) => r.kind === "audio");
  const supportedVideos = video.filter((r) => r.supported).map((r) => r.label);
  const supportedAudios = audio.filter((r) => r.supported).map((r) => r.label);

  return {
    checkedAtMs: now(),
    usedFallbackApi: mediaCapabilities === null,
    mseMp4,
    mseWebm,
    mseMkv,
    video,
    audio,
    summary: `Hình: ${supportedVideos.join(", ") || "chưa rõ"} · Tiếng: ${supportedAudios.join(", ") || "chưa rõ"} · MSE MP4: ${mseMp4 ? "có" : "không"}`,
  };
}
