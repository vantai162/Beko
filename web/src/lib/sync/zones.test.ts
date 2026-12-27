import { describe, expect, it } from "vitest";

import {
  CLIENT_PLAYBACK_ZONES,
  SERVER_STREAM_ZONES,
  YOUTUBE_PLAYBACK_ZONES,
  initialZoneState,
  nextZoneState,
  startRecovery,
  type ZoneInput,
  type ZoneState,
  type ZoneThresholds,
} from "~/lib/sync/zones";

const TICK_MS = 100;
const t = CLIENT_PLAYBACK_ZONES;

// Chạy một chuỗi số đo 10 Hz; trả vùng sau mỗi tick.
function run(inputs: (atMs: number) => Omit<ZoneInput, "atMs">, durationMs: number, thresholds: ZoneThresholds = t) {
  let state: ZoneState = initialZoneState(0);
  const zones = [];
  for (let atMs = TICK_MS; atMs <= durationMs; atMs += TICK_MS) {
    state = nextZoneState(state, { atMs, ...inputs(atMs) }, thresholds);
    zones.push(state.zone);
  }
  return zones;
}

const changes = (zones: readonly string[]) => zones.filter((z, i) => i > 0 && z !== zones[i - 1]).length;

// Nhiễu giả ngẫu nhiên có hạt giống, để test lặp lại được.
function noise(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return x / 2_147_483_648 - 0.5;
  };
}

