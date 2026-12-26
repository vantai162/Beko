// Hai cách đưa Media File vào thẻ <video> (Direct Play, MSE) sau cùng một giao diện (docs/adr/0003, Strategy).
// Player không tự nhảy hay chỉnh tốc độ theo Room: việc đó của playback.hooks.ts.

export type RoomTarget = { positionMs: number; seq: number };

// reason null: lỗi của chính thẻ video. decode: máy này không giải mã được, thử cách phát khác thì có thể được; "maybe" là
// cũng có thể do mạng vừa chập chờn, phải nạp lại mới biết.
export type PlayerFailure = { reason: string | null; decode: boolean | "maybe" };

export type PlayerEvents = {
  // Vị trí Room lúc bắt đầu nạp, để vào giữa phim không phải tải từ đầu.
  start: () => RoomTarget;
  // Viewer tụt lại quá xa, server không còn giữ đoạn đó: phải nhảy tới vị trí Room.
  onOutOfWindow: () => void;
  onError: (failure: PlayerFailure) => void;
  // Server mã hoá hình chậm hơn thời gian thực, hoặc đã theo kịp trở lại.
  onSlow: (slow: boolean) => void;
};

export type MediaPlayer = {
  attach: (video: HTMLVideoElement, events: PlayerEvents) => void;
  // Nạp trước vị trí Room sắp tới, không đổi vị trí đang phát. Chỉ gọi khi có cú seek theo sau: tới lúc đó trình nạp chờ ở
  // vị trí này.
  prepare: (target: RoomTarget) => void;
  detach: () => void;
};

export function createDirectPlayer(url: string): MediaPlayer {
  let attached: HTMLVideoElement | null = null;
  return {
    attach: (video) => {
      attached = video;
      video.src = url;
    },
    // Trình duyệt tự xin đúng khoảng byte quanh điểm seek.
    prepare: () => undefined,
    detach: () => {
      if (attached) {
        releaseVideo(attached);
        attached = null;
      }
    },
  };
}

const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

// Lỗi của thẻ <video>. Mã 4 gộp cả "không giải mã được" lẫn "không tải được" (404, mất mạng), nên phải hỏi lại server.
export async function videoFailure(
  error: Pick<MediaError, "code"> | null,
  src: string,
  http: typeof fetch,
): Promise<PlayerFailure> {
  if (error?.code === MEDIA_ERR_SRC_NOT_SUPPORTED && !src.startsWith("blob:")) {
    const reachable = await http(src, { method: "HEAD" }).then(
      (response) => response.ok,
      () => false,
    );
    return { reason: null, decode: reachable && "maybe" };
  }
  return { reason: null, decode: error?.code === MEDIA_ERR_DECODE || error?.code === MEDIA_ERR_SRC_NOT_SUPPORTED };
}

// Đóng kết nối tải và bắn "emptied" để cú seek đang chờ không treo Joining.
export function releaseVideo(video: HTMLVideoElement): void {
  video.removeAttribute("src");
  video.load();
}
