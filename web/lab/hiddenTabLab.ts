import { generateTestWebm } from "./webmMuxer";
import type { WorkerTickStats } from "./hiddenTabWorker";

type Role = "generate" | "sender" | "viewer" | "other";

type VisibilityLogEntry = {
  atPerfMs: number;
  atEpochMs: number;
  visibilityState: DocumentVisibilityState;
  hidden: boolean;
  hasFocus: boolean;
  inPip: boolean;
};

type RvfcSample = {
  atPerfMs: number;
  mediaTime: number;
  presentedFrames: number;
  expectedDisplayTime: number;
  presentationTime: number;
  width: number;
  height: number;
  rtpTimestamp?: number;
};

type QualitySample = {
  atPerfMs: number;
  visibilityState: DocumentVisibilityState;
  paused: boolean;
  ended: boolean;
  readyState: number;
  currentTime: number;
  videoWidth: number;
  videoHeight: number;
  totalVideoFrames: number;
  droppedVideoFrames: number;
  trackEnabled: boolean | null;
  trackReadyState: string | null;
  trackMuted: boolean | null;
  inPip: boolean;
};

type WebRtcStatSample = {
  atPerfMs: number;
  visibilityState: DocumentVisibilityState;
  framesReceived: number;
  framesDecoded: number;
  framesDropped: number;
  keyFramesDecoded: number;
  packetsReceived: number;
  audioPacketsReceived: number;
  jitterBufferDelay: number;
  jitterBufferEmittedCount: number;
  estimatedPlayoutTimestamp: number | null;
};

type TimerResult = {
  mainIntervalMs: number[];
  mainChainedMs: number[];
  workerIntervalMs: number[];
  scheduledDelaysMs: { targetMs: number; actualMs: number; errorMs: number }[];
};

type RpcMessage = {
  id?: string;
  cmd?: string;
  payload?: Record<string, unknown>;
};

const params = new URLSearchParams(location.search);
const role = (params.get("role") ?? "viewer") as Role;
const wsUrl = params.get("ws") ?? "";
const httpBase = params.get("http") ?? "";
const token = params.get("token") ?? "";
if (token) {
  document.title = `BekoHiddenLab-${role}-${token}`;
}

const statusEl = document.getElementById("status")!;
const outEl = document.getElementById("out")!;
const videoWrap = document.getElementById("video-wrap")!;
const pipBtn = document.getElementById("pip-btn") as HTMLButtonElement;
const activateBtn = document.getElementById("activate-btn") as HTMLButtonElement;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setStatus(text: string) {
  statusEl.textContent = text;
}

function logOut(text: string) {
  outEl.textContent = `${text}\n${outEl.textContent ?? ""}`.slice(0, 4000);
}

async function runGenerate() {
  setStatus("generating webm fixtures...");
  const specs = [
    { name: "sample-gop1s.webm", durationS: 25, fps: 24, gopS: 1, withAudio: true, forMse: false },
    { name: "sample-gop1s-mse.webm", durationS: 25, fps: 24, gopS: 1, withAudio: true, forMse: true },
    {
      name: "sample-720p-gop4s.webm",
      durationS: 25,
      fps: 24,
      gopS: 4,
      withAudio: true,
      forMse: false,
      width: 1280,
      height: 720,
    },
    { name: "sample-gop8s.webm", durationS: 25, fps: 24, gopS: 8, withAudio: true, forMse: false },
    { name: "sample-video-only.webm", durationS: 15, fps: 24, gopS: 1, withAudio: false, forMse: false },
  ];
  for (const spec of specs) {
    setStatus(`encoding ${spec.name}`);
    const bytes = await generateTestWebm(spec);
    const body = bytes.slice().buffer;
    const res = await fetch(`${httpBase}/upload/${spec.name}`, {
      method: "POST",
      headers: { "Content-Type": "video/webm" },
      body,
    });
    if (!res.ok) {
      throw new Error(`Upload failed for ${spec.name}: ${res.status}`);
    }
    logOut(`generated ${spec.name}: ${bytes.byteLength} B`);
  }
  await fetch(`${httpBase}/generate-done`, { method: "POST" });
  setStatus("done");
}

