import type { FrameSample } from "~/lib/skew/skew";

export type RawFrame = FrameSample & {
  // Lúc frame được gửi cho compositor (rVFC presentationTime), cùng đồng hồ với presentedAtMs.
  submittedAtMs: number;
  // Số frame đã gửi cho compositor; nhảy hơn 1 giữa hai callback nghĩa là có frame không được báo.
  presentedFrames: number;
};

// toServerMs đổi một mốc của performance timeline sang đồng hồ server: timeOrigin + mốc + offset đã sync.
export function startFrameSampler(
  video: HTMLVideoElement,
  toServerMs: (performanceMs: number) => number,
  onFrame: (frame: RawFrame) => void,
): () => void {
  let handle = 0;
  let stopped = false;
  const onVideoFrame: VideoFrameRequestCallback = (_now, metadata) => {
    if (stopped) {
      return;
    }
    onFrame({
      mediaTimeMs: metadata.mediaTime * 1000,
      presentedAtMs: toServerMs(metadata.expectedDisplayTime),
      submittedAtMs: toServerMs(metadata.presentationTime),
      presentedFrames: metadata.presentedFrames,
    });
    handle = video.requestVideoFrameCallback(onVideoFrame);
  };
  handle = video.requestVideoFrameCallback(onVideoFrame);
  return () => {
    stopped = true;
    video.cancelVideoFrameCallback(handle);
  };
}

export function performanceToEpochMs(performanceMs: number, offsetMs = 0): number {
  return performance.timeOrigin + performanceMs + offsetMs;
}
