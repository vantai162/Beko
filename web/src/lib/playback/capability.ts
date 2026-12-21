// Quyết định Playback Method cho từng Viewer, từng track (quality.md mục 7, 10, 15) theo bảng quyết định mục 4 của
// docs/research/playback-method.md (#51) và số đo [R0] ở đó. Hàm thuần: không React, không đọc User-Agent, không gọi
// API trình duyệt. Phía đo khả năng phát (probe.ts) chạy API rồi truyền kết quả vào đây, nên quyết định test được mà
// không cần trình duyệt và cùng một file cho ra kết quả khác nhau trên Chrome/Edge chỉ vì khả năng phát khác nhau.

export type ContainerKind = "mp4" | "webm" | "mkv";
export type TrackKind = "video" | "audio";

// HDR của track hình; Dolby Vision không giải mã được ở cả Chrome và Edge ([R0] playback-method.md mục 2.2).
export type HdrKind = "sdr" | "hdr10" | "hlg" | "dolbyVision";

export type TrackProbe = {
  kind: TrackKind;
  // Chuỗi dùng trong `codecs=`, vd "avc1.640028", "ac-3", "flac". Rỗng khi chưa biết (chờ Media Analysis).
  codec: string;
  container: ContainerKind;
  hdr: HdrKind;
  channels: number | null;
  width: number | null;
  height: number | null;
  framerate: number | null;
  bitrateBps: number | null;
};

export function trackProbe(probe: Pick<TrackProbe, "kind" | "codec" | "container"> & Partial<TrackProbe>): TrackProbe {
  return {
    hdr: "sdr",
    channels: probe.kind === "audio" ? 2 : null,
    width: null,
    height: null,
    framerate: null,
    bitrateBps: null,
    ...probe,
  };
}

// Kết quả dò khả năng phát của một track. "invalidContentType" là `decodingInfo` ném TypeError vì contentType sai
// cú pháp (playback-method.md mục 3) — khác hẳn "không hỗ trợ", và không được làm vỡ UI.
export type DecodingVerdict =
  | { kind: "supported"; smooth: boolean; powerEfficient: boolean }
  | { kind: "unsupported" }
  | { kind: "invalidContentType"; message: string }
  | { kind: "unavailable" };

export type TrackCapability = { probe: TrackProbe; verdict: DecodingVerdict };

// Đầu vào một file: hai track đã dò, cộng hai câu hỏi chỉ về đường phát (playback-method.md mục 3).
export type FileCapability = {
  container: ContainerKind;
  video: TrackCapability;
  audio: TrackCapability | null;
  // MediaSource.isTypeSupported cho đích phát: khi đã có container đúng thì là chính nó, khi phải Remux thì là
  // fMP4 (playback-method.md §4.2: fMP4 là container đích duy nhất qua MSE mà chở được mọi codec đã đo).
  // Chỉ dùng để chọn MSE hay file tĩnh (quyết định Remux).
  mseSupported: boolean | null;
  // video.canPlayType(mime) khác rỗng: chỉ dùng cho MKV tĩnh và làm fallback khi thiếu mediaCapabilities.
  canPlayStatic: boolean;
  // Cần MSE để seek chính xác, đổi track hay phụ đề động (playback-method.md §4.2).
  needsMse: boolean;
};

export type AudioTarget =
  | { codec: "original"; channels: number; maxBitrateBps: null }
  | { codec: "flac"; channels: number; maxBitrateBps: null }
  | { codec: "aac"; channels: number; maxBitrateBps: number };

export type PlaybackMethod =
  | { kind: "directPlay" }
  | { kind: "directPlayStatic" }
  | { kind: "remux" }
  | { kind: "transcodeAudio"; target: AudioTarget }
  | { kind: "transcodeVideo"; alsoAudio: boolean };

export type PlaybackDecision = { method: PlaybackMethod; reason: string };

// Trần bitrate AAC nhiều kênh (playback-method.md §7, quality.md mục 15 đã chốt con số).
export const AAC_MULTICHANNEL_MAX_BITRATE_BPS = 640_000;
// Số kênh tối đa FLAC/Opus giải mã được trên Chrome và Edge ([R0] playback-method.md mục 2.4).
export const LOSSLESS_MAX_CHANNELS = 8;

