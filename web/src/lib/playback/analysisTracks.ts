import type { SourceMediaSummary } from "~/lib/contracts";
import { trackProbe, type ContainerKind, type HdrKind } from "~/lib/playback/capability";
import { videoCodecString } from "~/lib/playback/codecString";
import type { ViewerTrack } from "~/modules/player/player.hooks";

function containerFromFormat(formatName: string, path: string): ContainerKind {
  const lowerFmt = formatName.toLowerCase();
  const lowerPath = path.toLowerCase();
  // ffprobe gọi cả hai là "matroska,webm": chỉ đuôi file phân biệt được.
  if (lowerFmt.includes("matroska")) {
    return lowerPath.endsWith(".webm") ? "webm" : "mkv";
  }
  return lowerFmt.split(",").includes("mp4") ? "mp4" : "other";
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
        codec: videoCodecString(analysis.video, hdr),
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

// Track mà Viewer sẽ thật sự phát: hình và track âm thanh mặc định. Track khác không phát được thì không cản Direct Play.
export function isPlayedTrack(track: { id: string }): boolean {
  return track.id === "video" || track.id === "audio-0";
}
