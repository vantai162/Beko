import { describe, expect, it } from "vitest";

import {
  DEFAULT_DRIFT_CORRECTION,
  MAX_SEEK_LEAD_MS,
  SEEK_LEAD_GAIN,
  decideCorrection,
  median,
  nextSeekLeadMs,
} from "~/lib/sync/driftCorrection";

const rate = DEFAULT_DRIFT_CORRECTION;

describe("decideCorrection", () => {
  it("leaves the rate alone inside the dead zone", () => {
    expect(decideCorrection(rate.deadZoneMs, rate)).toEqual({ kind: "rate", rate: 1 });
  });

  it("slows a Viewer that is ahead and speeds up one that is behind, in proportion to the error", () => {
    const errorMs = rate.convergeMs * 0.01;

    expect(decideCorrection(errorMs, rate)).toEqual({ kind: "rate", rate: 0.99 });
    expect(decideCorrection(-errorMs, rate)).toEqual({ kind: "rate", rate: 1.01 });
  });

  it("caps the rate change", () => {
    const errorMs = rate.seekThresholdMs - 1;

    expect(decideCorrection(errorMs, rate)).toEqual({ kind: "rate", rate: 1 - rate.maxRateDelta });
  });

  it("seeks once the error reaches the seek threshold", () => {
    expect(decideCorrection(-rate.seekThresholdMs, rate)).toEqual({ kind: "seek" });
  });

  it("only seeks, never nudges, under the seek method", () => {
    const seek = { ...rate, method: "seek" as const, seekThresholdMs: 100 };

    expect(decideCorrection(99, seek)).toEqual({ kind: "rate", rate: 1 });
    expect(decideCorrection(100, seek)).toEqual({ kind: "seek" });
  });

  it("does nothing when Drift Correction is off (Free)", () => {
    expect(decideCorrection(60_000, { ...rate, method: "off" })).toEqual({ kind: "rate", rate: 1 });
  });
});

describe("median", () => {
  it("takes the middle value, averaging the two middle ones for an even count", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe("rate steps", () => {
  it("rounds the rate to whole steps and never asks for less than one step", () => {
    expect(decideCorrection(1, { ...rate, deadZoneMs: 0 })).toEqual({ kind: "rate", rate: 1 - rate.rateStep });
    expect(decideCorrection(-rate.convergeMs * 0.0124, rate)).toEqual({ kind: "rate", rate: 1 + 2 * rate.rateStep });
  });
});

describe("nextSeekLeadMs", () => {
  it("seeks further ahead after landing behind, less after landing ahead, within bounds", () => {
    expect(nextSeekLeadMs(10, -200)).toBe(10 + SEEK_LEAD_GAIN * 200);
    expect(nextSeekLeadMs(150, 100)).toBe(150 - SEEK_LEAD_GAIN * 100);
    expect(nextSeekLeadMs(0, 50)).toBe(0);
    expect(nextSeekLeadMs(MAX_SEEK_LEAD_MS, -500)).toBe(MAX_SEEK_LEAD_MS);
  });
});
