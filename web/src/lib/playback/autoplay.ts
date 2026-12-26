// Chrome từ chối play() có tiếng khi người xem chưa thao tác gì trên trang (vừa mở link hay reload); tắt tiếng thì luôn
// được phép. Phát không tiếng để Viewer vẫn đúng nhịp với Room, tiếng bật lại khi họ bấm vào trang.

type PlayableMedia = { muted: boolean; play: () => Promise<void> };

// true: đang phát mà không có tiếng vì trình duyệt chặn.
export async function playOrMute(media: PlayableMedia): Promise<boolean> {
  try {
    await media.play();
    return false;
  } catch (error) {
    if (media.muted || !(error instanceof Error && error.name === "NotAllowedError")) {
      throw error;
    }
    media.muted = true;
    await media.play();
    return true;
  }
}

// Bật tiếng khi chưa đủ quyền thì Chrome dừng luôn video: phát lại không tiếng. Trả true nếu vẫn bị chặn.
export async function restoreSound(media: PlayableMedia & { readonly paused: boolean }): Promise<boolean> {
  const wasPlaying = !media.paused;
  media.muted = false;
  if (!wasPlaying || !media.paused) {
    return false;
  }
  media.muted = true;
  await media.play();
  return true;
}
