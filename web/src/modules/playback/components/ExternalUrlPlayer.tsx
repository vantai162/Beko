import { Alert, Button, Flex, Space, Typography } from "antd";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";

import type { PlaybackControl } from "~/lib/contracts";
import {
  failureForApiLoadError,
  failureForDirectVideoError,
  failureFromYouTubeError,
  parseExternalUrlTarget,
  type ExternalPlaybackFailure,
} from "~/lib/external/externalUrl";
import { loadYouTubeIframeApi } from "~/lib/external/youtubeIframeLoader";
import {
  YOUTUBE_PLAYER_STATE,
  createYouTubeDriftLoop,
  createYouTubePlayoutTarget,
  type YouTubeTargetHandle,
} from "~/lib/external/youtubePlayout";
import { createDirectPlayer, type MediaPlayer, type PlayerEvents } from "~/lib/playback/mediaPlayer";
import {
  YOUTUBE_MIN_VIEWPORT_WIDTH_PX,
  YOUTUBE_RECOMMENDED_HEIGHT_PX,
  YOUTUBE_RECOMMENDED_WIDTH_PX,
  YOUTUBE_REFERRER_POLICY,
} from "~/lib/sync/youtubeSync";
import { sourceLockedReason } from "~/lib/source/sourceRules";
import { MediaFileVideo } from "~/modules/playback/components/MediaFileVideo";
import type { ExternalPlayoutHandle, VideoMetadata } from "~/modules/playback/playback.types";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";

type ExternalUrlPlayerProps = {
  target: string | null;
  sourceSeq: number;
  hidden: boolean;
  volume: number;
  fill: boolean;
  isHost: boolean;
  playbackControl: PlaybackControl;
  roomPlaying: boolean;
  joined: boolean;
  merging: boolean;
  isAway: boolean;
  retryAttempt: number;
  failure: ExternalPlaybackFailure | null;
  externalPlayoutRef: RefObject<ExternalPlayoutHandle | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  playerRef: RefObject<MediaPlayer | null>;
  onSoundBlocked: (blocked: boolean) => void;
  onReady: () => void;
  onFailure: (failure: ExternalPlaybackFailure | null) => void;
  onExternalFailedFlag: (failed: boolean) => void;
  onRetry: () => void;
  onSwitchToVirtualBrowser: () => void;
  onEnded: () => void;
  onSkipToRoom: () => void;
  onRoomTarget: PlayerEvents["start"];
  onVideoMetadata: (metadata: VideoMetadata) => void;
  onVideoLoaded: () => void;
  onYouTubeDuration: (durationMs: number) => void;
};

