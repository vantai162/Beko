import { HubConnectionBuilder, type HubConnection } from "@microsoft/signalr";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { loadViewerIdentity, saveViewerIdentity } from "~/lib/adminAuth";
import { clockReport, clockSample, nextPingDelayMs, type ClockSample } from "~/lib/clock";
import {
  roomHub,
  type Anchor,
  type ClockPong,
  type PlaybackCommand,
  type RoomSnapshot,
  type ViewerEventReport,
  type ViewerState,
} from "~/lib/contracts";
import { performanceToEpochMs, startFrameSampler } from "~/lib/skew/frameSampler";
import { createFrameTimingBatcher, FRAME_TIMING_BATCH_MS } from "~/lib/skew/telemetry";
import { planCommand, runCommand, type CommandClock, type PlayoutTarget } from "~/lib/sync/commands";
import { INITIAL_SEEK_LEAD_MS } from "~/lib/sync/driftCorrection";
import { isClockReadyToJoin, JOIN_SEEK_LEAD_MS, runJoin, type JoinPhase } from "~/lib/sync/joining";
import type {
  ClockStatus,
  JoiningStatus,
  LastCommand,
  PlaybackConnection,
  PlaybackSync,
} from "~/modules/playback/playback.types";

// Đơn điệu, không nhảy khi hệ điều hành chỉnh giờ (W3C High Resolution Time).
const localNowMs = () => performance.timeOrigin + performance.now();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function videoTarget(video: HTMLVideoElement): PlayoutTarget {
  return {
    play: () => video.play(),
    pause: () => video.pause(),
    seekTo: (positionMs) =>
      new Promise<void>((resolve) => {
        video.addEventListener("seeked", () => resolve(), { once: true });
        video.currentTime = positionMs / 1000;
      }),
  };
}

function stateEvent(atServerMs: number, state: ViewerState): ViewerEventReport {
  return { kind: "stateChanged", atServerMs, state, variantId: null, reason: null };
}

// Away theo trạng thái tab (CONTEXT.md). Ngoài Joining và Away, báo inSync tới khi Drift Correction (#9) báo vùng thật.
const settledState = (): ViewerState => (document.visibilityState === "hidden" ? "away" : "inSync");
const VIDEO_HAS_FRAME = 2; // HTMLMediaElement.HAVE_CURRENT_DATA
const JOIN_POLL_MS = 50;

