import { useEffect, type RefObject } from "react";
import type { MediaPlayer, PlayerEvents } from "~/lib/playback/mediaPlayer";

type MediaFileVideoProps = {
  videoRef: RefObject<HTMLVideoElement | null>;
  playerRef: RefObject<MediaPlayer | null>;
  player: MediaPlayer;
  events: PlayerEvents;
  hidden: boolean;
  onDimensions: (width: number, height: number) => void;
  onLoadedData: () => void;
  onEnded?: () => void;
};

export function MediaFileVideo({
  videoRef,
  playerRef,
  player,
  events,
  hidden,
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
      style={{ width: "100%", visibility: hidden ? "hidden" : "visible" }}
      onLoadedMetadata={(e) => onDimensions(e.currentTarget.videoWidth, e.currentTarget.videoHeight)}
      onLoadedData={onLoadedData}
      onEnded={onEnded}
      onError={() => events.onError(null)}
    />
  );
}
