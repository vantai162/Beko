import { describe, expect, it } from "vitest";
import type { SegmentClient, SegmentReply } from "~/lib/playback/segmentClient";
import {
  BUFFER_AHEAD_MS,
  BUFFER_BEHIND_MS,
  createTrackFeeder,
  FAILED_RUN_ATTEMPTS,
  type TrackSink,
} from "~/lib/playback/trackFeeder";

const quota = () => Object.assign(new Error("đầy"), { name: "QuotaExceededError" });
const settle = async () => {
  for (let i = 0; i < 300; i++) {
    await Promise.resolve();
  }
};

// File dài 10 phút, mỗi đoạn 1 s, keyframe mỗi 2 s; run bắt đầu ngay tại chỗ xin.
function setup(durationMs = 600_000) {
  const state = {
    currentMs: 0,
    focusMs: null as number | null,
    runs: 0,
    startOf: new Map<string, number>(),
    override: null as SegmentReply | null,
    appended: [] as string[],
    removed: [] as Array<[number, number]>,
    requests: [] as string[],
    errors: [] as string[],
    skips: 0,
    ends: 0,
    gaps: 0,
    appendError: null as (() => Error) | null,
    appendGate: null as Promise<void> | null,
  };
  const sleepers: Array<() => void> = [];
  const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
  const segment = (runId: string, index: number): SegmentReply => {
    const startMs = state.startOf.get(runId)! + index * 1000;
    return startMs >= durationMs
      ? { kind: "end" }
      : {
          kind: "segment",
          runId,
          index,
          startMs,
          endMs: startMs + 1000,
          keyframe: startMs % 2000 === 0,
          slow: false,
          data: encode(`${startMs}`),
        };
  };
  const reply = (normal: () => SegmentReply) => {
    const { override } = state;
    state.override = null;
    return Promise.resolve(override ?? normal());
  };
  const client: SegmentClient = {
    at: (atMs, seq) => {
      state.requests.push(`at ${atMs} seq ${seq}`);
      return reply(() => {
        const runId = `r${++state.runs}`;
        state.startOf.set(runId, Math.floor(atMs / 1000) * 1000);
        return segment(runId, 0);
      });
    },
    next: (runId, index) => {
      state.requests.push(`next ${runId}/${index}`);
      return reply(() => segment(runId, index));
    },
    init: (runId) => Promise.resolve(encode(`init ${runId}`)),
  };
  const sink: TrackSink = {
    append: async (data) => {
      if (state.appendError) {
        throw state.appendError();
      }
      await state.appendGate;
      state.appended.push(new TextDecoder().decode(data));
    },
    remove: (fromMs, toMs) => {
      state.removed.push([fromMs, toMs]);
      return Promise.resolve();
    },
    reset: () => undefined,
  };
  const feeder = createTrackFeeder({
    client,
    sink,
    currentMs: () => state.currentMs,
    focusMs: () => state.focusMs ?? state.currentMs,
    sleep: () => new Promise((resolve) => sleepers.push(resolve)),
    onOutOfWindow: () => state.skips++,
    onEnd: () => state.ends++,
    onGap: () => state.gaps++,
    onError: (reason, decode) => state.errors.push(decode ? `giải mã: ${reason}` : reason),
    onSlow: () => undefined,
  });
  const tick = async () => {
    sleepers.splice(0).forEach((wake) => wake());
    await settle();
  };
  return { state, feeder, tick };
}

