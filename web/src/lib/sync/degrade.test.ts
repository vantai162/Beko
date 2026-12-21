import { describe, expect, it } from "vitest";

import {
  CLIENT_PLAYBACK_DEGRADE,
  SERVER_STREAM_DEGRADE,
  initialDegradeState,
  nextDegrade,
  type DegradeAction,
  type DegradeState,
  type DegradeThresholds,
} from "~/lib/sync/degrade";
import type { SyncZone } from "~/lib/sync/zones";

const TICK_MS = 100;
const t = CLIENT_PLAYBACK_DEGRADE;

type Step = { atMs: number; action: DegradeAction; level: number };

function run(
  zoneAt: (atMs: number) => SyncZone,
  durationMs: number,
  levels: number,
  thresholds: DegradeThresholds = t,
) {
  let state: DegradeState = initialDegradeState(0, thresholds);
  const actions: Step[] = [];
  for (let atMs = TICK_MS; atMs <= durationMs; atMs += TICK_MS) {
    const step = nextDegrade(state, atMs, zoneAt(atMs), levels, thresholds);
    state = step.state;
    if (step.action !== "none") {
      actions.push({ atMs, action: step.action, level: state.level });
    }
  }
  return actions;
}

// Lag mãn tính: một đợt Lagging lagMs mỗi periodMs, bắt đầu từ startMs.
const chronic = (startMs: number, periodMs: number, lagMs: number) => (atMs: number) =>
  atMs >= startMs && (atMs - startMs) % periodMs < lagMs ? "lagging" : "inSync";

describe("Degrade then Skip", () => {
  it("never steps in for a single transient stall", () => {
    const actions = run((atMs) => (atMs >= 10_000 && atMs < 13_000 ? "lagging" : "inSync"), 60_000, 3);

    expect(actions).toEqual([]);
  });

  it("degrades a Viewer whose lag keeps coming back", () => {
    const actions = run(chronic(10_000, 3_000, 600), 40_000, 3);

    expect(actions[0]?.action).toBe("degrade");
    expect(actions[0].level).toBe(1);
  });

  it("waits for the new level to load before judging it", () => {
    const actions = run(chronic(10_000, 3_000, 600), 60_000, 3);

    expect(actions[1].atMs - actions[0].atMs).toBeGreaterThanOrEqual(t.settleAfterSwitchMs);
  });

  it("skips once the lowest level still lags", () => {
    const actions = run(chronic(5_000, 3_000, 600), 120_000, 2);

    expect(actions.map((a) => a.action).slice(0, 2)).toEqual(["degrade", "skip"]);
  });

  it("skips straight away when the Viewer does not allow being degraded", () => {
    const actions = run(chronic(5_000, 3_000, 600), 40_000, 1);

    expect(actions[0]?.action).toBe("skip");
  });

  it("degrades a Viewer that stays Lagging for long, even in one episode", () => {
    const actions = run((atMs) => (atMs >= 10_000 ? "lagging" : "inSync"), 30_000, 3);

    expect(actions[0]).toMatchObject({ action: "degrade", atMs: 10_000 + t.laggingMs });
  });

  it("goes back up only after staying out of Lagging for the upgrade wait", () => {
    const actions = run(
      (atMs) => (atMs < 30_000 ? chronic(5_000, 3_000, 600)(atMs) : "inSync"),
      30_000 + t.upgradeStableMs + 5_000,
      3,
    );
    const upgrade = actions.find((a) => a.action === "upgrade");

    expect(upgrade).toBeDefined();
    expect(upgrade!.atMs - 30_000).toBeGreaterThanOrEqual(t.upgradeStableMs - 3_000);
  });

  it("waits longer before the next try when an upgrade fails right away", () => {
    let state: DegradeState = { ...initialDegradeState(0, t), level: 1 };
    const actions: DegradeAction[] = [];
    // Lên lại lúc ổn định, lag ngay sau đó tới khi bị hạ lại, rồi ổn định.
    for (let atMs = TICK_MS; atMs <= t.upgradeStableMs + 20_000; atMs += TICK_MS) {
      const lag = actions.at(-1) === "upgrade" && atMs > state.lastUpgradeAtMs! + t.settleAfterSwitchMs;
      const step = nextDegrade(state, atMs, lag ? "lagging" : "inSync", 3, t);
      state = step.state;
      if (step.action !== "none") {
        actions.push(step.action);
      }
    }

    expect(actions).toEqual(["upgrade", "degrade"]);
    expect(state.level).toBe(1);
    expect(state.upgradeStableMs).toBe(t.upgradeStableMs * t.upgradeBackoff);
  });

  it("has a set of thresholds for each Delivery Mode, with upgrade slower than degrade", () => {
    for (const thresholds of [CLIENT_PLAYBACK_DEGRADE, SERVER_STREAM_DEGRADE]) {
      expect(thresholds.upgradeStableMs).toBeGreaterThan(thresholds.windowMs);
      expect(thresholds.maxUpgradeStableMs).toBeGreaterThanOrEqual(thresholds.upgradeStableMs);
    }
  });
});