describe("zones", () => {
  it("stays In sync while the error stays inside the band", () => {
    const zones = run(() => ({ errorMs: t.inSyncEnterMs, stalled: false }), 10_000);

    expect(new Set(zones)).toEqual(new Set(["inSync"]));
  });

  it("moves to Correcting only after the error has stayed out for the dwell time", () => {
    const zones = run(() => ({ errorMs: -(t.inSyncExitMs + 1), stalled: false }), 2_000);

    expect(zones[t.leaveDwellMs / TICK_MS - 2]).toBe("inSync");
    expect(zones[t.leaveDwellMs / TICK_MS]).toBe("correcting");
  });

  it("returns to In sync once the error has stayed under the enter threshold for the settle time", () => {
    const zones = run((atMs) => ({ errorMs: atMs < 2_000 ? 200 : 5, stalled: false }), 6_000);
    const backAt = zones.lastIndexOf("correcting") + 1;

    expect(zones[backAt]).toBe("inSync");
    expect((backAt + 1) * TICK_MS - 2_000).toBeGreaterThanOrEqual(t.settleMs);
  });

  it("does not flap back to In sync when the error hovers around the exit threshold", () => {
    const next = noise(7);
    // Lệch dao động quanh ngưỡng rời In sync, biên độ bằng khoảng hysteresis.
    const amplitude = t.inSyncExitMs - t.inSyncEnterMs;
    const zones = run(() => ({ errorMs: t.inSyncExitMs + next() * amplitude, stalled: false }), 60_000);
    const left = zones.indexOf("correcting");

    expect(left).toBeGreaterThan(0);
    expect(zones.slice(left)).not.toContain("inSync");
  });

  it("does not flap out of In sync when the error hovers around the enter threshold", () => {
    const next = noise(5);
    const amplitude = t.inSyncExitMs - t.inSyncEnterMs;
    const zones = run(() => ({ errorMs: t.inSyncEnterMs + next() * amplitude, stalled: false }), 60_000);

    expect(changes(zones)).toBe(0);
  });

  it("does not flap on noise as large as the steady-state error measured in the lab", () => {
    const next = noise(11);
    // p99 |lệch| lúc ổn định lớn nhất đo được (v2, drift 0,2%) là 41 ms; nhiễu ±40 ms quanh 0.
    const zones = run(() => ({ errorMs: next() * 80, stalled: false }), 60_000);

    expect(changes(zones)).toBe(0);
  });

  it("becomes Lagging when the video stalls longer than the stall threshold, and not before", () => {
    const short = run(
      (atMs) => ({ errorMs: null, stalled: atMs >= 1_000 && atMs < 1_000 + t.stallMs - TICK_MS }),
      4_000,
    );
    const long = run((atMs) => ({ errorMs: null, stalled: atMs >= 1_000 && atMs < 4_000 }), 5_000);

    expect(short).not.toContain("lagging");
    expect(long[(1_000 + t.stallMs) / TICK_MS - 1]).toBe("lagging");
  });

  it("goes from a stall to Correcting, then back to In sync once Drift Correction has pulled the Viewer in", () => {
    const zones = run(
      (atMs) =>
        atMs < 3_000 ? { errorMs: null, stalled: atMs >= 1_000 } : { errorMs: atMs < 4_000 ? 300 : 5, stalled: false },
      8_000,
    );
    const order = zones.filter((z, i) => i === 0 || z !== zones[i - 1]);

    expect(order).toEqual(["inSync", "lagging", "correcting", "inSync"]);
  });

  it("stays Lagging through a burst of short stalls instead of blinking between Lagging and Correcting", () => {
    // Lag mãn tính đo ở lab (v4, 650 kbps): đứng 400–600 ms, cách nhau 1,5 s trở lên. Ở đây ngắn hơn ngưỡng giữ.
    const gapMs = t.leaveDwellMs - TICK_MS;
    const period = t.stallMs + 200 + gapMs;
    const zones = run((atMs) => ({ errorMs: 400, stalled: atMs % period < t.stallMs + 200 }), 20_000);
    const firstLagging = zones.indexOf("lagging");

    expect(firstLagging).toBeGreaterThanOrEqual(0);
    expect(changes(zones.slice(firstLagging))).toBe(0);
  });

  it("becomes Lagging when Skew stays beyond tolerance after Correcting for too long", () => {
    const zones = run(() => ({ errorMs: 120, stalled: false }), t.correctingTimeoutMs + 2_000);
    const correctingFrom = zones.indexOf("correcting");
    const laggingFrom = zones.indexOf("lagging");

    expect(laggingFrom - correctingFrom).toBe(t.correctingTimeoutMs / TICK_MS);
  });

  it("keeps the zone when nothing can be measured (Room paused or seeking), even past the correcting timeout", () => {
    const zones = run(
      (atMs) => ({ errorMs: atMs < 2_000 ? 200 : null, stalled: false }),
      t.correctingTimeoutMs + 4_000,
    );

    expect(zones[zones.length - 1]).toBe("correcting");
  });

  it("after a seek, clears Lagging and stays Correcting through the reload stall until back In sync", () => {
    let state = nextZoneState(initialZoneState(0), { atMs: 0, errorMs: null, stalled: true }, t);
    state = nextZoneState(state, { atMs: 400, errorMs: null, stalled: true }, t);
    expect(state.zone).toBe("lagging");

    state = startRecovery(state, 1_000);
    const zones = [];
    for (let atMs = 1_100; atMs <= 4_000; atMs += TICK_MS) {
      // Nạp lại 1,5 s sau seek, rồi lệch nhỏ.
      const reloading = atMs < 2_500;
      state = nextZoneState(state, { atMs, errorMs: reloading ? null : 10, stalled: reloading }, t);
      zones.push(state.zone);
    }

    expect(new Set(zones.slice(0, 24))).toEqual(new Set(["correcting"]));
    expect(zones.at(-1)).toBe("inSync");
    expect(state.recoveringSinceMs).toBeNull();
  });

  it("falls back to the normal rules when recovery takes longer than the correcting timeout", () => {
    let state = startRecovery(initialZoneState(0), 0);
    for (let atMs = TICK_MS; atMs <= t.correctingTimeoutMs + t.stallMs; atMs += TICK_MS) {
      state = nextZoneState(state, { atMs, errorMs: null, stalled: true }, t);
    }

    expect(state.zone).toBe("lagging");
  });

  it("has a set of thresholds for each Delivery Mode, with a hysteresis band", () => {
    for (const thresholds of [CLIENT_PLAYBACK_ZONES, SERVER_STREAM_ZONES, YOUTUBE_PLAYBACK_ZONES]) {
      expect(thresholds.inSyncEnterMs).toBeLessThan(thresholds.inSyncExitMs);
      expect(thresholds.settleMs).toBeGreaterThanOrEqual(thresholds.leaveDwellMs);
    }
  });
});
