import { describe, expect, it } from "vitest";

import { recoveryAfterCommands, recoveryAfterJoins, type TimelineState } from "~/lib/skew/recovery";

const state = (viewerId: string, atServerMs: number, s: TimelineState["state"]): TimelineState => ({
  viewerId,
  atServerMs,
  state: s,
});

describe("recoveryAfterCommands", () => {
  it("measures from when the seek is issued, one lead before it takes effect, to the last watching Viewer back In sync", () => {
    const states = [
      state("an", 0, "inSync"),
      state("binh", 0, "inSync"),
      state("an", 9_600, "correcting"),
      state("binh", 9_600, "correcting"),
      state("an", 11_200, "inSync"),
      state("binh", 11_900, "inSync"),
    ];

    expect(recoveryAfterCommands([{ atServerMs: 10_000, leadMs: 500, kind: "seek" }], states)).toEqual([
      { atServerMs: 10_000, kind: "seek", viewers: 2, recoveredMs: 2_400, slowestViewerId: "binh" },
    ]);
  });

  it("leaves out Away and Joining Viewers, as the Room never waits for them", () => {
    const states = [state("an", 0, "inSync"), state("chi", 0, "away"), state("an", 10_800, "inSync")];

    expect(recoveryAfterCommands([{ atServerMs: 10_000, leadMs: 500, kind: "seek" }], states)[0].viewers).toBe(1);
  });

  it("reports no recovery when someone is still out of sync at the next command", () => {
    const states = [state("an", 0, "inSync"), state("an", 9_600, "correcting"), state("an", 21_000, "inSync")];

    const [first] = recoveryAfterCommands(
      [
        { atServerMs: 10_000, leadMs: 500, kind: "seek" },
        { atServerMs: 20_000, leadMs: 500, kind: "pause" },
      ],
      states,
    );

    expect(first).toMatchObject({ recoveredMs: null, slowestViewerId: "an" });
  });

  it("counts a Viewer who stays In sync through a resume as already recovered", () => {
    const states = [state("an", 0, "inSync"), state("binh", 0, "inSync"), state("binh", 10_400, "correcting")];
    states.push(state("binh", 11_500, "inSync"));

    expect(
      recoveryAfterCommands([{ atServerMs: 10_000, leadMs: 500, kind: "play" }], states, ["play"])[0],
    ).toMatchObject({
      recoveredMs: 2_000,
      slowestViewerId: "binh",
    });
  });

  it("only looks at the command kinds asked for", () => {
    expect(
      recoveryAfterCommands([{ atServerMs: 10_000, leadMs: 500, kind: "pause" }], [state("an", 0, "inSync")]),
    ).toEqual([]);
  });
});

describe("recoveryAfterJoins", () => {
  const joins = [
    { viewerId: "an", atServerMs: 0, rejoined: false },
    { viewerId: "chi", atServerMs: 20_000, rejoined: false },
    { viewerId: "chi", atServerMs: 40_000, rejoined: true },
  ];
  const states = [
    state("chi", 20_000, "joining"),
    state("chi", 23_700, "inSync"),
    state("chi", 40_000, "joining"),
    state("chi", 40_900, "inSync"),
  ];

  it("measures each late join and reconnect from entering the Room to that Viewer's first In sync", () => {
    const leaves = [{ viewerId: "chi", atServerMs: 35_000 }];

    expect(recoveryAfterJoins(joins, states, leaves, 10_000)).toEqual([
      { viewerId: "chi", atServerMs: 20_000, rejoined: false, recoveredMs: 3_700 },
      { viewerId: "chi", atServerMs: 40_000, rejoined: true, recoveredMs: 900 },
    ]);
  });

  it("reports no recovery when the Viewer leaves before getting In sync", () => {
    const leaves = [{ viewerId: "chi", atServerMs: 22_000 }];

    expect(recoveryAfterJoins(joins, states, leaves, 10_000)[0].recoveredMs).toBeNull();
  });
});
