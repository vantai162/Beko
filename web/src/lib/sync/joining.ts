import type { Anchor } from "~/lib/contracts";
import { positionAtMs } from "~/lib/sync/anchor";
import { runCommand, type CommandClock, type CommandPlan, type PlayoutTarget } from "~/lib/sync/commands";

// Joining (sync-policy.md mục 10, 16): Viewer vào giữa chừng hoặc vào lại nạp trước mà không hiện, rồi nhập vào tại một
// mốc hẹn giờ tính từ vị trí ngoại suy của Room. Room không chờ và không dừng vì họ.

// 8 mẫu: p99 sai số clock 2,5 ms trên WAN (docs/research/client-playback-sync.md, bảng hội tụ); ~2 s ở nhịp ping 250 ms.
export const JOIN_MIN_CLOCK_SAMPLES = 8;
// Lựa chọn: thời gian từ lúc lên kế hoạch tới mốc nhập vào, ~4 lần seek + đứng sau seek chậm nhất đo được (265 ms,
// client-playback-sync.md). Seek không kịp thì gấp đôi, tối đa bằng lead lệnh lớn nhất (CommandLead.MaxCommandLeadMs).
export const JOIN_PREPARE_MS = 1000;
export const JOIN_MAX_PREPARE_MS = 4000;
// Preroll khi nhập vào: lead mà Drift Correction học được ở lần đầu sau play() từ trạng thái dừng là 80–137 ms, trung vị
// ~108 ms (lab hub và joining của #20, #13: 5 Viewer × 6 lượt, Chrome 159). INITIAL_SEEK_LEAD_MS 200 ms làm Viewer vừa
// vào đi trước 100–140 ms ở cửa sổ đầu.
export const JOIN_SEEK_LEAD_MS = 100;
// Một frame ở 24 fps: play() trễ mốc hơn chừng này nghĩa là seek chưa xong kịp, nhập lại với thời gian chuẩn bị dài hơn.
export const JOIN_MAX_LATE_MS = 42;

// Ghi chú từng giai đoạn chỉ người đang Joining thấy.
export type JoinPhase = "connecting" | "reconnecting" | "clock" | "waitingForFile" | "loading" | "merging";

// Room đang dừng: về đúng vị trí dừng, không ngoại suy theo thời gian (lỗi của Jellyfin SyncPlay,
// docs/research/jellyfin-syncplay.md). Room đang phát: preroll tới vị trí Room tại mốc nhập vào rồi play() đúng mốc,
// như lệnh resume; video đã chạy sẵn (vào lại) thì chỉ seek tới vị trí Room.
export function planMerge(
  anchor: Anchor,
  serverNowMs: number,
  videoPlaying: boolean,
  prepareMs: number,
  seekLeadMs: number,
): CommandPlan {
  if (!anchor.playing) {
    return { action: "pause", atServerMs: Math.max(serverNowMs, anchor.atServerMs), seekToMs: anchor.positionMs };
  }
  if (videoPlaying) {
    return { action: "seekPlaying", atServerMs: Math.max(serverNowMs, anchor.atServerMs), anchor };
  }
  const mergeAtMs = Math.max(serverNowMs + prepareMs, anchor.atServerMs);
  return { action: "play", atServerMs: mergeAtMs, prerollToMs: positionAtMs(anchor, mergeAtMs) + seekLeadMs };
}

export type JoinOptions = {
  room: () => { anchor: Anchor; seq: number };
  videoPlaying: () => boolean;
  seekLeadMs: number;
  onPhase: (phase: "loading" | "merging") => void;
};

export type JoinOutcome = { attempts: number; prepareMs: number; lateMs: number; plan: CommandPlan };

// Lệnh tới giữa lúc Joining thì lên kế hoạch lại theo mốc mới; nhập vào trễ thì thử lại với thời gian chuẩn bị gấp đôi.
export async function runJoin(target: PlayoutTarget, clock: CommandClock, options: JoinOptions): Promise<JoinOutcome> {
  let prepareMs = JOIN_PREPARE_MS;
  for (let attempts = 1; ; attempts++) {
    const { anchor, seq } = options.room();
    const plan = planMerge(anchor, clock.serverNowMs(), options.videoPlaying(), prepareMs, options.seekLeadMs);
    options.onPhase("loading");
    const tracked: PlayoutTarget = {
      ...target,
      seekTo: async (positionMs) => {
        await target.seekTo(positionMs);
        options.onPhase("merging");
      },
    };
    const outcome = await runCommand(plan, tracked, clock, options.seekLeadMs, () => options.room().seq === seq);
    if ("superseded" in outcome) {
      continue;
    }
    const late = plan.action === "play" && outcome.lateMs > JOIN_MAX_LATE_MS;
    if (late && prepareMs * 2 <= JOIN_MAX_PREPARE_MS) {
      target.pause();
      prepareMs *= 2;
      continue;
    }
    return { attempts, prepareMs, lateMs: outcome.lateMs, plan };
  }
}

export function isClockReadyToJoin(sampleCount: number): boolean {
  return sampleCount >= JOIN_MIN_CLOCK_SAMPLES;
}
