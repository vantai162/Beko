import { describe, expect, it } from "vitest";

import type { Anchor } from "~/lib/contracts";
import { DEFAULT_DRIFT_CORRECTION, INITIAL_SEEK_LEAD_MS } from "~/lib/sync/driftCorrection";
import {
  createDriftController,
  driftCorrectionFor,
  isViewerAway,
  type DriftController,
} from "~/lib/sync/driftController";
import { CLIENT_PLAYBACK_ZONES } from "~/lib/sync/zones";

const FRAME_MS = 1000 / 24;
const TICK_MS = 100;
const playing: Anchor = { positionMs: 0, atServerMs: 0, playing: true };

// Viewer phát lệch errorMs(t) so với Room; trả quyết định cuối cùng và chuỗi vùng theo tick.
function play(controller: DriftController, errorMs: (atMs: number) => number, durationMs: number) {
  const corrections = [];
  const zones = [];
  let nextTick = TICK_MS;
  for (let atMs = 0; atMs <= durationMs; atMs += FRAME_MS) {
    const correction = controller.frame({
      mediaTimeMs: atMs + errorMs(atMs),
      shownAtMs: atMs,
      anchor: playing,
      measuring: true,
    });
    if (correction) {
      corrections.push(correction);
    }
    while (nextTick <= atMs) {
      zones.push(
        controller.tick({
          atMs: nextTick,
          anchor: playing,
          measuring: true,
          videoStopped: false,
          positionMs: 0,
          buffered: true,
        }),
      );
      nextTick += TICK_MS;
    }
  }
  return { corrections, zones };
}

describe("drift controller", () => {
  it("slows a Viewer that runs ahead and reports Correcting while it pulls them back", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);

    const { corrections, zones } = play(controller, () => 120, 3_000);

    expect(corrections.at(-1)).toEqual({ kind: "rate", rate: 1 - DEFAULT_DRIFT_CORRECTION.maxRateDelta });
    expect(zones.at(-1)).toBe("correcting");
  });

  it("asks for a seek once the error passes the seek threshold", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);

    const { corrections } = play(controller, () => -DEFAULT_DRIFT_CORRECTION.seekThresholdMs - 50, 1_000);

    expect(corrections.at(-1)).toEqual({ kind: "seek" });
  });

  it("stays In sync and leaves the rate alone inside the dead zone", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);

    const { corrections, zones } = play(controller, () => 5, 3_000);

    expect(corrections.every((c) => c.kind === "rate" && c.rate === 1)).toBe(true);
    expect(new Set(zones)).toEqual(new Set(["inSync"]));
  });

  it("learns the seek lead from the first window after a seek", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);
    controller.restart(true);

    play(controller, () => -100, 1_000);

    expect(controller.seekLeadMs()).toBeGreaterThan(INITIAL_SEEK_LEAD_MS);
  });

  it("reports Lagging when the video stops while the Room plays", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);
    let zone = controller.tick({
      atMs: 0,
      anchor: playing,
      measuring: true,
      videoStopped: true,
      positionMs: 0,
      buffered: true,
    });
    for (let atMs = TICK_MS; atMs <= CLIENT_PLAYBACK_ZONES.stallMs; atMs += TICK_MS) {
      zone = controller.tick({
        atMs,
        anchor: playing,
        measuring: true,
        videoStopped: true,
        positionMs: 0,
        buffered: true,
      });
    }

    expect(zone).toBe("lagging");
  });

  it("does not judge a Viewer while they are not measuring (seeking, Joining, Away)", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);

    const correction = controller.frame({ mediaTimeMs: 9_000, shownAtMs: 0, anchor: playing, measuring: false });
    let zone = controller.tick({
      atMs: 0,
      anchor: playing,
      measuring: false,
      videoStopped: true,
      positionMs: 0,
      buffered: true,
    });
    for (let atMs = TICK_MS; atMs <= 2_000; atMs += TICK_MS) {
      zone = controller.tick({
        atMs,
        anchor: playing,
        measuring: false,
        videoStopped: true,
        positionMs: 0,
        buffered: true,
      });
    }

    expect(correction).toBeNull();
    expect(zone).toBe("inSync");
  });
});

