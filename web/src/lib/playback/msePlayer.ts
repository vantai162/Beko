import type { PlaybackSegments, SegmentTrack } from "~/lib/contracts";
import { releaseVideo, type MediaPlayer, type PlayerEvents, type RoomTarget } from "~/lib/playback/mediaPlayer";
import { createSegmentClient } from "~/lib/playback/segmentClient";
import { createTrackFeeder, type TrackFeeder, type TrackSink } from "~/lib/playback/trackFeeder";

export type MsePlayerOptions = {
  root: string;
  segments: PlaybackSegments;
  videoMime: string;
  // null: không có tiếng.
  audioMime: string | null;
};

const HAVE_CURRENT_DATA = 2;
// Vào đúng cuối phim vẫn phải có một đoạn để hiện hình.
const END_GUARD_MS = 1_000;

// Một thao tác mỗi lúc: SourceBuffer ném lỗi nếu gọi khi đang updating.
function sinkFor(mediaSource: MediaSource, buffer: SourceBuffer): TrackSink {
  const run = (operation: () => void) =>
    new Promise<void>((resolve, reject) => {
      const done = (settle: () => void) => {
        buffer.removeEventListener("updateend", onEnd);
        buffer.removeEventListener("error", onError);
        settle();
      };
      const onEnd = () => done(resolve);
      const onError = () => done(() => reject(new Error("Trình duyệt không đọc được đoạn video.")));
      buffer.addEventListener("updateend", onEnd);
      buffer.addEventListener("error", onError);
      try {
        operation();
      } catch (error) {
        done(() => reject(error));
      }
    });
  return {
    append: (data) => run(() => buffer.appendBuffer(data)),
    remove: async (fromMs, toMs) => {
      const from = Math.max(0, fromMs / 1000);
      const to = toMs / 1000;
      if (to > from && from < mediaSource.duration) {
        await run(() => buffer.remove(from, to));
      }
    },
    reset: () => {
      if (mediaSource.readyState === "open") {
        buffer.abort();
      }
    },
  };
}

// Remux và Transcode: hình và tiếng là hai SourceBuffer, nạp độc lập (docs/adr/0003).
export function createMsePlayer({ root, segments, videoMime, audioMime }: MsePlayerOptions): MediaPlayer {
  let detach = () => undefined as void;
  let prepare: MediaPlayer["prepare"] = () => undefined;

  const attach = (video: HTMLVideoElement, events: PlayerEvents) => {
    const mediaSource = new MediaSource();
    const url = URL.createObjectURL(mediaSource);
    const feeders: TrackFeeder[] = [];
    const clamp = (positionMs: number) => Math.max(0, Math.min(positionMs, segments.durationMs - END_GUARD_MS));
    let { seq } = events.start();
    // Vị trí sắp nhảy tới; null khi đang phát tại chỗ.
    let pending: number | null = null;
    let failed = false;

    const currentMs = () => video.currentTime * 1000;
    const load = (positionMs: number) => {
      for (const feeder of feeders) {
        if (!feeder.covers(positionMs)) {
          feeder.seekTo(positionMs, seq);
        }
      }
    };
    // Chrome chờ mãi ở chỗ mà một track không có dữ liệu: nhảy tới chỗ có, rồi Drift Correction lo phần lệch với phòng.
    const leaveGap = () => {
      const positionMs = pending ?? currentMs();
      const gapEndMs = Math.max(...feeders.map((feeder) => feeder.gapEndMs(positionMs) ?? 0));
      if (gapEndMs <= positionMs) {
        return;
      }
      if (video.readyState === 0) {
        pending = gapEndMs;
      } else if (video.readyState < HAVE_CURRENT_DATA) {
        video.currentTime = gapEndMs / 1000;
      }
    };
    const fail = (reason: string, decode: boolean) => {
      if (!failed) {
        failed = true;
        feeders.forEach((feeder) => feeder.stop());
        events.onError({ reason, decode });
      }
    };
    const finishWhenEnded = () => {
      const idle = Array.from(mediaSource.sourceBuffers).every((buffer) => !buffer.updating);
      if (feeders.every((feeder) => feeder.ended()) && idle && mediaSource.readyState === "open") {
        mediaSource.endOfStream();
      }
    };

    const onOpen = () => {
      URL.revokeObjectURL(url);
      const tracks: Array<[SegmentTrack, string]> = [];
      if (segments.hasVideo) {
        tracks.push(["video", videoMime]);
      }
      if (audioMime !== null) {
        tracks.push(["audio", audioMime]);
      }
      try {
        const buffers = tracks.map(([track, mime]) => ({ track, buffer: mediaSource.addSourceBuffer(mime) }));
        // Đặt trước khi nạp: luồng không khai thời lượng, để Infinity thì Chrome bỏ qua cú seek ra ngoài phần đã tải.
        mediaSource.duration = segments.durationMs / 1000;
        for (const { track, buffer } of buffers) {
          buffer.timestampOffset = segments.timestampOffsetMs / 1000;
          feeders.push(
            createTrackFeeder({
              client: createSegmentClient(root, track, (input, init) => fetch(input, init)),
              sink: sinkFor(mediaSource, buffer),
              currentMs,
              focusMs: () => pending ?? currentMs(),
              sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
              onOutOfWindow: events.onOutOfWindow,
              onEnd: finishWhenEnded,
              onGap: leaveGap,
              onError: fail,
              onSlow: track === "video" ? events.onSlow : () => undefined,
            }),
          );
        }
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error), true);
        return;
      }
      const target = events.start();
      seq = target.seq;
      pending = clamp(target.positionMs);
      feeders.forEach((feeder) => feeder.seekTo(pending!, seq));
    };
    // Trước khi có metadata, gán currentTime không tạo cú seek nào.
    const onMetadata = () => {
      if (pending !== null) {
        video.currentTime = pending / 1000;
      }
    };
    const onSeeking = () => {
      pending = null;
      load(clamp(currentMs()));
      leaveGap();
    };

    mediaSource.addEventListener("sourceopen", onOpen, { once: true });
    video.addEventListener("loadedmetadata", onMetadata);
    video.addEventListener("seeking", onSeeking);
    video.src = url;

    prepare = (target: RoomTarget) => {
      seq = Math.max(seq, target.seq);
      const positionMs = clamp(target.positionMs);
      if (feeders.length === 0 || feeders.every((feeder) => feeder.buffered(positionMs))) {
        return;
      }
      pending = positionMs;
      load(positionMs);
      feeders.forEach((feeder) => feeder.wake());
      // Chưa có hình nào ở chỗ cũ: chuyển hẳn sang chỗ mới, nếu không Joining chờ một frame không bao giờ tới.
      if (video.readyState > 0 && video.readyState < HAVE_CURRENT_DATA) {
        video.currentTime = positionMs / 1000;
      }
    };
    detach = () => {
      feeders.forEach((feeder) => feeder.stop());
      mediaSource.removeEventListener("sourceopen", onOpen);
      video.removeEventListener("loadedmetadata", onMetadata);
      video.removeEventListener("seeking", onSeeking);
      URL.revokeObjectURL(url);
      releaseVideo(video);
    };
  };

  return {
    attach,
    prepare: (target) => prepare(target),
    detach: () => {
      detach();
      detach = () => undefined;
      prepare = () => undefined;
    },
  };
}
