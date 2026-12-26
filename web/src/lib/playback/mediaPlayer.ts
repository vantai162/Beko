// Hai cách đưa Media File vào thẻ <video> (Direct Play, MSE) sau cùng một giao diện (docs/adr/0003, Strategy).
// Player không tự nhảy hay chỉnh tốc độ theo Room: việc đó của playback.hooks.ts.

export type RoomTarget = { positionMs: number; seq: number };

export type PlayerEvents = {
  // Vị trí Room lúc bắt đầu nạp, để vào giữa phim không phải tải từ đầu.
  start: () => RoomTarget;
  // Viewer tụt lại quá xa, server không còn giữ đoạn đó: phải nhảy tới vị trí Room.
  onOutOfWindow: () => void;
  onError: (reason: string | null) => void;
};

export type MediaPlayer = {
  attach: (video: HTMLVideoElement, events: PlayerEvents) => void;
  // Nạp trước vị trí Room sắp tới, không đổi vị trí đang phát.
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

// Đóng kết nối tải và bắn "emptied" để cú seek đang chờ không treo Joining.
export function releaseVideo(video: HTMLVideoElement): void {
  video.removeAttribute("src");
  video.load();
}
