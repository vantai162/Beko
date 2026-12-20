import { describe, expect, it } from "vitest";

import { recoveryAfterCommands, type TimelineState } from "~/lib/skew/recovery";

const state = (viewerId: string, atServerMs: number, s: TimelineState["state"]): TimelineState => ({
  viewerId,
  atServerMs,
  state: s,
});

describe("recoveryAfterCommands", () => {
  it("measures from the seek's moment to the last watching Viewer back In sync", () => {
    const states = [
      state("an", 0, "inSync"),
      state("binh", 0, "inSync"),
      state("an", 9_600, "correcting"),
      state("binh", 9_600, "correcting"),
      state("an", 11_200, "inSync"),
      state("binh", 11_900, "inSync"),
    ];

    expect(recoveryAfterCommands([{ atServerMs: 10_000, kind: "seek" }], states)).toEqual([
      { atServerMs: 10_000, kind: "seek", viewers: 2, recoveredMs: 1_900, slowestViewerId: "binh" },
    ]);
  });

  it("leaves out Away and Joining Viewers, as the Room never waits for them", () => {
    const states = [state("an", 0, "inSync"), state("chi", 0, "away"), state("an", 10_800, "inSync")];

    expect(recoveryAfterCommands([{ atServerMs: 10_000, kind: "seek" }], states)[0].viewers).toBe(1);
  });

  it("reports no recovery when someone is still out of sync at the next command", () => {
    const states = [state("an", 0, "inSync"), state("an", 9_600, "correcting"), state("an", 21_000, "inSync")];

    const [first] = recoveryAfterCommands(
      [
        { atServerMs: 10_000, kind: "seek" },
        { atServerMs: 20_000, kind: "pause" },
      ],
      states,
    );

    expect(first).toMatchObject({ recoveredMs: null, slowestViewerId: "an" });
  });

  it("only looks at the command kinds asked for", () => {
    expect(recoveryAfterCommands([{ atServerMs: 10_000, kind: "pause" }], [state("an", 0, "inSync")])).toEqual([]);
  });
});