// Lệnh play/pause/seek hẹn giờ theo đồng hồ server (#8), Skew telemetry (#20) và Joining (#13): vào giữa chừng hay
// vào lại đều nạp trước rồi nhập vào tại một mốc hẹn giờ; Room không chờ và không dừng. Drift Correction (#9) chưa có.
export function usePlaybackSync(
  inviteCode: string,
  displayName: string,
  videoRef: RefObject<HTMLVideoElement | null>,
): PlaybackSync {
  const [connection, setConnection] = useState<PlaybackConnection>({ kind: "connecting" });
  const [joining, setJoining] = useState<JoiningStatus | null>({ phase: "connecting", hidden: true });
  const [clock, setClock] = useState<ClockStatus | null>(null);
  const [lastCommand, setLastCommand] = useState<LastCommand | null>(null);
  const hubRef = useRef<HubConnection | null>(null);
  const offsetRef = useRef(0);
  const anchorRef = useRef<Anchor | null>(null);
  const seqRef = useRef(0);
  const batcherRef = useRef(createFrameTimingBatcher());
  const stopSamplerRef = useRef<(() => void) | null>(null);
  const requestMergeRef = useRef<((hidden: boolean) => void) | null>(null);
  const mergingRef = useRef(false);

  useEffect(() => {
    let stopped = false;
    const hub = new HubConnectionBuilder().withUrl(roomHub.path).withAutomaticReconnect().build();
    hubRef.current = hub;
    const samples: ClockSample[] = [];
    const commandClock: CommandClock = { serverNowMs: () => localNowMs() + offsetRef.current, sleep };
    let viewerToken = loadViewerIdentity().viewerToken;
    let joined = false;

    const showPhase = (phase: JoinPhase | null, hidden: boolean) => {
      if (!stopped) {
        setJoining(phase ? { phase, hidden } : null);
      }
    };
    const reportState = (state: ViewerState) => {
      if (joined) {
        hub.invoke(roomHub.reportViewerEvent, stateEvent(commandClock.serverNowMs(), state)).catch(() => undefined);
      }
    };
    const waitFor = async (ready: () => boolean) => {
      while (!stopped && !ready()) {
        await sleep(JOIN_POLL_MS);
      }
    };

    const ping = async () => {
      const sentMs = localNowMs();
      const pong = await hub.invoke<ClockPong>(roomHub.clockPing, sentMs);
      samples.push(clockSample({ ...pong, clientSendMs: sentMs }, localNowMs()));
      const report = clockReport(samples)!;
      offsetRef.current = report.offsetMs;
      setClock({
        offsetMs: report.offsetMs,
        rttMs: report.rttMs,
        errorBoundMs: report.rttMs / 2,
        sampleCount: samples.length,
      });
      await hub.invoke(roomHub.reportClock, report);
    };

    const pingLoop = async () => {
      while (!stopped) {
        try {
          await ping();
        } catch {
          // Mất kết nối: withAutomaticReconnect lo kết nối lại, vòng ping thử lại ở nhịp sau.
        }
        await sleep(nextPingDelayMs(samples.length));
      }
    };

    // Joining: chờ clock đủ mẫu và video có frame, rồi nhập vào. seqBefore: vào lại mà Room không có lệnh mới thì video
    // trên máy vẫn đang theo đúng mốc, không cần seek (tránh một cú nhảy hình).
    const merge = async (hidden: boolean, seqBefore: number | null) => {
      reportState("joining");
      showPhase("clock", hidden);
      await waitFor(() => isClockReadyToJoin(samples.length));
      showPhase("waitingForFile", hidden);
      await waitFor(() => (videoRef.current?.readyState ?? 0) >= VIDEO_HAS_FRAME);
      const video = videoRef.current;
      if (stopped || !video) {
        return;
      }
      if (seqBefore !== seqRef.current) {
        // play() bị trình duyệt từ chối (autoplay) thì vẫn hiện video; Drift Correction (#9) đưa về khi họ bấm vào trang.
        await runJoin(videoTarget(video), commandClock, {
          room: () => ({ anchor: anchorRef.current!, seq: seqRef.current }),
          videoPlaying: () => !video.paused,
          seekLeadMs: JOIN_SEEK_LEAD_MS,
          onPhase: (phase) => showPhase(phase, hidden),
        }).catch(() => undefined);
      }
      showPhase(null, false);
      reportState(settledState());
    };

    // Một lượt Joining mỗi lúc; yêu cầu tới giữa chừng (đổi file, vào lại) chạy thêm một lượt sau lượt đang chạy.
    let mergeAgain: { hidden: boolean } | null = null;
    const requestMerge = async (hidden: boolean, seqBefore: number | null = null) => {
      if (mergingRef.current) {
        mergeAgain = { hidden };
        return;
      }
      mergingRef.current = true;
      await merge(hidden, seqBefore);
      while (mergeAgain && !stopped) {
        const next: { hidden: boolean } = mergeAgain;
        mergeAgain = null;
        await merge(next.hidden, null);
      }
      mergingRef.current = false;
    };
    requestMergeRef.current = (hidden) => void requestMerge(hidden);

    // Lệnh tới lúc đang Joining chỉ cập nhật mốc; runJoin tự lên kế hoạch lại theo mốc mới.
    const onCommand = async (command: PlaybackCommand) => {
      const previous = anchorRef.current;
      if (command.seq <= seqRef.current || !previous) {
        return;
      }
      seqRef.current = command.seq;
      anchorRef.current = command.anchor;
      const video = videoRef.current;
      if (mergingRef.current || !video?.currentSrc) {
        return;
      }
      const plan = planCommand(previous, command, INITIAL_SEEK_LEAD_MS);
      const outcome = await runCommand(
        plan,
        videoTarget(video),
        commandClock,
        INITIAL_SEEK_LEAD_MS,
        () => seqRef.current === command.seq,
      ).catch(() => null);
      // null: play() bị trình duyệt từ chối (autoplay); Drift Correction (#9) sẽ đưa Viewer về khi họ bấm vào trang.
      if (outcome && !("superseded" in outcome)) {
        setLastCommand({ kind: command.kind, issuedBy: command.issuedBy, leadMs: command.leadMs, ...outcome });
      }
    };

    // Token trình duyệt giữ tên và vai trò khi vào lại (sync-policy.md mục 16).
    const join = async () => {
      const room = await hub.invoke<RoomSnapshot>(roomHub.joinRoom, inviteCode, displayName, viewerToken);
      if (room.viewerToken !== viewerToken) {
        viewerToken = room.viewerToken;
        saveViewerIdentity(room.viewerToken, displayName);
      }
      anchorRef.current = room.anchor;
      seqRef.current = room.seq;
      joined = true;
      if (!stopped) {
        setConnection({ kind: "joined", room });
      }
    };

    const reportVisibility = () => {
      if (!mergingRef.current) {
        reportState(settledState());
      }
    };

    // Mẫu chỉ có nghĩa khi đã vào Room; mất kết nối thì bỏ lô đó (Skew cửa sổ đó thiếu một Viewer).
    const flushFrameTimings = () => {
      const batch = batcherRef.current.take();
      if (joined && batch.length > 0) {
        hub.invoke(roomHub.reportFrameTimings, batch).catch(() => undefined);
      }
    };
    const flushTimer = setInterval(flushFrameTimings, FRAME_TIMING_BATCH_MS);
    document.addEventListener("visibilitychange", reportVisibility);

    hub.on(roomHub.playbackCommand, (command: PlaybackCommand) => void onCommand(command));
    // Mất mạng: video trên máy vẫn chạy theo mốc cũ nên không che; vào lại đi qua Joining.
    hub.onreconnecting(() => {
      joined = false;
      showPhase("reconnecting", false);
    });
    hub.onreconnected(async () => {
      const seqBefore = seqRef.current;
      try {
        await join();
        await requestMerge(false, seqBefore);
      } catch (error) {
        if (!stopped) {
          setJoining(null);
          setConnection({ kind: "error", message: error instanceof Error ? error.message : String(error) });
        }
      }
    });
    void (async () => {
      try {
        await hub.start();
        await join();
        void requestMerge(true);
        await pingLoop();
      } catch (error) {
        if (!stopped) {
          setJoining(null);
          setConnection({ kind: "error", message: error instanceof Error ? error.message : String(error) });
        }
      }
    })();

    return () => {
      stopped = true;
      hubRef.current = null;
      requestMergeRef.current = null;
      clearInterval(flushTimer);
      document.removeEventListener("visibilitychange", reportVisibility);
      void hub.stop();
    };
  }, [inviteCode, displayName, videoRef]);

  useEffect(() => () => stopSamplerRef.current?.(), []);

  const play = useCallback(() => void hubRef.current?.invoke(roomHub.play), []);
  const pause = useCallback(() => void hubRef.current?.invoke(roomHub.pause), []);
  const seek = useCallback((positionMs: number) => void hubRef.current?.invoke(roomHub.seek, positionMs), []);

  // Video có frame đầu: lấy mẫu cho Skew telemetry. Đổi sang file khác sau khi đã vào thì đi lại Joining.
  const onVideoLoaded = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    stopSamplerRef.current?.();
    stopSamplerRef.current = startFrameSampler(
      video,
      (performanceMs) => performanceToEpochMs(performanceMs, offsetRef.current),
      (frame) => batcherRef.current.offer({ mediaTimeMs: frame.mediaTimeMs, presentedAtMs: frame.presentedAtMs }),
    );
    if (!mergingRef.current) {
      requestMergeRef.current?.(true);
    }
  }, [videoRef]);

  return { connection, joining, clock, lastCommand, play, pause, seek, onVideoLoaded };
}