function createWsClient(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}?role=${role}`);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error(`WS error connecting to ${wsUrl}`));
  });
}

async function runSender() {
  setStatus("sender connecting");
  const ws = await createWsClient();
  let pc: RTCPeerConnection | null = null;
  let senderCanvas: HTMLCanvasElement | null = null;
  let drawTimer: number | null = null;
  let audioCtx: AudioContext | null = null;
  let mode: { width: number; height: number; fps: number; paused: boolean } = {
    width: 640,
    height: 360,
    fps: 30,
    paused: false,
  };
  let frameCounter = 0;
  let videoSender: RTCRtpSender | null = null;
  let canvasTrack: MediaStreamTrack | null = null;
  let audioTrack: MediaStreamTrack | null = null;
  let pendingSenderIce: RTCIceCandidateInit[] = [];

  const startDrawLoop = () => {
    if (drawTimer !== null || !senderCanvas) return;
    const ctx = senderCanvas.getContext("2d")!;
    const drawLoop = () => {
      if (!senderCanvas) return;
      if (!mode.paused) {
        if (senderCanvas.width !== mode.width || senderCanvas.height !== mode.height) {
          senderCanvas.width = mode.width;
          senderCanvas.height = mode.height;
        }
        frameCounter += 1;
        ctx.fillStyle = "#111b2b";
        ctx.fillRect(0, 0, senderCanvas.width, senderCanvas.height);
        ctx.fillStyle = "#52c41a";
        ctx.fillRect((frameCounter * 7) % (senderCanvas.width - 30), 20, 30, 30);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 20px monospace";
        ctx.fillText(`WEBRTC #${frameCounter} ${mode.width}x${mode.height}@${mode.fps}`, 14, 90);
      }
      drawTimer = window.setTimeout(drawLoop, Math.round(1000 / mode.fps));
    };
    drawLoop();
  };

  const ensureMedia = async () => {
    if (!senderCanvas) {
      senderCanvas = document.createElement("canvas");
      senderCanvas.width = mode.width;
      senderCanvas.height = mode.height;
      videoWrap.append(senderCanvas);

      const videoStream = senderCanvas.captureStream(30);
      canvasTrack = videoStream.getVideoTracks()[0];

      audioCtx = new AudioContext();
      const osc = audioCtx.createOscillator();
      osc.frequency.value = 330;
      const gain = audioCtx.createGain();
      gain.gain.value = 0.08;
      const dest = audioCtx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      audioTrack = dest.stream.getAudioTracks()[0];
    }
    startDrawLoop();
    if (audioCtx && audioCtx.state !== "running") {
      await audioCtx.resume();
    }
    return { canvasTrack, audioTrack };
  };

  ws.onmessage = async (event) => {
    const msg = JSON.parse(String(event.data)) as RpcMessage;
    const reply = (ok: boolean, data?: unknown) => {
      ws.send(JSON.stringify({ id: msg.id, ok, data }));
    };

    try {
      if (msg.cmd === "start_offer") {
        if (pc) pc.close();
        pendingSenderIce = [];
        pc = new RTCPeerConnection();
        const tracks = await ensureMedia();
        const stream = new MediaStream();
        if (tracks.canvasTrack) {
          stream.addTrack(tracks.canvasTrack);
          videoSender = pc.addTrack(tracks.canvasTrack, stream);
        }
        if (tracks.audioTrack) {
          stream.addTrack(tracks.audioTrack);
          pc.addTrack(tracks.audioTrack, stream);
        }
        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            ws.send(JSON.stringify({ event: "ice_from_sender", candidate: ev.candidate }));
          }
        };
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        reply(true, { sdp: offer });
      } else if (msg.cmd === "set_answer") {
        await pc?.setRemoteDescription(msg.payload?.sdp as RTCSessionDescriptionInit);
        for (const c of pendingSenderIce) {
          await pc?.addIceCandidate(c);
        }
        pendingSenderIce = [];
        reply(true);
      } else if (msg.cmd === "add_ice") {
        const cand = msg.payload?.candidate as RTCIceCandidateInit;
        if (!pc || !pc.remoteDescription) {
          pendingSenderIce.push(cand);
        } else {
          await pc.addIceCandidate(cand);
        }
        reply(true);
      } else if (msg.cmd === "set_stream_mode") {
        const p = msg.payload ?? {};
        if (typeof p.width === "number") mode.width = p.width;
        if (typeof p.height === "number") mode.height = p.height;
        if (typeof p.fps === "number") mode.fps = p.fps;
        if (typeof p.paused === "boolean") {
          mode.paused = p.paused;
          if (videoSender && canvasTrack && pc && pc.signalingState !== "closed") {
            await videoSender.replaceTrack(mode.paused ? null : canvasTrack);
          }
        }
        reply(true, { mode });
      } else if (msg.cmd === "stats") {
        if (!pc) {
          reply(true, null);
          return;
        }
        const report = await pc.getStats();
        let framesEncoded = 0;
        let framesSent = 0;
        report.forEach((s) => {
          if (s.type === "outbound-rtp" && s.kind === "video") {
            framesEncoded = s.framesEncoded ?? 0;
            framesSent = s.framesSent ?? 0;
          }
        });
        reply(true, { framesEncoded, framesSent, frameCounter });
      } else if (msg.cmd === "stop") {
        if (drawTimer !== null) {
          clearTimeout(drawTimer);
          drawTimer = null;
        }
        videoSender = null;
        pc?.close();
        pc = null;
        reply(true);
      }
    } catch (err) {
      reply(false, String(err));
    }
  };
  setStatus("sender ready");
}