describe("track feeder", () => {
  it("nạp init trước đoạn đầu và dừng khi đủ buffer phía trước", async () => {
    const { state, feeder, tick } = setup();
    feeder.seekTo(0, 1);
    await settle();

    expect(state.appended.slice(0, 3)).toEqual(["init r1", "0", "1000"]);
    expect(state.appended).toHaveLength(1 + BUFFER_AHEAD_MS / 1000);

    state.currentMs = 3000;
    await tick();
    expect(state.appended.at(-1)).toBe(`${BUFFER_AHEAD_MS + 2000}`);
  });

  it("sắp nhảy tới mép buffer thì nạp tiếp ngay, không ngủ hết nhịp", async () => {
    const { state, feeder } = setup();
    feeder.seekTo(0, 1);
    await settle();
    const loaded = state.appended.length;
    expect(feeder.covers(BUFFER_AHEAD_MS)).toBe(true);
    expect(feeder.buffered(BUFFER_AHEAD_MS)).toBe(false);
    expect(feeder.buffered(BUFFER_AHEAD_MS / 2)).toBe(true);

    state.focusMs = BUFFER_AHEAD_MS;
    feeder.wake();
    await settle();

    expect(state.appended.length).toBeGreaterThan(loaded);
    expect(feeder.buffered(BUFFER_AHEAD_MS)).toBe(true);
  });

  it("chỉ cắt buffer đã xem tại keyframe, giữ lại phần tua lùi ngắn", async () => {
    const { state, feeder, tick } = setup();
    feeder.seekTo(0, 1);
    await settle();
    state.currentMs = 25_000;
    await tick();

    const cut = Math.floor((25_000 - BUFFER_BEHIND_MS) / 2000) * 2000;
    expect(state.removed).toHaveLength(1);
    expect(state.removed[0]![1]).toBeLessThan(cut);
    expect(state.removed[0]![1]).toBeGreaterThan(cut - 1000);
    expect(feeder.covers(cut)).toBe(true);
    expect(feeder.covers(cut - 1)).toBe(false);
  });

  it("seek tới giữa lúc append không bị đoạn cũ ghi đè", async () => {
    const { state, feeder, tick } = setup();
    feeder.seekTo(0, 1);
    await settle();
    let open = () => undefined as void;
    state.appendGate = new Promise((resolve) => (open = resolve));
    state.currentMs = 1000;
    await tick();
    feeder.seekTo(300_000, 2);
    state.focusMs = 300_000;
    state.appendGate = null;
    open();
    await settle();

    expect(state.requests).toContain("at 300000 seq 2");
    expect(feeder.covers(310_000)).toBe(true);
    expect(feeder.covers(5000)).toBe(false);
  });

  it("giữ buffer cũ tới khi thẻ video thật sự nhảy sang chỗ mới", async () => {
    const { state, feeder, tick } = setup();
    feeder.seekTo(0, 1);
    await settle();
    feeder.seekTo(300_000, 2);
    state.focusMs = 300_000;
    await tick();
    expect(state.removed).toEqual([]);

    state.currentMs = 300_000;
    state.focusMs = null;
    await tick();
    expect(state.removed.map(([, to]) => to)).toEqual([299_990, Infinity]);
  });

  it("run bị thay thì xin lại đúng chỗ đã nạp tới", async () => {
    const { state, feeder, tick } = setup();
    feeder.seekTo(0, 1);
    await settle();
    state.override = { kind: "replaced" };
    state.currentMs = 1000;
    await tick();

    expect(state.requests.at(-1)).toMatch(/^at 30000 seq 1$|^next r2/);
    expect(state.requests).toContain("at 30000 seq 1");
    expect(state.appended).toContain("init r2");
    expect(feeder.covers(1000)).toBe(true);
  });

  it("mất kết nối thì thử lại, không báo lỗi", async () => {
    const { state, feeder, tick } = setup();
    state.override = { kind: "retry" };
    feeder.seekTo(0, 1);
    await settle();
    expect(state.appended).toEqual([]);
    await tick();
    expect(state.appended[1]).toBe("0");
    expect(state.errors).toEqual([]);
  });

  it("ngoài cửa sổ của server thì báo để nhảy tới vị trí Room", async () => {
    const { state, feeder, tick } = setup();
    feeder.seekTo(0, 1);
    await settle();
    state.override = { kind: "outOfWindow" };
    state.currentMs = 1000;
    await tick();
    expect(state.skips).toBe(1);
    state.currentMs = 90_000;
    await tick();
    expect(state.requests).toContain("at 90000 seq 1");
  });

  it("hết quota thì bỏ phần đã xem rồi nạp tiếp, không mất đoạn nào", async () => {
    const { state, feeder, tick } = setup();
    feeder.seekTo(0, 1);
    await settle();
    state.currentMs = 9000;
    state.appendError = quota;
    await tick();
    expect(state.removed).toEqual([[0, 7990]]);
    state.appendError = null;
    await tick();

    expect(state.appended[31]).toBe("30000");
    expect(state.errors).toEqual([]);
  });

  it("hết file thì báo kết thúc một lần và không đụng vào buffer nữa", async () => {
    const { state, feeder, tick } = setup(20_000);
    feeder.seekTo(0, 1);
    await settle();
    expect([state.ends, feeder.ended()]).toEqual([1, true]);

    state.currentMs = 19_000;
    await tick();
    expect(state.removed).toEqual([]);
    expect(feeder.covers(25_000)).toBe(true);
  });

  it("lỗi tạo luồng chỉ báo sau vài lần, lỗi vĩnh viễn báo ngay", async () => {
    const { state, feeder, tick } = setup();
    const failed = { kind: "failed", reason: "hỏng", permanent: false } as const;
    state.override = failed;
    feeder.seekTo(0, 1);
    await settle();
    for (let i = 1; i < FAILED_RUN_ATTEMPTS; i++) {
      expect(state.errors).toEqual([]);
      state.override = failed;
      await tick();
    }
    expect(state.errors).toEqual(["hỏng"]);

    const other = setup();
    other.state.override = { ...failed, permanent: true };
    other.feeder.seekTo(0, 1);
    await settle();
    expect(other.state.errors).toEqual(["hỏng"]);
  });

  it("track vào muộn hơn chỗ xin thì báo chỗ trống tới đâu, và không xin lại", async () => {
    const { state, feeder } = setup();
    state.override = {
      kind: "segment",
      runId: "r0",
      index: 0,
      startMs: 2000,
      endMs: 3000,
      keyframe: true,
      slow: false,
      data: new ArrayBuffer(1),
    };
    state.startOf.set("r0", 2000);
    feeder.seekTo(0, 1);
    await settle();

    expect(state.gaps).toBe(1);
    expect(feeder.gapEndMs(500)).toBe(2000);
    expect(feeder.gapEndMs(2000)).toBeNull();
    expect(feeder.covers(500)).toBe(true);
    expect(state.requests.filter((r) => r.startsWith("at"))).toEqual(["at 0 seq 1"]);
  });

  it("đã nhảy tới chỗ có dữ liệu thì thôi, dù đổi sang giây làm mất phần lẻ", async () => {
    const { state, feeder } = setup();
    state.override = {
      kind: "segment",
      runId: "r0",
      index: 0,
      startMs: 1003,
      endMs: 2003,
      keyframe: true,
      slow: false,
      data: new ArrayBuffer(1),
    };
    state.startOf.set("r0", 1003);
    feeder.seekTo(0, 1);
    await settle();

    expect((1003 / 1000) * 1000).toBeLessThan(1003);
    expect(feeder.gapEndMs((1003 / 1000) * 1000)).toBeNull();
    expect(feeder.gapEndMs(1001)).toBe(1003);
  });
});
