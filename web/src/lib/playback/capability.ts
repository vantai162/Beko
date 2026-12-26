// Quyết định Playback Method cho từng Viewer, từng track (quality.md mục 7, 10, 15) theo bảng quyết định mục 4 của
// docs/research/playback-method.md (#51, cập nhật #128) và số đo [R0] ở đó. Hàm thuần: không React, không đọc
// User-Agent, không gọi API trình duyệt. Phía đo khả năng phát (probe.ts) chạy API rồi truyền kết quả vào đây, nên
// quyết định test được mà không cần trình duyệt và cùng một file cho ra kết quả khác nhau trên Chrome/Edge chỉ vì
// khả năng phát khác nhau.

// "other": container trình duyệt không mở được (AVI, MPEG-TS...), phải đổi vỏ như MKV.
export type ContainerKind = "mp4" | "webm" | "mkv" | "other";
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

// Đầu vào một file: hai track đã dò, khả năng MSE cho đích phát, nhu cầu MSE và khả năng màn hình HDR.
// Không dùng canPlayType trong nhánh quyết định (playback-method.md mục 3, #128).
export type FileCapability = {
  container: ContainerKind;
  video: TrackCapability;
  audio: TrackCapability | null;
  // MediaSource.isTypeSupported cho đích phát: khi đã có container đúng thì là chính nó, khi phải Remux (MKV) thì là
  // fMP4 (playback-method.md §4.2: fMP4 là container đích duy nhất qua MSE mà chở được mọi codec đã đo).
  mseSupported: boolean | null;
  // Cần MSE để tách audio/video, đổi track hoặc seek phân đoạn (playback-method.md §4.2).
  needsMse: boolean;
  // Kết quả matchMedia("(dynamic-range: high)"): true nếu màn hình hỗ trợ HDR, false nếu SDR, null nếu không dò được.
  displayHdr?: boolean | null;
};

export type AudioTarget =
  | { codec: "original"; channels: number; maxBitrateBps: null }
  | { codec: "flac"; channels: number; maxBitrateBps: null }
  | { codec: "aac"; channels: number; maxBitrateBps: number };

export type PlaybackMethod =
  | { kind: "directPlay" }
  | { kind: "remux" }
  | { kind: "transcodeAudio"; target: AudioTarget }
  | { kind: "transcodeVideo"; alsoAudio: boolean };

export type HdrToneMapMode = "none" | "browser" | "server";

// Trạng thái tuỳ chọn Server tone-mapping cho UI bảng "Nguồn và đang phát" (khoá kèm lý do, không ẩn).
export type ServerToneMapOption = {
  available: boolean;
  selected: boolean;
  lockedReason: string | null;
};

export type HdrDecision = {
  sourceHdr: HdrKind;
  displayHdr: boolean | null;
  mode: HdrToneMapMode;
  label: string;
  reason: string;
  serverOption: ServerToneMapOption | null;
};

export function needsRemux(container: ContainerKind): boolean {
  return container === "mkv" || container === "other";
}

export type PlaybackDecision = { method: PlaybackMethod; reason: string; hdr: HdrDecision };

// Trần bitrate AAC nhiều kênh (playback-method.md §7, quality.md mục 15 đã chốt con số).
export const AAC_MULTICHANNEL_MAX_BITRATE_BPS = 640_000;
// Trần bitrate AAC stereo khi mạng yếu (audio-quality-model.md [S17]: 128 kbit/s × 2 kênh).
export const AAC_STEREO_MAX_BITRATE_BPS = 256_000;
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

// Chọn codec đích cho âm thanh theo quality.md mục 15:
// Original → FLAC nhiều kênh (cả nguồn lossless lẫn AC-3/E-AC-3/DTS khi upload cho phép) → AAC nhiều kênh 640 kbit/s
// hoặc AAC stereo khi mạng yếu.
export function chooseAudioTarget(
  probe: TrackProbe,
  audioSupported: boolean,
  allowLossless: boolean,
  lowBandwidth = false,
): AudioTarget {
  const channels = probe.channels ?? 2;
  if (audioSupported) {
    return { codec: "original", channels, maxBitrateBps: null };
  }
  if (lowBandwidth) {
    return { codec: "aac", channels: Math.min(channels, 2), maxBitrateBps: AAC_STEREO_MAX_BITRATE_BPS };
  }
  if (allowLossless && channels <= LOSSLESS_MAX_CHANNELS) {
    return { codec: "flac", channels, maxBitrateBps: null };
  }
  return {
    codec: "aac",
    channels,
    maxBitrateBps: channels >= 6 ? AAC_MULTICHANNEL_MAX_BITRATE_BPS : AAC_STEREO_MAX_BITRATE_BPS,
  };
}

export type DecideOptions = {
  // Cho phép FLAC nhiều kênh khi phải transcode âm thanh (khi upload server cho phép, mặc định bật).
  allowLosslessAudio?: boolean;
  // Mạng yếu: hạ âm thanh không phát được về AAC stereo thay vì FLAC/AAC nhiều kênh.
  lowBandwidth?: boolean;
  // Viewer chủ động chọn Server tone-mapping trên màn SDR (mặc định false -> ưu tiên Browser tone-mapping).
  preferServerToneMap?: boolean;
  // Server có GPU để tone-map HDR theo thời gian thực không.
  serverHasGpu?: boolean;
  // File đã tạo trước bản SDR tone-map sẵn chưa.
  hasPreEncodedSdr?: boolean;
};