async function runViewer() {
  setStatus("viewer connecting");
  const ws = await createWsClient();
  const worker = new Worker(new URL("./hiddenTabWorker.ts", import.meta.url), { type: "module" });

  let video: HTMLVideoElement | null = null;
  let pc: RTCPeerConnection | null = null;
  let pcExtra: RTCPeerConnection | null = null;
  let pendingViewerIce: RTCIceCandidateInit[] = [];
  let dataChannel: RTCDataChannel | null = null;
  let roomSocket: WebSocket | null = null;
  let mediaSource: MediaSource | null = null;
  let rvfcHandle = 0;
  let rvfcActive = false;

  const visibilityLog: VisibilityLogEntry[] = [];
  let rvfcSamples: RvfcSample[] = [];
  let qualitySamples: QualitySample[] = [];
  let webrtcSamples: WebRtcStatSample[] = [];
  let qualityTimer: number | null = null;
  let webrtcTimer: number | null = null;

  let mainIntervalId: number | null = null;
  let chainedTimerId: number | null = null;
  let chainedRunning = false;
  let mainIntervalSamples: number[] = [];
  let mainChainedSamples: number[] = [];
  let scheduledTimers: { targetMs: number; actualMs: number; errorMs: number }[] = [];

  const recordVisibility = () => {
    visibilityLog.push({
      atPerfMs: performance.now(),
      atEpochMs: Date.now(),
      visibilityState: document.visibilityState,
      hidden: document.hidden,
      hasFocus: document.hasFocus(),
      inPip: document.pictureInPictureElement !== null,
    });
  };
  document.addEventListener("visibilitychange", recordVisibility);
  window.addEventListener("blur", recordVisibility);
  window.addEventListener("focus", recordVisibility);

  const sendWorker = (msg: unknown) =>
    new Promise<WorkerTickStats | null>((resolve) => {
      const onMsg = (ev: MessageEvent<{ type: string; stats?: WorkerTickStats }>) => {
        worker.removeEventListener("message", onMsg);
        resolve(ev.data.stats ?? null);
      };
      worker.addEventListener("message", onMsg);
      worker.postMessage(msg);
    });

  const stopSampling = () => {
    rvfcActive = false;
    if (video && rvfcHandle) {
      video.cancelVideoFrameCallback(rvfcHandle);
      rvfcHandle = 0;
    }
    if (qualityTimer !== null) {
      clearInterval(qualityTimer);
      qualityTimer = null;
    }
    if (webrtcTimer !== null) {
      clearInterval(webrtcTimer);
      webrtcTimer = null;
    }
  };

  const resetVideo = () => {
    stopSampling();
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    }
    for (const el of Array.from(videoWrap.querySelectorAll("audio, video"))) {
      const m = el as HTMLMediaElement;
      m.pause();
      m.srcObject = null;
      m.removeAttribute("src");
      m.load();
      m.remove();
    }
    video = null;
    if (pc) {
      pc.close();
      pc = null;
    }
    if (pcExtra) {
      pcExtra.close();
      pcExtra = null;
    }
    dataChannel = null;
    if (roomSocket) {
      roomSocket.close();
      roomSocket = null;
    }
    mediaSource = null;
  };

  const startRvfc = (v: HTMLVideoElement) => {
    rvfcSamples = [];
    rvfcActive = true;
    const onFrame: VideoFrameRequestCallback = (now, meta) => {
      if (!rvfcActive) return;
      rvfcSamples.push({
        atPerfMs: now,
        mediaTime: meta.mediaTime,
        presentedFrames: meta.presentedFrames,
        expectedDisplayTime: meta.expectedDisplayTime,
        presentationTime: meta.presentationTime,
        width: v.videoWidth,
        height: v.videoHeight,
        ...(meta.rtpTimestamp !== undefined ? { rtpTimestamp: meta.rtpTimestamp } : {}),
      });
      rvfcHandle = v.requestVideoFrameCallback(onFrame);
    };
    rvfcHandle = v.requestVideoFrameCallback(onFrame);
  };

  const startQualityPolling = (v: HTMLVideoElement, intervalMs = 500) => {
    qualitySamples = [];
    const sample = () => {
      const q = v.getVideoPlaybackQuality();
      const stream = v.srcObject as MediaStream | null;
      const vTrack = stream?.getVideoTracks()[0] ?? null;
      qualitySamples.push({
        atPerfMs: performance.now(),
        visibilityState: document.visibilityState,
        paused: v.paused,
        ended: v.ended,
        readyState: v.readyState,
        currentTime: v.currentTime,
        videoWidth: v.videoWidth,
        videoHeight: v.videoHeight,
        totalVideoFrames: q.totalVideoFrames,
        droppedVideoFrames: q.droppedVideoFrames,
        trackEnabled: vTrack ? vTrack.enabled : null,
        trackReadyState: vTrack ? vTrack.readyState : null,
        trackMuted: vTrack ? vTrack.muted : null,
        inPip: document.pictureInPictureElement === v,
      });
    };
    sample();
    qualityTimer = window.setInterval(sample, intervalMs);
  };

  pipBtn.onclick = async () => {
    if (!video) return;
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else {
      await video.requestPictureInPicture();
    }
  };

  activateBtn.onclick = () => {
    setStatus("activated");
  };

  ws.onmessage = async (event) => {
    const msg = JSON.parse(String(event.data)) as RpcMessage;
    const reply = (ok: boolean, data?: unknown) => {
      ws.send(JSON.stringify({ id: msg.id, ok, data }));
    };

    try {
      if (msg.cmd === "ping") {
        reply(true, {
          userAgent: navigator.userAgent,
          visibilityState: document.visibilityState,
          hidden: document.hidden,
          hasFocus: document.hasFocus(),
        });
      } else if (msg.cmd === "get_button_screen_coords") {
        const id = String(msg.payload?.id ?? "pip-btn");
        const el = document.getElementById(id)!;
        const rect = el.getBoundingClientRect();
        const borderX = Math.max(0, Math.round((window.outerWidth - window.innerWidth) / 2));
        const chromeTop = Math.max(0, window.outerHeight - window.innerHeight - borderX);
        const x = Math.round(window.screenX + borderX + rect.left + rect.width / 2);
        const y = Math.round(window.screenY + chromeTop + rect.top + rect.height / 2);
        reply(true, { x, y });
      } else if (msg.cmd === "clear_logs") {
        visibilityLog.length = 0;
        rvfcSamples = [];
        qualitySamples = [];
        webrtcSamples = [];
        reply(true);
      } else if (msg.cmd === "setup_static_video") {
        resetVideo();
        const p = msg.payload ?? {};
        const src = String(p.src);
        const muted = Boolean(p.muted);
        const muteAfterPlayMs = Number(p.muteAfterPlayMs ?? 0);

        const v = document.createElement("video");
        v.crossOrigin = "anonymous";
        v.playsInline = true;
        v.loop = true;
        v.muted = muted;
        v.volume = 0.2;
        v.src = src;
        videoWrap.append(v);
        video = v;

        await new Promise<void>((resolve, reject) => {
          v.addEventListener("canplay", () => resolve(), { once: true });
          v.addEventListener("error", () => reject(new Error(`video error ${v.error?.message}`)), { once: true });
        });
        await v.play();
        if (muteAfterPlayMs > 0) {
          await sleep(muteAfterPlayMs);
          v.muted = true;
        }
        startRvfc(v);
        startQualityPolling(v, 500);
        reply(true, { duration: v.duration, videoWidth: v.videoWidth, videoHeight: v.videoHeight });
      } else if (msg.cmd === "setup_mse_video") {
        resetVideo();
        const p = msg.payload ?? {};
        const src = String(p.src);
        const res = await fetch(src);
        const buf = await res.arrayBuffer();

        const v = document.createElement("video");
        v.playsInline = true;
        v.muted = Boolean(p.muted);
        v.volume = 0.2;
        mediaSource = new MediaSource();
        v.src = URL.createObjectURL(mediaSource);
        videoWrap.append(v);
        video = v;

        await new Promise<void>((resolve) => {
          mediaSource!.addEventListener("sourceopen", () => resolve(), { once: true });
        });
        const sb = mediaSource.addSourceBuffer('video/webm; codecs="vp8, opus"');
        await new Promise<void>((resolve) => {
          sb.addEventListener("updateend", () => resolve(), { once: true });
          sb.appendBuffer(buf);
        });
        mediaSource.endOfStream();
        await v.play();
        startRvfc(v);
        startQualityPolling(v, 500);
        reply(true, { duration: v.duration });
      } else if (msg.cmd === "setup_webrtc_viewer") {
        resetVideo();
        pendingViewerIce = [];
        const p = msg.payload ?? {};
        const muted = Boolean(p.muted);
        pc = new RTCPeerConnection();
        const v = document.createElement("video");
        v.playsInline = true;
        v.muted = muted;
        v.volume = 0.2;
        videoWrap.append(v);
        video = v;

        const gotVideo = new Promise<void>((resolve) => {
          pc!.ontrack = (ev) => {
            if (ev.streams[0]) {
              v.srcObject = ev.streams[0];
            } else {
              const s = (v.srcObject as MediaStream | null) ?? new MediaStream();
              s.addTrack(ev.track);
              v.srcObject = s;
            }
            if (ev.track.kind === "video") {
              resolve();
            }
          };
        });
        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            ws.send(JSON.stringify({ event: "ice_from_viewer", candidate: ev.candidate }));
          }
        };
        await pc.setRemoteDescription(p.offer as RTCSessionDescriptionInit);
        for (const c of pendingViewerIce) {
          await pc.addIceCandidate(c);
        }
        pendingViewerIce = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        ws.send(JSON.stringify({ event: "webrtc_answer", sdp: answer }));
        await gotVideo;
        await v.play();
        startRvfc(v);
        startQualityPolling(v, 500);

        webrtcSamples = [];
        webrtcTimer = window.setInterval(async () => {
          if (!pc) return;
          const report = await pc.getStats();
          let framesReceived = 0;
          let framesDecoded = 0;
          let framesDropped = 0;
          let keyFramesDecoded = 0;
          let packetsReceived = 0;
          let audioPacketsReceived = 0;
          let jitterBufferDelay = 0;
          let jitterBufferEmittedCount = 0;
          let estimatedPlayoutTimestamp: number | null = null;
          report.forEach((s) => {
            if (s.type === "inbound-rtp" && s.kind === "video") {
              framesReceived = s.framesReceived ?? 0;
              framesDecoded = s.framesDecoded ?? 0;
              framesDropped = s.framesDropped ?? 0;
              keyFramesDecoded = s.keyFramesDecoded ?? 0;
              packetsReceived = s.packetsReceived ?? 0;
              jitterBufferDelay = s.jitterBufferDelay ?? 0;
              jitterBufferEmittedCount = s.jitterBufferEmittedCount ?? 0;
              estimatedPlayoutTimestamp = s.estimatedPlayoutTimestamp ?? null;
            }
            if (s.type === "inbound-rtp" && s.kind === "audio") {
              audioPacketsReceived = s.packetsReceived ?? 0;
            }
          });
          webrtcSamples.push({
            atPerfMs: performance.now(),
            visibilityState: document.visibilityState,
            framesReceived,
            framesDecoded,
            framesDropped,
            keyFramesDecoded,
            packetsReceived,
            audioPacketsReceived,
            jitterBufferDelay,
            jitterBufferEmittedCount,
            estimatedPlayoutTimestamp,
          });
        }, 500);

        reply(true);
      } else if (msg.cmd === "add_webrtc_ice") {
        const cand = msg.payload?.candidate as RTCIceCandidateInit;
        if (!pc || !pc.remoteDescription) {
          pendingViewerIce.push(cand);
        } else {
          await pc.addIceCandidate(cand);
        }
        reply(true);
      } else if (msg.cmd === "set_webrtc_track_enabled") {
        const stream = video?.srcObject as MediaStream | null;
        const track = stream?.getVideoTracks()[0];
        if (track) track.enabled = Boolean(msg.payload?.enabled);
        reply(true, { enabled: track?.enabled ?? null });
      } else if (msg.cmd === "setup_timer_mode") {
        resetVideo();
        const mode = String(msg.payload?.mode ?? "silent");
        if (mode === "audio") {
          const res = await fetch(`${httpBase}/media/sample-gop1s.webm`);
          const blobUrl = URL.createObjectURL(await res.blob());
          const audio = document.createElement("audio");
          audio.src = blobUrl;
          audio.loop = true;
          audio.volume = 0.15;
          videoWrap.append(audio);
          await audio.play();
        } else if (mode === "webrtc_datachannel") {
          const pcA = new RTCPeerConnection();
          const pcB = new RTCPeerConnection();
          dataChannel = pcA.createDataChannel("sync");
          pcA.onicecandidate = (e) => e.candidate && void pcB.addIceCandidate(e.candidate);
          pcB.onicecandidate = (e) => e.candidate && void pcA.addIceCandidate(e.candidate);
          const openPromise = new Promise<void>((resolve) => {
            dataChannel!.onopen = () => resolve();
          });
          const offer = await pcA.createOffer();
          await pcA.setLocalDescription(offer);
          await pcB.setRemoteDescription(offer);
          const ans = await pcB.createAnswer();
          await pcB.setLocalDescription(ans);
          await pcA.setRemoteDescription(ans);
          await openPromise;
          pc = pcA;
          pcExtra = pcB;
        } else if (mode === "websocket") {
          roomSocket = new WebSocket(`${wsUrl}?role=dummy`);
          await new Promise<void>((resolve) => {
            roomSocket!.onopen = () => resolve();
          });
        }
        reply(true, { mode });
      } else if (msg.cmd === "start_timers") {
        const intervalMs = Number(msg.payload?.intervalMs ?? 100);
        const scheduleAfterMs = Number(msg.payload?.scheduleAfterMs ?? 5000);
        mainIntervalSamples = [];
        mainChainedSamples = [];
        scheduledTimers = [];

        let lastIntervalAt = performance.now();
        mainIntervalId = window.setInterval(() => {
          const now = performance.now();
          mainIntervalSamples.push(now - lastIntervalAt);
          lastIntervalAt = now;
        }, intervalMs);

        chainedRunning = true;
        let lastChainAt = performance.now();
        const stepChain = () => {
          if (!chainedRunning) return;
          const now = performance.now();
          mainChainedSamples.push(now - lastChainAt);
          lastChainAt = now;
          chainedTimerId = window.setTimeout(stepChain, intervalMs);
        };
        chainedTimerId = window.setTimeout(stepChain, intervalMs);

        const schedStart = performance.now();
        window.setTimeout(() => {
          const actualMs = performance.now() - schedStart;
          scheduledTimers.push({ targetMs: scheduleAfterMs, actualMs, errorMs: actualMs - scheduleAfterMs });
        }, scheduleAfterMs);

        await sendWorker({ type: "start", intervalMs });
        reply(true);
      } else if (msg.cmd === "schedule_timeout") {
        const delayMs = Number(msg.payload?.delayMs ?? 2000);
        const schedStart = performance.now();
        window.setTimeout(() => {
          const actualMs = performance.now() - schedStart;
          scheduledTimers.push({ targetMs: delayMs, actualMs, errorMs: actualMs - delayMs });
        }, delayMs);
        reply(true);
      } else if (msg.cmd === "stop_timers") {
        if (mainIntervalId !== null) {
          clearInterval(mainIntervalId);
          mainIntervalId = null;
        }
        chainedRunning = false;
        if (chainedTimerId !== null) {
          clearTimeout(chainedTimerId);
          chainedTimerId = null;
        }
        const workerStats = await sendWorker({ type: "stop" });
        const result: TimerResult = {
          mainIntervalMs: mainIntervalSamples,
          mainChainedMs: mainChainedSamples,
          workerIntervalMs: workerStats?.intervalsMs ?? [],
          scheduledDelaysMs: scheduledTimers,
        };
        reply(true, result);
      } else if (msg.cmd === "collect") {
        const data = {
          nowPerfMs: performance.now(),
          visibilityState: document.visibilityState,
          inPip: document.pictureInPictureElement !== null,
          visibilityLog: [...visibilityLog],
          rvfcSamples: [...rvfcSamples],
          qualitySamples: [...qualitySamples],
          webrtcSamples: [...webrtcSamples],
        };
        reply(true, data);
      } else if (msg.cmd === "reset_video") {
        resetVideo();
        reply(true);
      } else if (msg.cmd === "exit_pip") {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        }
        reply(true, { inPip: document.pictureInPictureElement !== null });
      }
    } catch (err) {
      reply(false, String(err));
    }
  };
  setStatus("viewer ready");
}

if (role === "generate") {
  void runGenerate().catch((e) => {
    setStatus(`error: ${String(e)}`);
    logOut(String(e));
  });
} else if (role === "sender") {
  void runSender();
} else if (role === "other") {
  setStatus("other inactive tab");
} else {
  void runViewer();
}
