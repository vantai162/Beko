import { describe, expect, it } from "vitest";

import {
  clampManualOffset,
  detectAudioDevice,
  estimatePerceivedSkewMs,
  MANUAL_OFFSET_MAX_MS,
  MANUAL_OFFSET_MIN_MS,
  perceivedAudioSnapshot,
  PERCEIVED_AUDIO_LATENCY_SOURCE,
  readOutputLatencyMs,
} from "~/lib/skew/perceived";

describe("readOutputLatencyMs", () => {
  it("đổi giây sang ms và bỏ giá trị 0/âm/không hữu hạn", () => {
    expect(readOutputLatencyMs({ outputLatency: 0.12 })).toBe(120);
    expect(readOutputLatencyMs({ outputLatency: 0 })).toBeNull();
    expect(readOutputLatencyMs({ outputLatency: -0.1 })).toBeNull();
    expect(readOutputLatencyMs({ outputLatency: Number.NaN })).toBeNull();
    expect(readOutputLatencyMs({})).toBeNull();
    expect(readOutputLatencyMs(null)).toBeNull();
  });
});

describe("detectAudioDevice", () => {
  it("dò thiết bị đầu ra và đánh dấu Bluetooth theo nhãn", () => {
    const devices = [
      { kind: "audioinput", label: "Micro" },
      { kind: "audiooutput", label: "Tai nghe Bluetooth SBC" },
    ];
    expect(detectAudioDevice(devices)).toEqual({ label: "Tai nghe Bluetooth SBC", bluetooth: true });
    expect(detectAudioDevice([{ kind: "audiooutput", label: "Loa có dây" }])).toEqual({
      label: "Loa có dây",
      bluetooth: false,
    });
    expect(detectAudioDevice([])).toBeNull();
  });
});

describe("clampManualOffset", () => {
  it("giới hạn thanh chỉnh trong khoảng cho phép", () => {
    expect(clampManualOffset(900)).toBe(MANUAL_OFFSET_MAX_MS);
    expect(clampManualOffset(-900)).toBe(MANUAL_OFFSET_MIN_MS);
    expect(clampManualOffset(75)).toBe(75);
    expect(clampManualOffset(Number.NaN)).toBe(0);
  });
});

describe("perceivedAudioSnapshot", () => {
  it("dùng outputLatency cộng với lệch thủ công và cảnh báo Bluetooth", () => {
    const snapshot = perceivedAudioSnapshot({
      outputLatencyMs: 180,
      manualOffsetMs: 20,
      device: { label: "Tai nghe Bluetooth", bluetooth: true },
      outputLatencyAvailable: true,
    });
    expect(snapshot.source).toBe(PERCEIVED_AUDIO_LATENCY_SOURCE.outputLatency);
    expect(snapshot.compensationMs).toBe(200);
    expect(snapshot.warning).toContain("Bluetooth");
  });

  it("rơi về lệch thủ công khi trình duyệt không báo outputLatency", () => {
    const snapshot = perceivedAudioSnapshot({
      outputLatencyMs: null,
      manualOffsetMs: 40,
      device: null,
      outputLatencyAvailable: true,
    });
    expect(snapshot.source).toBe(PERCEIVED_AUDIO_LATENCY_SOURCE.manual);
    expect(snapshot.compensationMs).toBe(40);
    expect(snapshot.warning).toContain("outputLatency");
  });

  it("không cảnh báo khi đã có outputLatency và không phải Bluetooth", () => {
    const snapshot = perceivedAudioSnapshot({
      outputLatencyMs: 25,
      manualOffsetMs: 0,
      device: { label: "Loa có dây", bluetooth: false },
      outputLatencyAvailable: true,
    });
    expect(snapshot.warning).toBeNull();
    expect(snapshot.compensationMs).toBe(25);
  });
});

describe("estimatePerceivedSkewMs", () => {
  it("cộng bù âm thanh vào Skew render để log, không đổi Skew render", () => {
    const snapshot = perceivedAudioSnapshot({
      outputLatencyMs: 150,
      manualOffsetMs: -30,
      device: null,
      outputLatencyAvailable: true,
    });
    expect(estimatePerceivedSkewMs({ renderSkewMs: 20, snapshot })).toBe(140);
  });
});
