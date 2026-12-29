import { useEffect, type RefObject } from "react";

import type { ServerStreamState } from "~/modules/playback/hooks/useServerStream";

type ServerStreamVideoProps = {
  stream: ServerStreamState;
  // Gắn vào videoRef dùng chung để Joining/Skew telemetry nhận đúng phần tử đang phát.
  videoRef: RefObject<HTMLVideoElement | null>;
  hidden: boolean;
  volume: number;
  fill: boolean;
  onLoadedData: () => void;
};

const VIDEO_MAX_HEIGHT = "75vh";

// Phần tử <video> nhận luồng WebRTC từ media server, không dùng <video src> hay MSE.
export function ServerStreamVideo({
  stream,
  videoRef,
  hidden,
  volume,
  fill,
  onLoadedData,
}: ServerStreamVideoProps) {
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = volume;
    }
  }, [videoRef, volume]);

  return (
    <video
      ref={(node) => {
        videoRef.current = node;
        if (node && node.srcObject !== (stream.video?.srcObject ?? null)) {
          node.srcObject = stream.video?.srcObject ?? null;
          void node.play().catch(() => undefined);
        }
      }}
      autoPlay
      playsInline
      data-testid="server-stream-video"
      style={{
        width: "100%",
        objectFit: "contain",
        ...(fill ? { flex: "1 1 0", minHeight: 0 } : { maxHeight: VIDEO_MAX_HEIGHT }),
        visibility: hidden ? "hidden" : "visible",
      }}
      onLoadedData={onLoadedData}
    >
      {stream.state === "failed" && "Không kết nối được Server Stream."}
    </video>
  );
}
