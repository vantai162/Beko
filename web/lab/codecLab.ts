// Ma trận codec cho #51: so ba API dò khả năng phát (`canPlayType`, `MediaSource.isTypeSupported`,
// `navigator.mediaCapabilities.decodingInfo`) trên cùng một danh sách tổ hợp codec/container/HDR/kênh. Kết quả là JSON
// thô; docs/research/scripts/codec-matrix.sh chạy trang này trong Chrome và Edge rồi gộp lại.
// `canPlayType` chỉ nhận MIME; `isTypeSupported` trả lời được "MSE có nhận không"; `decodingInfo` là API duy nhất nhận
// khả năng phần cứng (độ phân giải, fps, bitrate, HDR, số kênh) nên là nguồn chính cho Playback Method.
type DecodingVerdict = { supported: boolean; smooth: boolean; powerEfficient: boolean };

type Verdict = {
  canPlayType: string;
  mse: boolean | null;
  decodingInfo: DecodingVerdict | null;
  decodingInfoMse: DecodingVerdict | null;
  error: string | null;
};

type Probe = {
  id: string;
  kind: "video" | "audio";
  container: string;
  contentType: string;
  channels?: number;
  verdict: Verdict;
};

type LabResult = {
  userAgent: string;
  brands: string;
  platform: string;
  probes: Probe[];
};

declare global {
  var codecLab: Promise<LabResult>;
}

const video = document.createElement("video");

function mseSupport(mime: string): boolean | null {
  if (typeof MediaSource === "undefined") {
    return null;
  }
  try {
    return MediaSource.isTypeSupported(mime);
  } catch {
    return null;
  }
}

// decodingInfo ném TypeError khi contentType sai cú pháp; ghi lại để phân biệt "không hỗ trợ" với "khai sai".
async function decodingInfo(
  config: MediaDecodingConfiguration,
): Promise<(DecodingVerdict & { error?: string }) | null> {
  if (!navigator.mediaCapabilities) {
    return null;
  }
  try {
    const info = await navigator.mediaCapabilities.decodingInfo(config);
    return { supported: info.supported, smooth: info.smooth, powerEfficient: info.powerEfficient };
  } catch (error) {
    return { supported: false, smooth: false, powerEfficient: false, error: String(error) };
  }
}

async function probeVideo(
  id: string,
  contentType: string,
  size: { width: number; height: number },
  options: { framerate?: number; bitrate?: number; transferFunction?: TransferFunction; colorGamut?: ColorGamut } = {},
): Promise<Probe> {
  const mime = contentType.split(";")[0];
  const container = mime === "video/x-matroska" ? "mkv" : mime === "video/webm" ? "webm" : "mp4";
  const videoConfig: VideoConfiguration = {
    contentType,
    width: size.width,
    height: size.height,
    framerate: options.framerate ?? 23.976,
    bitrate: options.bitrate ?? 20_000_000,
    ...(options.transferFunction ? { transferFunction: options.transferFunction } : {}),
    ...(options.colorGamut ? { colorGamut: options.colorGamut } : {}),
  };
  const info = await decodingInfo({ type: "file", video: videoConfig });
  const mseContentType = container === "mkv" ? contentType.replace("video/x-matroska", "video/mp4") : contentType;
  const infoMse = await decodingInfo({
    type: "media-source",
    video: { ...videoConfig, contentType: mseContentType },
  });
  return {
    id,
    kind: "video",
    container,
    contentType,
    verdict: {
      canPlayType: video.canPlayType(contentType),
      mse: mseSupport(contentType),
      decodingInfo: info && { supported: info.supported, smooth: info.smooth, powerEfficient: info.powerEfficient },
      decodingInfoMse: infoMse && {
        supported: infoMse.supported,
        smooth: infoMse.smooth,
        powerEfficient: infoMse.powerEfficient,
      },
      error: info?.error ?? infoMse?.error ?? null,
    },
  };
}

async function probeAudio(
  id: string,
  contentType: string,
  channels: number,
  options: { bitrate?: number } = {},
): Promise<Probe> {
  const mime = contentType.split(";")[0];
  const container = mime.includes("matroska") ? "mkv" : mime.startsWith("audio/") ? "audio" : "mp4";
  const audioConfig: AudioConfiguration = {
    contentType,
    channels: String(channels),
    samplerate: 48_000,
    bitrate: options.bitrate ?? 640_000,
  };
  const info = await decodingInfo({ type: "file", audio: audioConfig });
  const mseContentType = container === "mkv" ? contentType.replace("audio/x-matroska", "audio/mp4") : contentType;
  const infoMse = await decodingInfo({
    type: "media-source",
    audio: { ...audioConfig, contentType: mseContentType },
  });
  return {
    id,
    kind: "audio",
    container,
    contentType,
    channels,
    verdict: {
      canPlayType: video.canPlayType(contentType),
      mse: mseSupport(contentType),
      decodingInfo: info && { supported: info.supported, smooth: info.smooth, powerEfficient: info.powerEfficient },
      decodingInfoMse: infoMse && {
        supported: infoMse.supported,
        smooth: infoMse.smooth,
        powerEfficient: infoMse.powerEfficient,
      },
      error: info?.error ?? infoMse?.error ?? null,
    },
  };
}

const uhd = { width: 3840, height: 2160 };
const hd = { width: 1920, height: 1080 };

