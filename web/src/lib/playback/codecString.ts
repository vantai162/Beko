import type { SourceMediaVideo } from "~/lib/contracts";
import type { HdrKind } from "~/lib/playback/capability";

// Chuỗi `codecs=` thật của track hình, dựng từ profile, level và pixFmt mà ffprobe trả. Gán cứng một chuỗi cho mọi file
// làm H.264 10-bit (hay gặp ở anime) bị dò như 8-bit. Hàm thuần.

type VideoCodecInput = Pick<SourceMediaVideo, "codec" | "pixFmt" | "profile" | "level">;

// profile_idc + constraint flags (ISO/IEC 14496-15, RFC 6381); tên như ffprobe trả.
const H264_PROFILES: Record<string, string> = {
  "Constrained Baseline": "42E0",
  Baseline: "4200",
  Main: "4D40",
  High: "6400",
  "High 10": "6E00",
  "High 4:2:2": "7A00",
  "High 4:4:4 Predictive": "F400",
};
const H264_DEFAULT_LEVEL = 40;
// general_level_idc của HEVC là 30 × level: 120 là 4.0, 150 là 5.0.
const HEVC_DEFAULT_LEVEL = { sdr: 120, hdr: 150 };

function bitDepth(pixFmt: string): 8 | 10 | 12 {
  if (/12(le|be)$/.test(pixFmt)) return 12;
  return /10(le|be)$/.test(pixFmt) ? 10 : 8;
}

const twoDigits = (value: number) => String(value).padStart(2, "0");

export function videoCodecString(video: VideoCodecInput, hdr: HdrKind): string {
  const codec = video.codec.trim().toLowerCase();
  const depth = bitDepth(video.pixFmt);
  // ffprobe trả level âm (-99) khi không biết.
  const level = video.level !== undefined && video.level > 0 ? video.level : null;
  const highDepth = depth > 8 || hdr !== "sdr";
  switch (codec) {
    case "h264":
    case "avc":
    case "avc1": {
      const profile = H264_PROFILES[video.profile ?? ""] ?? (depth > 8 ? "6E00" : "6400");
      return `avc1.${profile}${(level ?? H264_DEFAULT_LEVEL).toString(16).toUpperCase().padStart(2, "0")}`;
    }
    case "hevc":
    case "h265":
    case "hev1":
    case "hvc1": {
      const hevcLevel = level ?? (hdr === "sdr" ? HEVC_DEFAULT_LEVEL.sdr : HEVC_DEFAULT_LEVEL.hdr);
      if (video.profile === "Rext" || depth === 12) {
        return `hvc1.4.10.L${hevcLevel}.B0`;
      }
      return highDepth ? `hvc1.2.4.L${hevcLevel}.B0` : `hvc1.1.6.L${hevcLevel}.B0`;
    }
    case "av1":
    case "av01": {
      const profile = video.profile === "Professional" ? 2 : video.profile === "High" ? 1 : 0;
      const seqLevel = level ?? (hdr === "sdr" ? 8 : 9);
      return `av01.${profile}.${twoDigits(seqLevel)}M.${twoDigits(highDepth ? Math.max(depth, 10) : 8)}`;
    }
    case "vp9":
    case "vp09":
      return highDepth ? `vp09.02.${twoDigits(level ?? 10)}.10` : `vp09.00.${twoDigits(level ?? 41)}.08`;
    default:
      return codec;
  }
}