// true/false khi biết, null khi không dò được (thiếu mediaCapabilities).
function supported(verdict: DecodingVerdict): boolean | null {
  switch (verdict.kind) {
    case "supported":
      return true;
    case "unsupported":
    case "invalidContentType":
      return false;
    case "unavailable":
      return null;
  }
}

function verdictNote(verdict: DecodingVerdict): string {
  switch (verdict.kind) {
    case "supported":
      return verdict.smooth ? "hỗ trợ" : "hỗ trợ nhưng không mượt";
    case "unsupported":
      return "không hỗ trợ";
    case "invalidContentType":
      return `không dò được (contentType sai cú pháp: ${verdict.message})`;
    case "unavailable":
      return "không dò được (trình duyệt thiếu mediaCapabilities)";
  }
}

// Bảng quyết định mục 4, xét theo thứ tự và dừng ở bước đầu tiên chạy được. Chọn codec đích cho âm thanh theo §4.1.
export function chooseAudioTarget(probe: TrackProbe, audioSupported: boolean, allowLossless: boolean): AudioTarget {
  const channels = probe.channels ?? 2;
  if (audioSupported) {
    return { codec: "original", channels, maxBitrateBps: null };
  }
  if (allowLossless && channels <= LOSSLESS_MAX_CHANNELS) {
    return { codec: "flac", channels, maxBitrateBps: null };
  }
  return { codec: "aac", channels, maxBitrateBps: AAC_MULTICHANNEL_MAX_BITRATE_BPS };
}

export type DecideOptions = {
  // Cho phép FLAC nhiều kênh khi phải transcode âm thanh (tuỳ chọn "Âm thanh lossless", mặc định bật).
  allowLosslessAudio?: boolean;
};

export function decidePlaybackMethod(file: FileCapability, options: DecideOptions = {}): PlaybackDecision {
  const videoState = supported(file.video.verdict);
  const audioState = file.audio === null ? true : supported(file.audio.verdict);
  const allowLossless = options.allowLosslessAudio ?? true;

  if (videoState === false) {
    return {
      method: { kind: "transcodeVideo", alsoAudio: audioState === false },
      reason: `Hình ${verdictNote(file.video.verdict)} trên máy này, phải mã hoá lại hình${
        audioState === false ? " và âm thanh" : ""
      }.`,
    };
  }

  if (audioState === false && file.audio !== null) {
    const target = chooseAudioTarget(file.audio.probe, false, allowLossless);
    return {
      method: { kind: "transcodeAudio", target },
      reason: `Hình phát được nhưng âm thanh ${verdictNote(file.audio.verdict)}; đổi âm thanh sang ${target.codec.toUpperCase()}${
        target.codec === "aac" ? ` ${target.maxBitrateBps! / 1000} kbit/s` : ""
      } (chỉ âm thanh bị mã hoá lại).`,
    };
  }

  if (file.container !== "mkv") {
    return {
      method: { kind: "directPlay" },
      reason:
        videoState === true && audioState === true
          ? "Codec và container đều phát được: giữ nguyên file gốc."
          : "Chưa dò được hết codec nên phát thẳng file; nếu lỗi sẽ chuyển sang mã hoá lại.",
    };
  }

  if (file.canPlayStatic && !file.needsMse) {
    return {
      method: { kind: "directPlayStatic" },
      reason: "MKV phát được nguyên bản và không cần đổi track/phụ đề động: phát tĩnh, seek bằng byte-range.",
    };
  }

  if (file.mseSupported !== false) {
    return {
      method: { kind: "remux" },
      reason:
        "MKV cần MSE (seek chính xác hoặc đổi track động) nhưng codec đã phát được: chỉ đổi vỏ sang fMP4, không mã hoá lại.",
    };
  }

  return {
    method: { kind: "transcodeVideo", alsoAudio: audioState === false },
    reason: "MKV không qua được MSE và không cần thiết phát tĩnh: buộc phải mã hoá lại.",
  };
}

export function playbackMethodLabel(method: PlaybackMethod): string {
  switch (method.kind) {
    case "directPlay":
      return "Direct Play";
    case "directPlayStatic":
      return "Direct Play (file tĩnh)";
    case "remux":
      return "Remux → fMP4";
    case "transcodeAudio":
      return `Transcode âm thanh → ${method.target.codec.toUpperCase()}`;
    case "transcodeVideo":
      return "Transcode hình";
  }
}

export function isDirectPlay(method: PlaybackMethod): boolean {
  return method.kind === "directPlay" || method.kind === "directPlayStatic";
}
