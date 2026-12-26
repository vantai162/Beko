import type { Anchor, PlaybackCommand } from "~/lib/contracts";
import { positionAtMs } from "~/lib/sync/anchor";
import { CLIENT_PLAYBACK_ZONES } from "~/lib/sync/zones";

// Cách Viewer làm một lệnh hẹn giờ (docs/research/client-playback-sync.md, đề xuất 2):
// - play/resume: lúc đang dừng, seek trước tới positionMs + lead (preroll) rồi play() đúng mốc, vì Chrome còn đứng
//   200–265 ms sau play();
// - pause: dừng đúng mốc rồi seek về positionMs, nên mọi Viewer dừng ở cùng một frame; Viewer đang đi sau (Lagging)
//   thì phát tiếp tới positionMs rồi mới dừng, không nhảy, không bỏ sót (sync-policy.md mục 15);
// - seek lúc đang phát: tới mốc thì seek tới vị trí Room tại (bây giờ + lead);
// - seek lúc đang dừng: tới mốc thì seek tới positionMs.
// Room đang phát mà video của Viewer còn dừng (lệnh play bị lệnh này thay trước mốc của nó) thì làm như play.
export type CommandPlan =
  | { action: "play"; atServerMs: number; prerollToMs: number }
  | { action: "pause"; atServerMs: number; seekToMs: number }
  | { action: "seekPlaying"; atServerMs: number; anchor: Anchor }
  | { action: "seekPaused"; atServerMs: number; seekToMs: number };

export function planCommand(
  previous: Anchor,
  command: PlaybackCommand,
  seekLeadMs: number,
  videoPlaying: boolean,
): CommandPlan {
  const { anchor } = command;
  if (!anchor.playing) {
    return previous.playing || command.kind === "pause"
      ? { action: "pause", atServerMs: anchor.atServerMs, seekToMs: anchor.positionMs }
      : { action: "seekPaused", atServerMs: anchor.atServerMs, seekToMs: anchor.positionMs };
  }
  if (videoPlaying) {
    return { action: "seekPlaying", atServerMs: anchor.atServerMs, anchor };
  }
  return { action: "play", atServerMs: anchor.atServerMs, prerollToMs: anchor.positionMs + seekLeadMs };
}

export type PlayoutTarget = {
  play: () => Promise<void>;
  pause: () => void;
  seekTo: (positionMs: number) => Promise<void>;
  positionMs: () => number;
  // Đang phát hoặc đang chờ dữ liệu để phát (video không bị pause).
  advancing: () => boolean;
};

// Đi sau trong dead zone của In sync thì dừng rồi seek như mọi người (lệch dưới một frame rưỡi ở 24 fps).
export const PAUSE_CATCH_UP_MIN_MS = CLIENT_PLAYBACK_ZONES.inSyncExitMs;
// Lựa chọn UX: bằng timeout chờ mặc định của Wait for All; đi sau xa hơn thì nhảy, không bắt cả phòng chờ thêm.
export const PAUSE_CATCH_UP_MAX_MS = 15_000;
// Nửa frame ở 24 fps: dừng trễ nhất chừng này sau vị trí dừng rồi seek lùi về đúng frame.
export const PAUSE_CATCH_UP_POLL_MS = 20;

export type CommandClock = {
  serverNowMs: () => number;
  sleep: (ms: number) => Promise<void>;
};

// Quay vòng vài ms cuối vì setTimeout trễ không đều; ngủ từng nhịp ≤ 100 ms để luôn dùng offset mới nhất.
export const COMMAND_SPIN_MS = 4;
export const COMMAND_MAX_SLEEP_MS = 100;

export async function waitUntilServerMs(atServerMs: number, clock: CommandClock): Promise<void> {
  for (let remaining = atServerMs - clock.serverNowMs(); remaining > COMMAND_SPIN_MS;) {
    await clock.sleep(Math.min(remaining - COMMAND_SPIN_MS, COMMAND_MAX_SLEEP_MS));
    remaining = atServerMs - clock.serverNowMs();
  }
  while (clock.serverNowMs() < atServerMs) {
    // quay vòng tới mốc
  }
}

export type CommandOutcome = { lateMs: number; marginMs: number } | { superseded: true };

// marginMs: còn bao lâu tới mốc lúc bắt đầu làm lệnh (âm là lệnh tới trễ); lateMs: làm trễ bao nhiêu so với mốc.
export async function runCommand(
  plan: CommandPlan,
  target: PlayoutTarget,
  clock: CommandClock,
  seekLeadMs: number,
  isCurrent: () => boolean,
): Promise<CommandOutcome> {
  const marginMs = plan.atServerMs - clock.serverNowMs();
  if (plan.action === "play") {
    await target.seekTo(plan.prerollToMs);
  }
  await waitUntilServerMs(plan.atServerMs, clock);
  if (!isCurrent()) {
    return { superseded: true };
  }
  const lateMs = clock.serverNowMs() - plan.atServerMs;
  switch (plan.action) {
    case "play":
      await target.play();
      break;
    case "pause": {
      const behindMs = plan.seekToMs - target.positionMs();
      if (target.advancing() && behindMs > PAUSE_CATCH_UP_MIN_MS && behindMs <= PAUSE_CATCH_UP_MAX_MS) {
        while (target.advancing() && target.positionMs() < plan.seekToMs) {
          if (!isCurrent()) {
            return { superseded: true };
          }
          await clock.sleep(PAUSE_CATCH_UP_POLL_MS);
        }
      }
      target.pause();
      await target.seekTo(plan.seekToMs);
      break;
    }
    case "seekPlaying":
      await target.seekTo(positionAtMs(plan.anchor, clock.serverNowMs() + seekLeadMs));
      // Room có thể đã dừng trong lúc chờ đoạn.
      if (!isCurrent()) {
        return { superseded: true };
      }
      if (!target.advancing()) {
        await target.play();
      }
      break;
    case "seekPaused":
      await target.seekTo(plan.seekToMs);
      break;
  }
  return { lateMs, marginMs };
}
