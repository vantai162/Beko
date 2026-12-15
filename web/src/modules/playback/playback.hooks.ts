import { HubConnectionBuilder, type HubConnection } from "@microsoft/signalr";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { clockReport, clockSample, nextPingDelayMs, type ClockSample } from "~/lib/clock";
import { roomHub, type Anchor, type ClockPong, type PlaybackCommand, type RoomSnapshot } from "~/lib/contracts";
import { positionAtMs } from "~/lib/sync/anchor";
import { planCommand, runCommand, type CommandClock, type PlayoutTarget } from "~/lib/sync/commands";
import { INITIAL_SEEK_LEAD_MS } from "~/lib/sync/driftCorrection";
import type { ClockStatus, LastCommand, PlaybackConnection, PlaybackSync } from "~/modules/playback/playback.types";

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

// Lệnh play/pause/seek hẹn giờ theo đồng hồ server (#8). Drift Correction (#9) và Joining (#13) chưa có ở đây.
export function usePlaybackSync(
  inviteCode: string,
  displayName: string,
  videoRef: RefObject<HTMLVideoElement | null>,
): PlaybackSync {
  const [connection, setConnection] = useState<PlaybackConnection>({ kind: "connecting" });
  const [clock, setClock] = useState<ClockStatus | null>(null);
  const [lastCommand, setLastCommand] = useState<LastCommand | null>(null);
  const hubRef = useRef<HubConnection | null>(null);
  const offsetRef = useRef(0);
  const anchorRef = useRef<Anchor | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    let stopped = false;
    const hub = new HubConnectionBuilder().withUrl(roomHub.path).withAutomaticReconnect().build();
    hubRef.current = hub;
    const samples: ClockSample[] = [];
    const commandClock: CommandClock = { serverNowMs: () => localNowMs() + offsetRef.current, sleep };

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

    const onCommand = async (command: PlaybackCommand) => {
      const previous = anchorRef.current;
      if (command.seq <= seqRef.current || !previous) {
        return;
      }
      seqRef.current = command.seq;
      anchorRef.current = command.anchor;
      const video = videoRef.current;
      if (!video?.currentSrc) {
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

    const join = async () => {
      const room = await hub.invoke<RoomSnapshot>(roomHub.joinRoom, inviteCode, displayName);
      anchorRef.current = room.anchor;
      seqRef.current = room.seq;
      if (!stopped) {
        setConnection({ kind: "joined", room });
      }
    };

    hub.on(roomHub.playbackCommand, (command: PlaybackCommand) => void onCommand(command));
    hub.onreconnected(() => void join());
    void (async () => {
      try {
        await hub.start();
        await join();
        await pingLoop();
      } catch (error) {
        if (!stopped) {
          setConnection({ kind: "error", message: error instanceof Error ? error.message : String(error) });
        }
      }
    })();

    return () => {
      stopped = true;
      hubRef.current = null;
      void hub.stop();
    };
  }, [inviteCode, displayName, videoRef]);

  const play = useCallback(() => void hubRef.current?.invoke(roomHub.play), []);
  const pause = useCallback(() => void hubRef.current?.invoke(roomHub.pause), []);
  const seek = useCallback((positionMs: number) => void hubRef.current?.invoke(roomHub.seek, positionMs), []);

  // Viewer vừa nạp file: đưa video về vị trí Room hiện tại (bản đơn giản; Joining đầy đủ ở #13).
  const alignToRoom = useCallback(() => {
    const video = videoRef.current;
    const anchor = anchorRef.current;
    if (!video || !anchor) {
      return;
    }
    const target = videoTarget(video);
    if (!anchor.playing) {
      void target.seekTo(anchor.positionMs);
      return;
    }
    const serverNowMs = localNowMs() + offsetRef.current;
    void target.seekTo(positionAtMs(anchor, serverNowMs + INITIAL_SEEK_LEAD_MS)).then(() => target.play());
  }, [videoRef]);

  return { connection, clock, lastCommand, play, pause, seek, alignToRoom };
}
