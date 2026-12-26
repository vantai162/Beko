import { useEffect, type RefObject } from "react";
import { videoFailure, type MediaPlayer, type PlayerEvents } from "~/lib/playback/mediaPlayer";

type MediaFileVideoProps = {
  videoRef: RefObject<HTMLVideoElement | null>;
  playerRef: RefObject<MediaPlayer | null>;
  player: MediaPlayer;
  events: PlayerEvents;
  hidden: boolean;
  // Bản xem tạm trong lúc Viewer chưa chọn mức.
  blurred: boolean;
  onDimensions: (width: number, height: number) => void;
  onLoadedData: () => void;
  onEnded?: () => void;
};

// Lựa chọn UX: nhận ra cảnh nhưng rõ là chưa phải bản để xem.
const PREVIEW_BLUR_PX = 12;

export function MediaFileVideo({
  videoRef,
  playerRef,
  player,
  events,
  hidden,
  blurred,
  onDimensions,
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

  return (
    <video
      ref={videoRef}
      preload="auto"
      playsInline
      data-testid="media-file-video"
      style={{
        width: "100%",
        visibility: hidden ? "hidden" : "visible",
        filter: blurred ? `blur(${PREVIEW_BLUR_PX}px)` : undefined,
      }}
      onLoadedMetadata={(e) => onDimensions(e.currentTarget.videoWidth, e.currentTarget.videoHeight)}
      onLoadedData={onLoadedData}
      onEnded={onEnded}
      onError={(e) => {
        const { error, currentSrc } = e.currentTarget;
        void videoFailure(error, currentSrc, (input, init) => fetch(input, init)).then(events.onError);
      }}
    />
  );
}