describe("Free", () => {
  it("turns Drift Correction off: never nudges or seeks, however large the error", () => {
    const controller = createDriftController(driftCorrectionFor("free"), CLIENT_PLAYBACK_ZONES, 0);

    const { corrections } = play(controller, () => 2_000, 3_000);

    expect(corrections.length).toBeGreaterThan(0);
    expect(corrections.every((c) => c.kind === "rate" && c.rate === 1)).toBe(true);
  });

  it("still measures: a Viewer out of sync is Lagging, never Correcting", () => {
    const controller = createDriftController(driftCorrectionFor("free"), CLIENT_PLAYBACK_ZONES, 0);

    const { zones } = play(controller, () => 200, 3_000);

    expect(zones).not.toContain("correcting");
    expect(zones.at(-1)).toBe("lagging");
  });

  it("keeps Drift Correction on under every other Sync Policy", () => {
    expect(driftCorrectionFor("waitForAll").method).toBe("rate");
    expect(driftCorrectionFor("degradeThenSkip").method).toBe("rate");
  });

  it("takes effect at once when the Host switches mid-playback", () => {
    const controller = createDriftController(driftCorrectionFor("waitForAll"), CLIENT_PLAYBACK_ZONES, 0);
    expect(play(controller, () => 120, 1_000).corrections.at(-1)).not.toEqual({ kind: "rate", rate: 1 });
    expect(controller.currentZone()).toBe("correcting");

    controller.setConfig(driftCorrectionFor("free"));

    expect(controller.currentZone()).toBe("lagging");
    expect(play(controller, () => 120, 1_000).corrections.at(-1)).toEqual({ kind: "rate", rate: 1 });

    controller.setConfig(driftCorrectionFor("degradeThenSkip"));
    expect(controller.currentZone()).toBe("correcting");
  });

  it("while the Room is paused, is In sync only at the pause position with enough data to play on", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);
    const paused: Anchor = { positionMs: 42_000, atServerMs: 0, playing: false };
    const tick = (atMs: number, positionMs: number, buffered: boolean) =>
      controller.tick({ atMs, anchor: paused, measuring: true, videoStopped: true, positionMs, buffered });
    const run = (fromMs: number, toMs: number, positionMs: number, buffered: boolean) => {
      let zone = tick(fromMs, positionMs, buffered);
      for (let atMs = fromMs + TICK_MS; atMs <= toMs; atMs += TICK_MS) {
        zone = tick(atMs, positionMs, buffered);
      }
      return zone;
    };

    expect(run(0, 1_000, 42_000, false)).toBe("lagging");
    expect(run(1_100, 2_000, 41_000, true)).toBe("correcting");
    expect(run(2_100, 4_000, 42_000, true)).toBe("inSync");
  });
});

describe("Away safeguards in Room", () => {
  it("exempts Picture-in-Picture from Away even when the tab is hidden", () => {
    expect(isViewerAway("visible", false)).toBe(false);
    expect(isViewerAway("hidden", false)).toBe(true);
    expect(isViewerAway("hidden", true)).toBe(false);
  });

  it("keeps Drift Correction running for audio on the Worker tick while the tab is hidden", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);
    controller.restart(true);
    const corrections = [];
    let zone = "inSync";

    // Tab ẩn: rVFC ngừng, chỉ có Worker tick mỗi 100 ms đo currentTime âm thanh; không đánh giá Lagging khi Away.
    for (let atMs = 0; atMs <= 1_500; atMs += TICK_MS) {
      const correction = controller.audioSample({
        positionMs: atMs + 120,
        atMs,
        anchor: playing,
        measuring: true,
      });
      if (correction) {
        corrections.push(correction);
      }
      zone = controller.tick({
        atMs,
        anchor: playing,
        measuring: false,
        videoStopped: false,
        positionMs: atMs + 120,
        buffered: true,
      });
    }

    expect(corrections.at(-1)).toEqual({ kind: "rate", rate: 1 - DEFAULT_DRIFT_CORRECTION.maxRateDelta });
    expect(zone).toBe("inSync");
    // Mẫu currentTime nền không làm sai lệch seekLeadMs vốn học từ frame video rVFC.
    expect(controller.seekLeadMs()).toBe(INITIAL_SEEK_LEAD_MS);
  });

  it("requests a seek for large audio drift while Away and stays off under Free", () => {
    const controller = createDriftController(DEFAULT_DRIFT_CORRECTION, CLIENT_PLAYBACK_ZONES, 0);
    let last = null;
    for (let atMs = 0; atMs <= 1_000; atMs += TICK_MS) {
      last = controller.audioSample({
        positionMs: atMs - DEFAULT_DRIFT_CORRECTION.seekThresholdMs - 50,
        atMs,
        anchor: playing,
        measuring: true,
      });
    }
    expect(last).toEqual({ kind: "seek" });

    controller.setConfig(driftCorrectionFor("free"));
    controller.restart(false);
    let freeLast = null;
    for (let atMs = 0; atMs <= 1_000; atMs += TICK_MS) {
      freeLast = controller.audioSample({
        positionMs: atMs + 2_000,
        atMs,
        anchor: playing,
        measuring: true,
      });
    }
    expect(freeLast).toEqual({ kind: "rate", rate: 1 });
  });
});