async function run(): Promise<LabResult> {
  const probes: Probe[] = [];

  // --- hình: codec x container ---
  const videoCodecs = [
    { id: "h264", codec: "avc1.640028" },
    { id: "hevc", codec: "hvc1.2.4.L120.B0" },
    { id: "av1", codec: "av01.0.08M.08" },
    { id: "vp9", codec: "vp09.00.10.08" },
  ];
  for (const { id, codec } of videoCodecs) {
    for (const [container, mime] of [
      ["mp4", "video/mp4"],
      ["webm", "video/webm"],
      ["mkv", "video/x-matroska"],
    ] as const) {
      if (container === "webm" && (id === "h264" || id === "hevc")) {
        continue;
      }
      probes.push(await probeVideo(`${id}-${container}`, `${mime}; codecs="${codec}"`, hd));
    }
  }

  // --- hình: HDR (đủ tham số màu primaries/transfer/matrix cho AV1/VP9 theo chuẩn ISOBMFF/WebM) ---
  for (const [id, sdrCodec, pqCodec, hlgCodec] of [
    ["hevc", "hvc1.2.4.L150.B0", "hvc1.2.4.L150.B0", "hvc1.2.4.L150.B0"],
    ["av1", "av01.0.09M.10", "av01.0.09M.10.0.110.09.16.09.0", "av01.0.09M.10.0.110.09.18.09.0"],
    ["vp9", "vp09.02.10.10", "vp09.02.10.10.01.09.16.09.00", "vp09.02.10.10.01.09.18.09.00"],
  ] as const) {
    probes.push(await probeVideo(`${id}-hdr10-sdr-container`, `video/mp4; codecs="${sdrCodec}"`, uhd));
    probes.push(
      await probeVideo(`${id}-hdr10-pq-bt2020`, `video/mp4; codecs="${pqCodec}"`, uhd, {
        transferFunction: "pq",
        colorGamut: "rec2020",
      }),
    );
    probes.push(
      await probeVideo(`${id}-hlg-bt2020`, `video/mp4; codecs="${hlgCodec}"`, uhd, {
        transferFunction: "hlg",
        colorGamut: "rec2020",
      }),
    );
  }
  probes.push(await probeVideo("dolby-vision-profile5", 'video/mp4; codecs="dvhe.05.07"', uhd));
  probes.push(await probeVideo("dolby-vision-profile8", 'video/mp4; codecs="dvh1.08.07"', uhd));
  probes.push(await probeVideo("dolby-vision-mkv", 'video/x-matroska; codecs="dvh1.08.07"', uhd));

  // --- hình: 4K so 1080p, để thấy decodingInfo phụ thuộc độ phân giải ---
  probes.push(await probeVideo("hevc-4k", 'video/mp4; codecs="hvc1.2.4.L150.B0"', uhd));
  probes.push(await probeVideo("hevc-1080p", 'video/mp4; codecs="hvc1.2.4.L120.B0"', hd));

  // --- hình: fps cao và độ phân giải lớn, để thấy decodingInfo có chặn theo tài nguyên không ---
  probes.push(await probeVideo("h264-60fps", 'video/mp4; codecs="avc1.640028"', hd, { framerate: 60 }));
  probes.push(await probeVideo("h264-120fps", 'video/mp4; codecs="avc1.640028"', hd, { framerate: 120 }));
  probes.push(await probeVideo("av1-4k", 'video/mp4; codecs="av01.0.09M.10"', uhd));
  probes.push(await probeVideo("hevc-8k", 'video/mp4; codecs="hvc1.2.4.L180.B0"', { width: 7680, height: 4320 }));
  probes.push(await probeVideo("av1-8k", 'video/mp4; codecs="av01.0.12M.10"', { width: 7680, height: 4320 }));

  // --- âm thanh: codec x kênh ---
  const audioCodecs = [
    { id: "aac", codec: "mp4a.40.2" },
    { id: "ac3", codec: "ac-3" },
    { id: "eac3", codec: "ec-3" },
    { id: "opus", codec: "opus" },
    { id: "flac", codec: "flac" },
    { id: "dts", codec: "dtsc" },
    { id: "dts-hd", codec: "dtsh" },
    { id: "dtsx", codec: "dtsx" },
    { id: "truehd", codec: "mlpa" },
  ];
  for (const { id, codec } of audioCodecs) {
    for (const channels of [2, 6, 8]) {
      const bitrate = codec === "flac" ? 9_000_000 : codec === "mlpa" || codec.startsWith("dts") ? 4_000_000 : 640_000;
      probes.push(await probeAudio(`${id}-${channels}ch-mp4`, `audio/mp4; codecs="${codec}"`, channels, { bitrate }));
    }
    probes.push(await probeAudio(`${id}-6ch-mkv`, `audio/x-matroska; codecs="${codec}"`, 6));
  }

  return {
    userAgent: navigator.userAgent,
    brands:
      (
        navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[]; platform: string } }
      ).userAgentData?.brands
        .map((b) => `${b.brand} ${b.version}`)
        .join(", ") ?? "",
    platform:
      (navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform,
    probes,
  };
}

globalThis.codecLab = run();
void globalThis.codecLab.then((result) => {
  document.getElementById("out")!.textContent = JSON.stringify(result, null, 2);
});
