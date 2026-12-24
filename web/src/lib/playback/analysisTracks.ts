import type { SourceMediaSummary } from "~/lib/contracts";
import { trackProbe, type ContainerKind, type HdrKind } from "~/lib/playback/capability";
import type { ViewerTrack } from "~/modules/player/player.hooks";

function containerFromFormat(formatName: string, path: string): ContainerKind {
  const lowerFmt = formatName.toLowerCase();
  const lowerPath = path.toLowerCase();
  if (lowerPath.endsWith(".mkv") || lowerFmt.includes("matroska")) {
    return "mkv";
  }
  if (lowerPath.endsWith(".webm") || lowerFmt.includes("webm")) {
    return "webm";
  }
  return "mp4";
}

function mapVideoCodec(codec: string, hdr: HdrKind): string {
  const lower = codec.trim().toLowerCase();
  if (lower === "h264" || lower === "avc" || lower === "avc1") {
    return "avc1.640028";
  }
  if (lower === "hevc" || lower === "h265" || lower === "hev1" || lower === "hvc1") {
    return hdr === "sdr" ? "hvc1.1.6.L120.B0" : "hvc1.2.4.L150.B0";
  }
  if (lower === "av1" || lower === "av01") {
    return hdr === "hdr10" || hdr === "hlg" ? "av01.0.09M.10" : "av01.0.08M.08";
  }
  if (lower === "vp9" || lower === "vp09") {
    return hdr === "hdr10" || hdr === "hlg" ? "vp09.02.10.10" : "vp09.00.41.08";
  }
  return lower;
}

function mapAudioCodec(codec: string): string {
  const lower = codec.trim().toLowerCase();
  if (lower === "aac") return "mp4a.40.2";
  if (lower === "ac3" || lower === "ac-3") return "ac-3";
  if (lower === "eac3" || lower === "ec-3") return "ec-3";
  if (lower === "dts" || lower === "dca") return "dts";
  if (lower === "truehd") return "truehd";
  if (lower === "flac") return "flac";
  if (lower === "opus") return "opus";
  return lower;
}

function mapHdrKind(hdr: string): HdrKind {
  switch (hdr) {
    case "hdr10":
      return "hdr10";
    case "hlg":
      return "hlg";
    case "dolbyVision":
      return "dolbyVision";
    default:
      return "sdr";
  }
}

export function tracksFromMediaAnalysis(analysis: SourceMediaSummary): ViewerTrack[] {
  const container = containerFromFormat(analysis.formatName, analysis.path);
  const tracks: ViewerTrack[] = [];

  if (analysis.video) {
    const hdr = mapHdrKind(analysis.video.hdr);
    tracks.push({
      id: "video",
      label: "Hình",
      probe: trackProbe({
        kind: "video",
        codec: mapVideoCodec(analysis.video.codec, hdr),
        container,
        hdr,
        width: analysis.video.width,
        height: analysis.video.height,
        framerate: analysis.fps.trueFps > 0 ? analysis.fps.trueFps : 23.976,
        bitrateBps: analysis.video.bitrateBps > 0 ? analysis.video.bitrateBps : null,
      }),
    });
  }

  analysis.audio.forEach((audio, index) => {
    const suffix = audio.language && audio.language !== "und" ? ` (${audio.language})` : "";
    tracks.push({
      id: `audio-${index}`,
      label: `Âm thanh${analysis.audio.length > 1 ? ` ${index + 1}` : ""}${suffix}`,
      probe: trackProbe({
        kind: "audio",
        codec: mapAudioCodec(audio.codec),
        container,
        channels: audio.channels,
      }),
    });
  });

  return tracks;
}

export function tracksFromPickedFile(file: { name: string }): ViewerTrack[] {
  const lower = file.name.toLowerCase();
  const container: ContainerKind = lower.endsWith(".mkv") ? "mkv" : lower.endsWith(".webm") ? "webm" : "mp4";
  const videoCodec = /hevc|h265/i.test(file.name) ? "hvc1.2.4.L120.B0" : "avc1.640028";
  return [
    { id: "video", label: "Hình", probe: trackProbe({ kind: "video", codec: videoCodec, container }) },
    { id: "audio", label: "Âm thanh", probe: trackProbe({ kind: "audio", codec: "mp4a.40.2", container }) },
  ];
}