function decideHdr(
  sourceHdr: HdrKind,
  displayHdr: boolean | null,
  videoState: boolean | null,
  options: DecideOptions,
): HdrDecision {
  if (sourceHdr === "sdr") {
    return {
      sourceHdr,
      displayHdr,
      mode: "none",
      label: "SDR",
      reason: "Nguồn là SDR, không cần tone-mapping.",
      serverOption: null,
    };
  }

  const serverCanToneMap = Boolean(options.serverHasGpu || options.hasPreEncodedSdr);
  const lockedReason = serverCanToneMap ? null : "Server không có GPU và chưa tạo trước bản SDR.";

  if (sourceHdr === "dolbyVision" || videoState === false) {
    const label = "Server tone-mapping (bắt buộc)";
    const reason =
      sourceHdr === "dolbyVision"
        ? "Trình duyệt không giải mã được Dolby Vision: tự rơi về Server tone-mapping sang SDR."
        : "Trình duyệt không giải mã được luồng 10-bit HDR này: tự rơi về Server tone-mapping sang SDR.";
    return {
      sourceHdr,
      displayHdr,
      mode: "server",
      label,
      reason,
      serverOption: { available: serverCanToneMap, selected: true, lockedReason },
    };
  }

  if (displayHdr === true) {
    return {
      sourceHdr,
      displayHdr,
      mode: "none",
      label: "HDR gốc (màn hình HDR)",
      reason: "Màn hình và trình duyệt đều hỗ trợ HDR: giữ nguyên bitstream gốc, không tone-map.",
      serverOption: null,
    };
  }

  if (options.preferServerToneMap && serverCanToneMap) {
    return {
      sourceHdr,
      displayHdr,
      mode: "server",
      label: "Server tone-mapping (Viewer chọn)",
      reason: "Viewer chủ động chọn Server tone-mapping sang SDR thay vì Browser tone-mapping.",
      serverOption: { available: true, selected: true, lockedReason: null },
    };
  }

  return {
    sourceHdr,
    displayHdr,
    mode: "browser",
    label: "Browser tone-mapping",
    reason:
      "Màn hình SDR, trình duyệt giải mã được 10-bit HDR: mặc định dùng Browser tone-mapping để giữ nguyên bitstream gốc, không tốn GPU server và không thêm độ trễ.",
    serverOption: { available: serverCanToneMap, selected: false, lockedReason },
  };
}

export function decidePlaybackMethod(file: FileCapability, options: DecideOptions = {}): PlaybackDecision {
  const videoState = supported(file.video.verdict);
  const audioState = file.audio === null ? true : supported(file.audio.verdict);
  const allowLossless = options.allowLosslessAudio ?? true;
  const lowBandwidth = options.lowBandwidth ?? false;
  const displayHdr = file.displayHdr ?? null;
  const hdr = decideHdr(file.video.probe.hdr, displayHdr, videoState, options);

  if (videoState === false || hdr.mode === "server") {
    const reason =
      hdr.mode === "server"
        ? `${hdr.reason}${audioState === false ? " Đồng thời mã hoá lại âm thanh." : ""}`
        : `Hình ${verdictNote(file.video.verdict)} trên máy này, phải mã hoá lại hình${
            audioState === false ? " và âm thanh" : ""
          }.`;
    return {
      method: { kind: "transcodeVideo", alsoAudio: audioState === false },
      reason,
      hdr,
    };
  }

  if (audioState === false && file.audio !== null) {
    const target = chooseAudioTarget(file.audio.probe, false, allowLossless, lowBandwidth);
    return {
      method: { kind: "transcodeAudio", target },
      reason: `Hình phát được nhưng âm thanh ${verdictNote(file.audio.verdict)}; đổi âm thanh sang ${target.codec.toUpperCase()}${
        target.codec === "aac" ? ` ${target.channels}ch ${target.maxBitrateBps / 1000} kbit/s` : ` ${target.channels}ch`
      } (chỉ âm thanh bị mã hoá lại).`,
      hdr,
    };
  }

  if (!needsRemux(file.container)) {
    return {
      method: { kind: "directPlay" },
      reason:
        videoState === true && audioState === true
          ? "Codec và container MP4/WebM đều phát được: Direct Play nguyên bản."
          : "Chưa dò được hết codec nên phát thẳng file MP4/WebM; nếu lỗi sẽ chuyển sang mã hoá lại.",
      hdr,
    };
  }

  if (file.mseSupported !== false) {
    return {
      method: { kind: "remux" },
      reason:
        file.container === "other"
          ? "Trình duyệt không mở được container này: Remux → fMP4 (MSE), giữ nguyên hình tiếng gốc."
          : "MKV mặc định Remux → fMP4 (MSE) để tách audio/video, đổi track và seek tin cậy trên file lớn; giữ nguyên hình tiếng gốc.",
      hdr,
    };
  }

  return {
    method: { kind: "transcodeVideo", alsoAudio: audioState === false },
    reason: "File không qua được MSE dưới dạng fMP4: buộc phải mã hoá lại hình.",
    hdr,
  };
}

export function playbackMethodLabel(method: PlaybackMethod): string {
  switch (method.kind) {
    case "directPlay":
      return "Direct Play";
    case "remux":
      return "Remux → fMP4";
    case "transcodeAudio":
      return `Transcode âm thanh → ${method.target.codec.toUpperCase()}`;
    case "transcodeVideo":
      return "Transcode hình";
  }
}

export function isDirectPlay(method: PlaybackMethod): boolean {
  return method.kind === "directPlay";
}
