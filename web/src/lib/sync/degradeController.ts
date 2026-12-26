// Nối nextDegrade (#6) với Viewer đang xem thật (#11): giữ đồng hồ chỉ chạy lúc xem, và phân biệt Joining do chính lần đổi
// mức gây ra với Joining thường. Không đụng tới video: hook làm theo hành động trả về.

import type { SyncPolicy } from "~/lib/contracts";
import { initialDegradeState, nextDegrade, type DegradeAction, type DegradeThresholds } from "~/lib/sync/degrade";
import type { SyncZone } from "~/lib/sync/zones";

// Vì sao lag (quality.md mục 21). Suy từ lúc Lagging: server báo mã hoá chậm; video thiếu dữ liệu; còn lại là máy.
export type LagCause = "network" | "device" | "server";

export type DegradeTick = {
  atMs: number;
  // Policy đang buộc Viewer này theo Degrade then Skip, Room đang phát và họ đang xem (không Away, chưa hết phim).
  watching: boolean;
  joining: boolean;
  zone: SyncZone;
  // Video không đủ dữ liệu để chạy tiếp.
  starved: boolean;
  // Mức đang phát thật, 0 là mức Viewer chọn; levels gồm cả mức 0.
  level: number;
  levels: number;
};

export type DegradeStep = { action: DegradeAction; level: number; starved: boolean };

export type DegradeController = {
  tick: (input: DegradeTick) => DegradeStep;
  reset: () => void;
};

// Hai tick cách nhau hơn chừng này thì phần dư không tính là thời gian xem (máy ngủ, đang thay thẻ video). Lựa chọn: 10 nhịp.
const MAX_TICK_GAP_MS = 1_000;

// Degrade then Skip áp cho cả phòng, hoặc riêng người mà Wait for All đã thôi chờ (sync-policy.md mục 2, 7).
export const followsDegradeThenSkip = (policy: SyncPolicy, fallenBack: boolean) =>
  policy === "degradeThenSkip" || (policy === "waitForAll" && fallenBack);

export function createDegradeController(thresholds: DegradeThresholds): DegradeController {
  let watchedMs = 0;
  let lastTickMs: number | null = null;
  let lastLevel: number | null = null;
  let state = initialDegradeState(0, thresholds);
  let switchedAtMs: number | null = null;
  let wasJoining = false;
  let joiningFromSwitch = false;
  let laggingTicks = 0;
  let starvedTicks = 0;

  return {
    tick({ atMs, watching, joining, zone, starved, level, levels }) {
      const elapsedMs = lastTickMs === null ? 0 : Math.min(MAX_TICK_GAP_MS, Math.max(0, atMs - lastTickMs));
      lastTickMs = atMs;
      // Mức đổi thật khi server cấp xong, hoặc khi Viewer tự bấm thử lại: cả hai đều nạp lại video.
      if (lastLevel !== null && level !== lastLevel) {
        switchedAtMs = watchedMs;
        state = { ...state, lagging: [], lastSwitchAtMs: watchedMs };
      }
      lastLevel = level;
      if (joining && !wasJoining) {
        joiningFromSwitch = switchedAtMs !== null && watchedMs - switchedAtMs < thresholds.settleAfterSwitchMs;
      }
      if (!joining && wasJoining && joiningFromSwitch) {
        // Mức mới giờ mới bắt đầu phát: thời gian nạp nó không tính là nó lag.
        state = { ...state, lagging: [], lastSwitchAtMs: watchedMs };
        joiningFromSwitch = false;
      }
      wasJoining = joining;
      const idle: DegradeStep = { action: "none", level, starved: false };
      if (!watching || (joining && !joiningFromSwitch)) {
        return idle;
      }

      watchedMs += elapsedMs;
      // Joining thường không phải Lagging (CONTEXT.md), nhưng mức vừa đổi mà mãi không nạp nổi thì phải xét tiếp.
      const loading = joining && switchedAtMs !== null && watchedMs - switchedAtMs < thresholds.settleAfterSwitchMs;
      const effective = !joining ? zone : loading ? "correcting" : "lagging";
      if (effective === "lagging") {
        laggingTicks += 1;
        starvedTicks += starved ? 1 : 0;
      }
      const next = nextDegrade({ ...state, level }, watchedMs, effective, levels, thresholds);
      state = next.state;
      if (next.action === "none") {
        return idle;
      }

      const mostlyStarved = starvedTicks * 2 >= laggingTicks;
      laggingTicks = 0;
      starvedTicks = 0;
      if (next.action !== "skip") {
        switchedAtMs = watchedMs;
      } else if (joining) {
        // Joining tự nhập vào đúng vị trí Room, nhảy thêm chỉ làm hỏng lượt đó.
        return idle;
      }
      return { action: next.action, level: next.state.level, starved: next.action !== "upgrade" && mostlyStarved };
    },

    reset() {
      state = initialDegradeState(watchedMs, thresholds);
      switchedAtMs = null;
      lastLevel = null;
      joiningFromSwitch = false;
      laggingTicks = 0;
      starvedTicks = 0;
    },
  };
}
