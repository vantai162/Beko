import { describe, expect, it } from "vitest";

import {
  nextReconnectDelayMs,
  RECONNECT_INITIAL_DELAYS_MS,
  RECONNECT_MAX_ATTEMPTS,
  RECONNECT_STEADY_DELAY_MS,
} from "~/lib/sync/reconnect";

describe("signalR reconnect policy", () => {
  it("retries well past SignalR default 42s window with bounded backoff", () => {
    expect(nextReconnectDelayMs(0)).toBe(RECONNECT_INITIAL_DELAYS_MS[0]);
    expect(nextReconnectDelayMs(1)).toBe(RECONNECT_INITIAL_DELAYS_MS[1]);
    expect(nextReconnectDelayMs(RECONNECT_INITIAL_DELAYS_MS.length)).toBe(RECONNECT_STEADY_DELAY_MS);
    expect(nextReconnectDelayMs(10)).toBe(RECONNECT_STEADY_DELAY_MS);
    expect(nextReconnectDelayMs(RECONNECT_MAX_ATTEMPTS - 1)).toBe(RECONNECT_STEADY_DELAY_MS);
  });

  it("stops after max attempts so onclose can report a clear disconnect error", () => {
    expect(nextReconnectDelayMs(RECONNECT_MAX_ATTEMPTS)).toBeNull();
    expect(nextReconnectDelayMs(RECONNECT_MAX_ATTEMPTS + 5)).toBeNull();
  });
});
