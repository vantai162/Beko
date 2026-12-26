import { useEffect, type RefObject } from "react";

type MediaFileVideoProps = {
  videoRef: RefObject<HTMLVideoElement | null>;
  url: string;
  hidden: boolean;
  onDimensions: (width: number, height: number) => void;
  onLoadedData: () => void;
  onError: () => void;
};

export function MediaFileVideo({ videoRef, url, hidden, onDimensions, onLoadedData, onError }: MediaFileVideoProps) {
  // Gỡ src khi đổi file: đóng kết nối tải và bắn "emptied" để cú seek đang chờ không treo Joining.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return undefined;
    }
    video.src = url;
    return () => {
      video.removeAttribute("src");
      video.load();
    };
  }, [url, videoRef]);

  return (
    <video
      ref={videoRef}
      preload="auto"
      playsInline
      data-testid="media-file-video"
      style={{ width: "100%", visibility: hidden ? "hidden" : "visible" }}
      onLoadedMetadata={(e) => onDimensions(e.currentTarget.videoWidth, e.currentTarget.videoHeight)}
      onLoadedData={onLoadedData}
      onError={onError}
    />
  );
}
