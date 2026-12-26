import type { PlaybackAudioCodec, PlaybackMethodKind, SourceMediaSummary } from "~/lib/contracts";
import { LOSSLESS_MAX_CHANNELS, type PlaybackMethod, type TrackProbe } from "~/lib/playback/capability";
import { trackMime } from "~/lib/playback/probe";

// Gộp quyết định từng track thành một yêu cầu phát cho cả file. Hàm thuần.

export type PlayedTrack = { probe: TrackProbe; method: PlaybackMethod };

export type PlaybackRequest = {
  method: PlaybackMethodKind;
  audioCodec: PlaybackAudioCodec;
  // MIME cho addSourceBuffer; chỉ dùng khi phát bằng MSE.
  videoMime: string;
  audioMime: string;
};

// Chrome báo hỗ trợ AAC 7.1 nhưng từ chối luồng thật (docs/research/media-delivery.md mục 5).
export const MSE_AAC_MAX_CHANNELS = 6;

function audioCodecFor({ probe, method }: PlayedTrack): PlaybackAudioCodec {
  if (method.kind === "transcodeAudio") {
    return method.target.codec === "original" ? "copy" : method.target.codec;
  }
  const channels = probe.channels ?? 2;
  if (probe.codec.startsWith("mp4a") && channels > MSE_AAC_MAX_CHANNELS && !isPlainFile(method)) {
    return channels <= LOSSLESS_MAX_CHANNELS ? "flac" : "aac";
  }
  return "copy";
}

const isPlainFile = (method: PlaybackMethod) => method.kind === "directPlay";

const inFmp4 = (probe: TrackProbe) => trackMime({ ...probe, container: "mp4" });

function audioMimeFor(track: PlayedTrack | null, codec: PlaybackAudioCodec): string {
  if (track === null) {
    return "";
  }
  const codecs = { copy: track.probe.codec, flac: "flac", aac: "mp4a.40.2" };
  return inFmp4({ ...track.probe, codec: codecs[codec] });
}

export function playbackRequestFor(
  media: Pick<SourceMediaSummary, "startTimeMs">,
  video: PlayedTrack,
  audio: PlayedTrack | null,
): PlaybackRequest {
  // Direct Play cần mốc thời gian bắt đầu từ 0: không dựa vào cách trình duyệt tự xử lý start_time.
  const shifted = (media.startTimeMs ?? 0) !== 0;
  const needsMse = shifted || !isPlainFile(video.method) || (audio !== null && !isPlainFile(audio.method));
  const audioCodec =
    audio === null
      ? "copy"
      : audioCodecFor(needsMse && isPlainFile(audio.method) ? { ...audio, method: { kind: "remux" } } : audio);
  const methodKind = (): PlaybackMethodKind => {
    if (video.method.kind === "transcodeVideo") return "transcodeVideo";
    if (audioCodec !== "copy") return "transcodeAudio";
    return needsMse ? "remux" : "directPlay";
  };
  return {
    method: methodKind(),
    audioCodec,
    videoMime: inFmp4(video.probe),
    audioMime: audioMimeFor(audio, audioCodec),
  };
}