// Phát External URL (YouTube IFrame API hoặc link video HTML5 trực tiếp). Giữ đúng ToS YouTube: khung >= 480x270,
// Referrer-Policy strict-origin-when-cross-origin và không đặt lớp chặn click lên trên iframe (#81, #82). Thanh điều khiển
// của YouTube được ẩn bằng playerVars: tua trên đó chỉ đổi máy của một người, còn tua của Beko đưa cả phòng đi theo.
export function ExternalUrlPlayer({
  target,
  sourceSeq,
  hidden,
  volume,
  fill,
  isHost,
  playbackControl,
  roomPlaying,
  joined,
  merging,
  isAway,
  retryAttempt,
  failure,
  externalPlayoutRef,
  videoRef,
  playerRef,
  onSoundBlocked,
  onReady,
  onFailure,
  onExternalFailedFlag,
  onRetry,
  onSwitchToVirtualBrowser,
  onEnded,
  onSkipToRoom,
  onRoomTarget,
  onVideoMetadata,
  onVideoLoaded,
  onYouTubeDuration,
}: ExternalUrlPlayerProps) {
  const parsed = useMemo(() => parseExternalUrlTarget(target), [target]);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const youtubeRef = useRef<YouTubeTargetHandle | null>(null);
  const youtubeVideoId = parsed.kind === "youtube" ? parsed.videoId : null;
  const instanceKey = youtubeVideoId ? `${youtubeVideoId}:${sourceSeq}:${retryAttempt}` : null;
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const [pausedHostOnlyKey, setPausedHostOnlyKey] = useState<string | null>(null);
  const ytLoading = instanceKey !== null && readyKey !== instanceKey && !failure;
  const ytPausedHostOnly = instanceKey !== null && pausedHostOnlyKey === instanceKey;

  const livePropsRef = useRef({
    isHost,
    playbackControl,
    roomPlaying,
    joined,
    merging,
    isAway,
    onSoundBlocked,
    onReady,
    onFailure,
    onExternalFailedFlag,
    onEnded,
    onYouTubeDuration,
  });

  useEffect(() => {
    livePropsRef.current = {
      isHost,
      playbackControl,
      roomPlaying,
      joined,
      merging,
      isAway,
      onSoundBlocked,
      onReady,
      onFailure,
      onExternalFailedFlag,
      onEnded,
      onYouTubeDuration,
    };
  });

  useEffect(() => {
    if (!youtubeVideoId || !instanceKey) {
      externalPlayoutRef.current = null;
      return undefined;
    }

    let disposed = false;
    let ytPlayer: { destroy: () => void; getIframe: () => HTMLIFrameElement } | null = null;
    let targetHandle: YouTubeTargetHandle | null = null;

    void loadYouTubeIframeApi()
      .then((YT) => {
        if (disposed || !mountRef.current) {
          return;
        }
        const hostEl = document.createElement("div");
        mountRef.current.replaceChildren(hostEl);

        let lastState = YOUTUBE_PLAYER_STATE.UNSTARTED as number;
        const driftLoop = createYouTubeDriftLoop();
        // YouTube trả 0 tới khi nạp xong metadata của video.
        const reportDuration = (seconds: number) => {
          if (seconds > 0) {
            livePropsRef.current.onYouTubeDuration(seconds * 1000);
          }
        };

        ytPlayer = new YT.Player(hostEl, {
          width: YOUTUBE_RECOMMENDED_WIDTH_PX,
          height: YOUTUBE_RECOMMENDED_HEIGHT_PX,
          videoId: youtubeVideoId,
          playerVars: {
            autoplay: 0,
            controls: 0,
            disablekb: 1,
            fs: 0,
            rel: 0,
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: ({ target: api }) => {
              if (disposed) {
                return;
              }
              try {
                lastState = api.getPlayerState();
              } catch {
                lastState = YOUTUBE_PLAYER_STATE.CUED;
              }
              try {
                const iframe = api.getIframe();
                iframe.referrerPolicy = YOUTUBE_REFERRER_POLICY;
                iframe.style.width = "100%";
                iframe.style.height = "100%";
              } catch {
                // Bỏ qua nếu môi trường mock iframe không hỗ trợ getIframe().
              }

              targetHandle = createYouTubePlayoutTarget(api, {
                onSoundBlocked: (blocked) => livePropsRef.current.onSoundBlocked(blocked),
                schedule: (fn, delayMs) => {
                  const id = window.setTimeout(fn, delayMs);
                  return () => window.clearTimeout(id);
                },
              });

              youtubeRef.current = targetHandle;
              reportDuration(api.getDuration());
              externalPlayoutRef.current = {
                ready: () => !disposed,
                hasActiveMedia: () => !disposed,
                target: targetHandle.target,
                positionMs: () => targetHandle?.target.positionMs() ?? 0,
                isPaused: () =>
                  lastState === YOUTUBE_PLAYER_STATE.PAUSED ||
                  lastState === YOUTUBE_PLAYER_STATE.CUED ||
                  lastState === YOUTUBE_PLAYER_STATE.UNSTARTED,
                isEnded: () => lastState === YOUTUBE_PLAYER_STATE.ENDED,
                isBuffering: () => lastState === YOUTUBE_PLAYER_STATE.BUFFERING,
                isColdCued: () =>
                  lastState === YOUTUBE_PLAYER_STATE.CUED || lastState === YOUTUBE_PLAYER_STATE.UNSTARTED,
                rate: () => api.getPlaybackRate(),
                setRate: (r) => {
                  if (api.getPlaybackRate() !== r) {
                    api.setPlaybackRate(r);
                  }
                },
                availableRates: () => api.getAvailablePlaybackRates(),
                enableSound: () => targetHandle?.enableSound() ?? false,
                markSeekSettling: (atServerMs, wasColdCued) => driftLoop.markAfterSeek(atServerMs, wasColdCued),
                sampleDrift: ({ atServerMs, anchor, policy, measuring }) =>
                  driftLoop.sample({
                    atServerMs,
                    positionMs: targetHandle?.target.positionMs() ?? 0,
                    playing: lastState === YOUTUBE_PLAYER_STATE.PLAYING,
                    anchor,
                    policy,
                    measuring,
                    playerRate: api.getPlaybackRate(),
                    availableRates: api.getAvailablePlaybackRates(),
                  }),
                resetDriftWindow: () => driftLoop.resetWindow(),
                seekLeadMs: () => driftLoop.seekLeadMs(),
              };

              setReadyKey(instanceKey);
              livePropsRef.current.onFailure(null);
              livePropsRef.current.onExternalFailedFlag(false);
              livePropsRef.current.onReady();
            },
            onStateChange: ({ target: api, data }) => {
              if (disposed) {
                return;
              }
              reportDuration(api.getDuration());
              lastState = data;
              targetHandle?.notifyStateChange(data);
              if (data === YOUTUBE_PLAYER_STATE.ENDED) {
                livePropsRef.current.onEnded();
              }
              const lp = livePropsRef.current;
              if (
                data === YOUTUBE_PLAYER_STATE.PAUSED &&
                !lp.isHost &&
                lp.playbackControl === "hostOnly" &&
                lp.roomPlaying &&
                lp.joined &&
                !lp.merging &&
                !lp.isAway
              ) {
                setPausedHostOnlyKey(instanceKey);
              } else if (data === YOUTUBE_PLAYER_STATE.PLAYING || data === YOUTUBE_PLAYER_STATE.BUFFERING) {
                setPausedHostOnlyKey((prev) => (prev === instanceKey ? null : prev));
              }
            },
            onError: ({ data }) => {
              if (disposed) {
                return;
              }
              targetHandle?.dispose();
              externalPlayoutRef.current = null;
              setReadyKey(instanceKey);
              livePropsRef.current.onFailure(failureFromYouTubeError(data));
              livePropsRef.current.onExternalFailedFlag(true);
            },
          },
        });
      })
      .catch(() => {
        if (disposed) {
          return;
        }
        externalPlayoutRef.current = null;
        setReadyKey(instanceKey);
        livePropsRef.current.onFailure(failureForApiLoadError());
        livePropsRef.current.onExternalFailedFlag(true);
      });

    const hostNode = mountRef.current;
    return () => {
      disposed = true;
      externalPlayoutRef.current = null;
      youtubeRef.current = null;
      targetHandle?.dispose();
      try {
        ytPlayer?.destroy();
      } catch {
        // Ignore teardown errors if player initialization never finished.
      }
      hostNode?.replaceChildren();
    };
  }, [youtubeVideoId, instanceKey, externalPlayoutRef]);

  useEffect(() => {
    youtubeRef.current?.setVolume(volume);
  }, [readyKey, volume]);

  const directMedia = useMemo(() => {
    if (parsed.kind !== "directVideo") {
      return null;
    }
    return {
      key: `ext-${sourceSeq}-${retryAttempt}-${parsed.url}`,
      media: createDirectPlayer(parsed.url),
    };
  }, [parsed, retryAttempt, sourceSeq]);

  const directEvents = useMemo<PlayerEvents>(
    () => ({
      start: onRoomTarget,
      onOutOfWindow: onSkipToRoom,
      onSlow: () => undefined,
      onError: ({ reason }) => {
        onFailure(failureForDirectVideoError(reason));
        onExternalFailedFlag(true);
      },
    }),
    [onExternalFailedFlag, onFailure, onRoomTarget, onSkipToRoom],
  );

  if (parsed.kind === "empty") {
    return (
      <Alert
        type="info"
        showIcon
        data-testid="external-url-empty"
        title="Chưa có đường dẫn External URL"
        description="Host dán link YouTube hoặc URL video trực tiếp ở thẻ Source phía dưới để cả phòng cùng xem."
      />
    );
  }

  if (parsed.kind === "invalid") {
    return (
      <Alert
        type="error"
        showIcon
        data-testid="external-url-invalid"
        title="Đường dẫn External URL không hợp lệ"
        description={parsed.reason}
      />
    );
  }

  const virtualBrowserLockedReason = sourceLockedReason("virtualBrowser");
  const fillStyle: CSSProperties | undefined = fill
    ? { flex: "1 1 0", minHeight: 0, display: "flex", flexDirection: "column" }
    : undefined;

  return (
    <Flex vertical gap="small" style={fillStyle}>
      {failure && (
        <Alert
          type="error"
          showIcon
          data-testid="external-url-error"
          title="Không phát được External URL"
          description={
            <Flex vertical gap="small">
              <span>{failure.message}</span>
              <Space wrap>
                <Button size="small" onClick={onRetry} data-testid="external-url-retry-btn">
                  Thử lại
                </Button>
                {failure.suggestVirtualBrowser && (
                  <>
                    {isHost && (
                      <Button
                        size="small"
                        disabled={virtualBrowserLockedReason !== null}
                        onClick={onSwitchToVirtualBrowser}
                        data-testid="external-url-switch-virtual-browser-btn"
                      >
                        Đổi sang Virtual Browser
                      </Button>
                    )}
                    <Typography.Text type="secondary" data-testid="external-url-virtual-browser-note">
                      {virtualBrowserLockedReason ??
                        "Nếu muốn cả phòng cùng xem nội dung này, Host đổi Source sang Virtual Browser."}
                    </Typography.Text>
                  </>
                )}
              </Space>
            </Flex>
          }
        />
      )}

      {parsed.kind === "youtube" && (
        <Flex vertical gap="small" style={fillStyle}>
          {ytPausedHostOnly && !isHost && playbackControl === "hostOnly" && roomPlaying && (
            <Alert
              type="info"
              showIcon
              data-testid="external-url-host-only-paused"
              title="Playback Control đang đặt Host Only — bạn đã tạm dừng cục bộ trong khung YouTube"
              action={
                <Button size="small" type="primary" onClick={onSkipToRoom} data-testid="external-url-resync-btn">
                  Đồng bộ lại với phòng
                </Button>
              }
            />
          )}
          {ytLoading && !failure && <LoadingStageNote stage="join.loading" />}
          <div
            ref={mountRef}
            data-testid="youtube-player-frame"
            style={{
              width: "100%",
              maxWidth: fill ? undefined : 854,
              minWidth: YOUTUBE_MIN_VIEWPORT_WIDTH_PX,
              minHeight: YOUTUBE_RECOMMENDED_HEIGHT_PX,
              ...(fill ? { flex: "1 1 0" } : { aspectRatio: "16 / 9" }),
              display: failure ? "none" : "block",
            }}
          />
        </Flex>
      )}

      {parsed.kind === "directVideo" && directMedia && !failure && (
        <div data-testid="external-direct-video-wrapper" style={fillStyle}>
          <MediaFileVideo
            key={directMedia.key}
            videoRef={videoRef}
            playerRef={playerRef}
            player={directMedia.media}
            events={directEvents}
            hidden={hidden}
            blurred={false}
            volume={volume}
            fill={fill}
            onMetadata={onVideoMetadata}
            onLoadedData={onVideoLoaded}
            onEnded={onEnded}
          />
        </div>
      )}
    </Flex>
  );
}
