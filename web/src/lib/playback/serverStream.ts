import type { ServerStreamAnswer, ServerStreamLayerRequest, ServerStreamOffer } from "~/lib/contracts";
import {
  type LoopSample,
  PLAYOUT_CONTROL_INTERVAL_MS,
  createPlayoutLoop,
  stepPlayoutLoop,
} from "~/lib/playback/playoutControl";

type SignalSender = {
  sendAnswer: (answer: ServerStreamAnswer) => Promise<void>;
  reportFloor: (floorMs: number) => Promise<void>;
  setLayer: (request: ServerStreamLayerRequest) => Promise<string>;
};

// Trung vị của mẫu E2E để khử nhiễu vsync ~15 ms p99 (docs/research/server-stream-sync.md, #70).
export function median(values: readonly number[]): number {
  if (values.length === 0) {
    return Number.NaN;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export type ServerStreamHandle = {
  video: HTMLVideoElement;
  close: () => void;
  setLayer: (request: ServerStreamLayerRequest) => Promise<string>;
};

export type ServerStreamDeps = {
  offer: ServerStreamOffer;
  sender: SignalSender;
  targetMs: () => number;
  // presentedAtMs − PTS(server) từ rVFC, lấy bằng startFrameSampler trên <video> này.
  e2eMs: () => number;
  onState: (state: "connecting" | "connected" | "failed") => void;
};

// Mở một phiên Server Stream: media server tạo offer (đã gom ICE), trình duyệt trả answer qua SignalR.
// Vòng điều khiển kín #5 đặt jitterBufferTarget cho từng receiver mỗi 500 ms và báo mức sàn lên coordinator.
export function startServerStream(deps: ServerStreamDeps): ServerStreamHandle {
  const pc = new RTCPeerConnection();
  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  const audio = document.createElement("audio");
  audio.autoplay = true;

  pc.ontrack = (event) => {
    const stream = event.streams[0];
    if (!stream) {
      return;
    }
    if (event.track.kind === "video") {
      video.srcObject = stream;
      void video.play().catch(() => undefined);
    } else if (event.track.kind === "audio") {
      audio.srcObject = stream;
      void audio.play().catch(() => undefined);
    }
  };
  pc.onconnectionstatechange = () => {
    const state = pc.connectionState;
    deps.onState(state === "connected" ? "connected" : state === "failed" ? "failed" : "connecting");
  };

  const loop = createPlayoutLoop();
  let e2eSamples: number[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;

  const tick = async () => {
    const sampleE2E = deps.e2eMs();
    if (Number.isFinite(sampleE2E)) {
      e2eSamples.push(sampleE2E);
      if (e2eSamples.length > 15) {
        e2eSamples = e2eSamples.slice(-15);
      }
    }
    const stats = await pc.getStats().catch(() => null);
    if (!stats) {
      return;
    }
    let actualMs = 0;
    let minimumMs = 0;
    for (const report of stats.values()) {
      if (report.type !== "inbound-rtp" || report.kind !== "video") {
        continue;
      }
      const r = report as RTCInboundRtpStreamStats & {
        jitterBufferDelay?: number;
        jitterBufferEmittedCount?: number;
        jitterBufferMinimumDelay?: number;
      };
      if (r.jitterBufferDelay !== undefined && r.jitterBufferEmittedCount) {
        actualMs = (r.jitterBufferDelay * 1000) / r.jitterBufferEmittedCount;
      }
      if (r.jitterBufferMinimumDelay !== undefined && r.jitterBufferEmittedCount) {
        minimumMs = (r.jitterBufferMinimumDelay * 1000) / r.jitterBufferEmittedCount;
      }
      break;
    }
    const e2eMs = median(e2eSamples);
    if (!Number.isFinite(e2eMs)) {
      return;
    }
    const sample: LoopSample = { e2eMs, actualMs, minimumMs };
    const requested = stepPlayoutLoop(loop, deps.targetMs(), sample);
    for (const receiver of pc.getReceivers()) {
      if ("jitterBufferTarget" in receiver) {
        (receiver as RTCRtpReceiver & { jitterBufferTarget: number }).jitterBufferTarget = requested;
      }
    }
    // Mức sàn tối thiểu để Viewer còn theo kịp: độ trễ jitter buffer thực tế (#5).
    await deps.sender.reportFloor(actualMs);
  };

  const connect = async () => {
    await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: deps.offer.sdp }));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await deps.sender.sendAnswer({ sdp: pc.localDescription!.sdp });
    timer = setInterval(() => void tick(), PLAYOUT_CONTROL_INTERVAL_MS);
  };
  void connect();

  return {
    video,
    close: () => {
      clearInterval(timer);
      pc.close();
      video.srcObject = null;
      audio.srcObject = null;
    },
    setLayer: deps.sender.setLayer,
  };
}
