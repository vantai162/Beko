import { useEffect, type RefObject } from "react";
import { videoFailure, type MediaPlayer, type PlayerEvents } from "~/lib/playback/mediaPlayer";

import type { VideoMetadata } from "~/modules/playback/playback.types";

type MediaFileVideoProps = {
  videoRef: RefObject<HTMLVideoElement | null>;
  playerRef: RefObject<MediaPlayer | null>;
  player: MediaPlayer;
  events: PlayerEvents;
  hidden: boolean;
  // Bản xem tạm trong lúc Viewer chưa chọn mức.
  blurred: boolean;
  volume: number;
  // Toàn màn hình: chiếm hết chỗ còn lại của khung thay vì cao theo tỉ lệ hình.
  fill: boolean;
  onMetadata: (metadata: VideoMetadata) => void;
  onLoadedData: () => void;
  onEnded?: () => void;
};

// Lựa chọn UX: nhận ra cảnh nhưng rõ là chưa phải bản để xem.
const PREVIEW_BLUR_PX = 12;
// Lựa chọn UX: chừa chỗ để nút điều khiển vẫn nằm trong màn hình cùng với hình.
const VIDEO_MAX_HEIGHT = "75vh";

export function MediaFileVideo({
  videoRef,
  playerRef,
  player,
  events,
  hidden,
  blurred,
  volume,
  fill,
  onMetadata,
  onLoadedData,
  onEnded,
}: MediaFileVideoProps) {
  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return undefined;
    }
    player.attach(video, events);
    playerRef.current = player;
    return () => {
      playerRef.current = null;
      player.detach();
    };
  }, [events, player, playerRef, videoRef]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = volume;
    }
  }, [videoRef, volume]);

  return (
    <video
      ref={videoRef}
      preload="auto"
      playsInline
      data-testid="media-file-video"
      style={{
        width: "100%",
        objectFit: "contain",
        ...(fill ? { flex: "1 1 0", minHeight: 0 } : { maxHeight: VIDEO_MAX_HEIGHT }),
        visibility: hidden ? "hidden" : "visible",
        filter: blurred ? `blur(${PREVIEW_BLUR_PX}px)` : undefined,
      }}
      onLoadedMetadata={({ currentTarget: { videoWidth: width, videoHeight: height, duration } }) =>
        onMetadata({ width, height, durationMs: Number.isFinite(duration) ? duration * 1000 : null })
      }
      onLoadedData={onLoadedData}
      onEnded={onEnded}
      onError={(e) => {
        const { error, currentSrc } = e.currentTarget;
        void videoFailure(error, currentSrc, (input, init) => fetch(input, init)).then(events.onError);
      }}
    />
  );
}
