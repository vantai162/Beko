import { useEffect, useRef, useState } from "react";

import { type ServerStreamLayerRequest } from "~/lib/contracts";
import { startFrameSampler, performanceToEpochMs } from "~/lib/skew/frameSampler";
import { startServerStream, type ServerStreamHandle } from "~/lib/playback/serverStream";

export type ServerStreamSignal = {
  startServerStream: (request?: ServerStreamLayerRequest) => Promise<{ sdp: string }>;
  sendSdpAnswer: (answer: { sdp: string }) => Promise<void>;
  setServerStreamLayer: (request: ServerStreamLayerRequest) => Promise<string>;
  stopServerStream: () => Promise<void>;
  reportServerStreamFloor: (floorMs: number) => Promise<void>;
  getServerStreamTarget: () => Promise<number>;
  onServerStreamTarget: (listener: (targetMs: number) => void) => () => void;
  serverNowMs: () => number;
  onVideoLoaded: () => void;
};

export type ServerStreamState = {
  video: HTMLVideoElement | null;
  state: "connecting" | "connected" | "failed";
  setLayer: (request: ServerStreamLayerRequest) => Promise<string>;
};

// Nối WebRTC Server Stream với vòng điều khiển kín #5: coordinator giữ RoomTarget,
// mỗi Viewer đặt jitterBufferTarget theo vòng của mình và báo mức sàn.
export function useServerStream(
  enabled: boolean,
  sourceKey: string,
  signal: ServerStreamSignal,
): ServerStreamState {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [state, setState] = useState<"connecting" | "connected" | "failed">("connecting");
  const handleRef = useRef<ServerStreamHandle | null>(null);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let cancelled = false;
    let stopSampler: (() => void) | undefined;
    let unlisten: (() => void) | undefined;
    let targetMs = 0;
    let e2eMs = Number.NaN;

    const open = async () => {
      try {
        const offer = await signal.startServerStream();
        if (cancelled) {
          return;
        }
        const handle = startServerStream({
          offer,
          targetMs: () => targetMs,
          e2eMs: () => e2eMs,
          sender: {
            sendAnswer: signal.sendSdpAnswer,
            reportFloor: signal.reportServerStreamFloor,
            setLayer: signal.setServerStreamLayer,
          },
          onState: (next) => {
            if (!cancelled) {
              setState(next);
            }
          },
        });
        handleRef.current = handle;
        setVideo(handle.video);
        const clockOffsetMs = signal.serverNowMs() - performance.timeOrigin - performance.now();
        stopSampler = startFrameSampler(
          handle.video,
          (performanceMs) => performanceToEpochMs(performanceMs, clockOffsetMs),
          (frame) => {
            e2eMs = frame.presentedAtMs - frame.mediaTimeMs;
          },
        );
        targetMs = await signal.getServerStreamTarget().catch(() => 0);
        unlisten = signal.onServerStreamTarget((next) => {
          targetMs = next;
        });
        handle.video.addEventListener("loadeddata", signal.onVideoLoaded);
      } catch {
        if (!cancelled) {
          setState("failed");
        }
      }
    };
    void open();

    return () => {
      cancelled = true;
      unlisten?.();
      stopSampler?.();
      handleRef.current?.close();
      handleRef.current = null;
      void signal.stopServerStream().catch(() => undefined);
    };
  }, [enabled, signal, sourceKey]);

  return {
    video,
    state,
    setLayer: (request) => handleRef.current?.setLayer(request) ?? Promise.reject(new Error("Chưa có phiên Server Stream.")),
  };
}
