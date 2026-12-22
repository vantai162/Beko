// Lab cho #105: chạy đúng đường quyết định thật (probe.ts + capability.ts) trong trình duyệt thật và in ra Playback
// Method cho các track mẫu, để so Chrome với Edge bằng code thay vì "nhìn thấy đúng". docs/research/scripts/
// capability-matrix.mjs mở trang này ở cả hai trình duyệt rồi so kết quả.
import {
  decidePlaybackMethod,
  isDirectPlay,
  playbackMethodLabel,
  trackProbe,
  type FileCapability,
  type TrackProbe,
} from "~/lib/playback/capability";
import { detectDisplayHdr, probeFile, probeTrack, trackMime } from "~/lib/playback/probe";

type Row = {
  id: string;
  kind: TrackProbe["kind"];
  codec: string;
  container: TrackProbe["container"];
  channels: number | null;
  mime: string;
  supported: boolean | null;
  smooth: boolean | null;
  invalidContentType: string | null;
  mse: boolean | null;
  hdrMode: string;
  method: string;
  direct: boolean;
  reason: string;
};

type LabResult = {
  userAgent: string;
  rows: Row[];
  fileDecision: { method: string; reason: string };
};

declare global {
  var capabilityLab: Promise<LabResult>;
}

// Cùng một bộ track cho cả hai trình duyệt; chỗ khác nhau duy nhất phải là khả năng phát của trình duyệt.
const VIDEO_H264 = trackProbe({ kind: "video", codec: "avc1.640028", container: "mp4", width: 1920, height: 1080 });
const AUDIO_TRACKS = [
  { id: "aac-6ch", probe: trackProbe({ kind: "audio", codec: "mp4a.40.2", container: "mp4", channels: 6 }) },
  { id: "ac3-6ch", probe: trackProbe({ kind: "audio", codec: "ac-3", container: "mp4", channels: 6 }) },
  { id: "eac3-6ch", probe: trackProbe({ kind: "audio", codec: "ec-3", container: "mp4", channels: 6 }) },
  { id: "dts-6ch", probe: trackProbe({ kind: "audio", codec: "dtsc", container: "mp4", channels: 6 }) },
  { id: "truehd-8ch", probe: trackProbe({ kind: "audio", codec: "mlpa", container: "mp4", channels: 8 }) },
  { id: "flac-8ch", probe: trackProbe({ kind: "audio", codec: "flac", container: "mp4", channels: 8 }) },
  // Dolby Vision: cả Chrome và Edge đều không phát được ([R0] playback-method.md mục 2.2).
  {
    id: "dv-profile8",
    probe: trackProbe({ kind: "video", codec: "dvh1.08.07", container: "mp4", hdr: "dolbyVision" }),
  },
  // HDR10 bằng HEVC / AV1 / VP9: chuỗi codec HDR đủ tham số màu (#128).
  {
    id: "hevc-hdr10",
    probe: trackProbe({ kind: "video", codec: "hvc1.2.4.L150.B0", container: "mp4", hdr: "hdr10" }),
  },
  {
    id: "av1-hdr10",
    probe: trackProbe({ kind: "video", codec: "av01.0.09M.10", container: "mp4", hdr: "hdr10" }),
  },
  {
    id: "vp9-hdr10",
    probe: trackProbe({ kind: "video", codec: "vp09.02.10.10", container: "mp4", hdr: "hdr10" }),
  },
] as const;

async function run(): Promise<LabResult> {
  const displayHdr = detectDisplayHdr();
  const rows: Row[] = [];
  for (const { id, probe } of AUDIO_TRACKS) {
    const capability = await probeTrack(probe, undefined, { decodingType: "media-source" });
    const verdict = capability.verdict;
    const file: FileCapability = {
      container: probe.container,
      video: probe.kind === "video" ? capability : { probe: VIDEO_H264, verdict: { kind: "unavailable" } },
      audio: probe.kind === "audio" ? capability : null,
      mseSupported: typeof MediaSource === "undefined" ? null : MediaSource.isTypeSupported(trackMime(probe)),
      needsMse: true,
      displayHdr,
    };
    const decision = decidePlaybackMethod(file);
    rows.push({
      id,
      kind: probe.kind,
      codec: probe.codec,
      container: probe.container,
      channels: probe.channels,
      mime: trackMime(probe),
      supported: verdict.kind === "supported" ? true : verdict.kind === "unsupported" ? false : null,
      smooth: verdict.kind === "supported" ? verdict.smooth : null,
      invalidContentType: verdict.kind === "invalidContentType" ? verdict.message : null,
      mse: file.mseSupported,
      hdrMode: decision.hdr.mode,
      method: playbackMethodLabel(decision.method),
      direct: isDirectPlay(decision.method),
      reason: decision.reason,
    });
  }

  // File MKV đầy đủ: kiểm luôn nhánh Remux bằng đường thật.
  const file = await probeFile({ container: "mkv", video: VIDEO_H264, audio: AUDIO_TRACKS[0].probe, needsMse: true });
  const fileDecision = decidePlaybackMethod(file);

  return {
    userAgent: navigator.userAgent,
    rows,
    fileDecision: { method: playbackMethodLabel(fileDecision.method), reason: fileDecision.reason },
  };
}

globalThis.capabilityLab = run();
void globalThis.capabilityLab.then((result) => {
  document.getElementById("out")!.textContent = JSON.stringify(result, null, 2);
});
