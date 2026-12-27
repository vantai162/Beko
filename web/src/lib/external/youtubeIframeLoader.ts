import type { YouTubePlayerApi } from "~/lib/external/youtubePlayout";

export type YouTubePlayerOptions = {
  width?: number | string;
  height?: number | string;
  videoId: string;
  playerVars?: Record<string, string | number>;
  events?: {
    onReady?: (event: { target: YouTubeApiInstance }) => void;
    onStateChange?: (event: { target: YouTubeApiInstance; data: number }) => void;
    onPlaybackRateChange?: (event: { target: YouTubeApiInstance; data: number }) => void;
    onError?: (event: { target: YouTubeApiInstance; data: number }) => void;
  };
};

export type YouTubeApiInstance = YouTubePlayerApi & {
  cueVideoById: (videoId: string, startSeconds?: number) => void;
  getIframe: () => HTMLIFrameElement;
  destroy: () => void;
};

export type YouTubeNamespace = {
  Player: new (element: HTMLElement | string, options: YouTubePlayerOptions) => YouTubeApiInstance;
};

type YouTubeWindowGlobals = {
  YT?: YouTubeNamespace;
  onYouTubeIframeAPIReady?: () => void;
};

const YOUTUBE_API_TIMEOUT_MS = 15_000;
const YOUTUBE_IFRAME_API_SRC = "https://www.youtube.com/iframe_api";

let apiPromise: Promise<YouTubeNamespace> | null = null;

// Tải singleton YouTube IFrame API; nếu thất bại (offline/blocker) thì reset để nút Thử lại gọi lại được.
export function loadYouTubeIframeApi(): Promise<YouTubeNamespace> {
  const ytWin = window as unknown as YouTubeWindowGlobals;
  if (ytWin.YT?.Player) {
    return Promise.resolve(ytWin.YT);
  }
  if (apiPromise) {
    return apiPromise;
  }

  apiPromise = new Promise<YouTubeNamespace>((resolve, reject) => {
    const previousReady = ytWin.onYouTubeIframeAPIReady;
    const timeout = setTimeout(() => {
      apiPromise = null;
      reject(new Error("Quá thời gian tải YouTube IFrame API."));
    }, YOUTUBE_API_TIMEOUT_MS);

    ytWin.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      previousReady?.();
      if (ytWin.YT?.Player) {
        resolve(ytWin.YT);
      } else {
        apiPromise = null;
        reject(new Error("window.YT.Player chưa sẵn sàng."));
      }
    };

    const existing = document.querySelector(`script[src="${YOUTUBE_IFRAME_API_SRC}"]`);
    if (!existing) {
      const script = document.createElement("script");
      script.src = YOUTUBE_IFRAME_API_SRC;
      script.async = true;
      script.onerror = () => {
        clearTimeout(timeout);
        apiPromise = null;
        reject(new Error("Không tải được script YouTube IFrame API."));
      };
      document.head.appendChild(script);
    }
  });

  return apiPromise;
}
