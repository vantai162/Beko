import { describe, expect, it } from "vitest";

import type { RoomBreakState } from "~/lib/contracts";
import {
  BREAK_RESUME_COUNTDOWN_MS,
  IDLE_BREAK_STATE,
  breakCountdownSecondsLeft,
  buildBreakReturnBannerText,
  formatMissedBreakDuration,
  getBreakOverrideAccess,
} from "./breakRequest";

describe("breakRequest", () => {
  it("computes 3-2-1 countdown seconds remaining cleanly", () => {
    const resuming: RoomBreakState = {
      ...IDLE_BREAK_STATE,
      active: true,
      phase: "resuming",
      requesterViewerId: "v-1",
      requesterDisplayName: "Lan",
      resumeAtServerMs: 10_000 + BREAK_RESUME_COUNTDOWN_MS,
    };

    expect(breakCountdownSecondsLeft(resuming, 10_000)).toBe(3);
    expect(breakCountdownSecondsLeft(resuming, 11_200)).toBe(2);
    expect(breakCountdownSecondsLeft(resuming, 12_900)).toBe(1);
    expect(breakCountdownSecondsLeft(resuming, 13_500)).toBe(0);
    expect(breakCountdownSecondsLeft(IDLE_BREAK_STATE, 10_000)).toBe(0);
  });

  it("formats missed break duration as m:ss or h:mm:ss with no private catch-up message", () => {
    expect(formatMissedBreakDuration(151_000)).toBe("2:31");
    expect(buildBreakReturnBannerText(151_000)).toContain("Bạn đã lỡ 2:31");
    expect(buildBreakReturnBannerText(151_000)).toContain("không có xem lại riêng");
  });

  it("enforces Playback Control permissions for early resume and cancel overrides", () => {
    expect(getBreakOverrideAccess("everyone", false, false, false).allowed).toBe(true);
    expect(getBreakOverrideAccess("hostOnly", true, false, false).allowed).toBe(true);

    const guestBlocked = getBreakOverrideAccess("hostOnly", false, false, false);
    expect(guestBlocked.allowed).toBe(false);
    expect(guestBlocked.lockedReason).toContain("Host Only");

    expect(getBreakOverrideAccess("hostOnly", false, true, true).allowed).toBe(true);
  });
});
