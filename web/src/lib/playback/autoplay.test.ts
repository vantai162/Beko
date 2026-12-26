import { describe, expect, it } from "vitest";

import { playOrMute, restoreSound } from "~/lib/playback/autoplay";

function fakeMedia(errorName: string | null) {
  const media = {
    muted: false,
    playing: false,
    play: async () => {
      if (errorName && !media.muted) {
        throw Object.assign(new Error("từ chối"), { name: errorName });
      }
      media.playing = true;
    },
  };
  return media;
}

describe("playOrMute", () => {
  it("keeps the Viewer playing without sound when the browser blocks autoplay", async () => {
    const media = fakeMedia("NotAllowedError");

    expect(await playOrMute(media)).toBe(true);
    expect(media).toMatchObject({ playing: true, muted: true });
  });

  it("leaves the sound alone when playback is allowed or fails for another reason", async () => {
    const allowed = fakeMedia(null);
    expect(await playOrMute(allowed)).toBe(false);
    expect(allowed.muted).toBe(false);

    const interrupted = fakeMedia("AbortError");
    await expect(playOrMute(interrupted)).rejects.toThrow();
    expect(interrupted.muted).toBe(false);
  });
});

describe("restoreSound", () => {
  // Như Chrome: bỏ tắt tiếng mà chưa có thao tác hợp lệ thì video bị dừng.
  function mutedVideo(allowed: boolean) {
    let muted = true;
    const video = {
      paused: false,
      get muted() {
        return muted;
      },
      set muted(next: boolean) {
        muted = next;
        if (!next && !allowed) {
          video.paused = true;
        }
      },
      play: async () => {
        video.paused = false;
      },
    };
    return video;
  }

  it("never leaves the video stopped when the browser refuses the sound", async () => {
    const refused = mutedVideo(false);
    expect(await restoreSound(refused)).toBe(true);
    expect([refused.paused, refused.muted]).toEqual([false, true]);

    const allowed = mutedVideo(true);
    expect(await restoreSound(allowed)).toBe(false);
    expect([allowed.paused, allowed.muted]).toEqual([false, false]);
  });
});
