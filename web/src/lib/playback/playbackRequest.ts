import type { PlaybackAudioCodec, PlaybackMethodKind, SourceMediaSummary } from "~/lib/contracts";
import { LOSSLESS_MAX_CHANNELS, type PlaybackMethod, type TrackProbe } from "~/lib/playback/capability";
import type { VariantStep } from "~/lib/playback/degradeSteps";
import { trackMime } from "~/lib/playback/probe";

// Gộp quyết định từng track thành một yêu cầu phát cho cả file. Hàm thuần.

export type PlayedTrack = { probe: TrackProbe; method: PlaybackMethod };

export type PlaybackRequest = {
  method: PlaybackMethodKind;
  audioCodec: PlaybackAudioCodec;
  // MIME cho addSourceBuffer; chỉ dùng khi phát bằng MSE. videoMime: hình chép nguyên. Tiếng theo cách server cấp.
  videoMime: string;
  audioMimes: Record<PlaybackAudioCodec, string> | null;
};

// Viewer chọn trong hộp thoại, hoặc Beko chọn sau khi trình duyệt không giải mã được.
export type PlaybackChoice =
  { kind: "auto" } | ({ kind: "variant" } & VariantStep) | { kind: "audioOnly" } | { kind: "fallback"; reason: string };

// Bản Transcode hình: H.264 High, level 4.2 đủ cho 1080p60 là mức cao nhất server tạo.
export const TRANSCODED_VIDEO_MIME = 'video/mp4; codecs="avc1.64002a"';

// Chrome báo hỗ trợ AAC 7.1 nhưng từ chối luồng thật (docs/research/media-delivery.md mục 5).
export const MSE_AAC_MAX_CHANNELS = 6;

// Codec mà cả Chrome và Edge đều nhận trong fMP4 qua MSE (media-delivery.md mục 9). File MP4/WebM được dò theo cách phát
// thẳng, nên chép nguyên codec khác vào MSE thì chưa chắc phát được.
const MSE_SAFE_AUDIO = /^(mp4a\.40|flac|opus)/;

const isPlainFile = (method: PlaybackMethod) => method.kind === "directPlay";

function audioCodecFor({ probe, method }: PlayedTrack, viaMse: boolean): PlaybackAudioCodec {
  if (method.kind === "transcodeAudio") {
    return method.target.codec === "original" ? "copy" : method.target.codec;
  }
  const channels = probe.channels ?? 2;
  if (!viaMse) {
    return "copy";
  }
  if (isPlainFile(method) && !MSE_SAFE_AUDIO.test(probe.codec)) {
    return "aac";
  }
  if (probe.codec.startsWith("mp4a") && channels > MSE_AAC_MAX_CHANNELS) {
    return channels <= LOSSLESS_MAX_CHANNELS ? "flac" : "aac";
  }
  return "copy";
}

const inFmp4 = (probe: TrackProbe) => trackMime({ ...probe, container: "mp4" });

export function playbackRequestFor(
  media: Pick<SourceMediaSummary, "startTimeMs">,
  video: PlayedTrack,
  audio: PlayedTrack | null,
): PlaybackRequest {
  // Direct Play cần mốc thời gian bắt đầu từ 0: không dựa vào cách trình duyệt tự xử lý start_time.
  const shifted = (media.startTimeMs ?? 0) !== 0;
  const needsMse = shifted || !isPlainFile(video.method) || (audio !== null && !isPlainFile(audio.method));
  const audioCodec = audio === null ? "copy" : audioCodecFor(audio, needsMse);
  const methodKind = (): PlaybackMethodKind => {
    if (video.method.kind === "transcodeVideo") return "transcodeVideo";
    if (audioCodec !== "copy") return "transcodeAudio";
    return needsMse ? "remux" : "directPlay";
  };
  const audioMime = (codec: string) => (audio ? inFmp4({ ...audio.probe, codec }) : "");
  return {
    method: methodKind(),
    audioCodec,
    videoMime: inFmp4(video.probe),
    audioMimes: audio && { copy: audioMime(audio.probe.codec), flac: audioMime("flac"), aac: audioMime("mp4a.40.2") },
  };
}

// Áp lựa chọn lên yêu cầu mặc định. Direct Play xin tiếng chép nguyên vì không qua MSE; đổi sang cách khác thì đổi sang AAC,
// codec chắc chắn phát được.
export function applyChoice(
  request: PlaybackRequest,
  choice: PlaybackChoice,
): Pick<PlaybackRequest, "method" | "audioCodec"> & { video: VariantStep | null } {
  const { method, audioCodec } = request;
  const mseAudio = method === "directPlay" ? "aac" : audioCodec;
  switch (choice.kind) {
    case "auto":
      return { method, audioCodec, video: null };
    case "variant":
      return { method: "transcodeVideo", audioCodec: mseAudio, video: choice };
    case "audioOnly":
      return { method: "audioOnly", audioCodec: mseAudio, video: null };
    case "fallback":
      // Không biết track nào hỏng, nên không chép nguyên track nào.
      return { method: "transcodeVideo", audioCodec: audioCodec === "copy" ? "aac" : audioCodec, video: null };
  }
}
