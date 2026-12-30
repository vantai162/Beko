import { describe, expect, it } from "vitest";

import {
  JITTER_BUFFER_TARGET_MAX_MS,
  PLAYOUT_DEAD_ZONE_MS,
  createPlayoutLoop,
  createRoomTarget,
  reportFloor,
  roomTargetMs,
  stepPlayoutLoop,
} from "~/lib/playback/playoutControl";

describe("stepPlayoutLoop", () => {
  it("tăng yêu cầu có giới hạn bước và chặn không xuống dưới mức tối thiểu tự nhiên", () => {
    const loop = createPlayoutLoop();
    expect(stepPlayoutLoop(loop, 300, { e2eMs: 300, actualMs: 200, minimumMs: 100 })).toBe(200);
    expect(stepPlayoutLoop(loop, 300, { e2eMs: 400, actualMs: 220, minimumMs: 120 })).toBe(160);
    expect(stepPlayoutLoop(loop, 300, { e2eMs: 500, actualMs: 250, minimumMs: 230 })).toBe(190);
  });

  it("không đổi trong vùng chết và chặn chiều giảm khi đệm cạn (windup)", () => {
    const loop = createPlayoutLoop();
    stepPlayoutLoop(loop, 300, { e2eMs: 300, actualMs: 200, minimumMs: 100 });
    expect(stepPlayoutLoop(loop, 300, { e2eMs: 300 + PLAYOUT_DEAD_ZONE_MS - 1, actualMs: 200, minimumMs: 100 })).toBe(
      200,
    );
    expect(stepPlayoutLoop(loop, 100, { e2eMs: 60, actualMs: 295, minimumMs: 100 })).toBe(220);
  });

  it("giữ yêu cầu trong trần API của jitterBufferTarget", () => {
    const loop = createPlayoutLoop();
    loop.started = true;
    loop.requestedMs = 3990;
    expect(stepPlayoutLoop(loop, 5000, { e2eMs: 1000, actualMs: 3990, minimumMs: 3990 })).toBe(
      JITTER_BUFFER_TARGET_MAX_MS,
    );
  });
});

describe("roomTargetMs", () => {
  it("chọn mức sàn cao nhất cộng khoảng dư và bỏ qua Viewer vượt trần", () => {
    const target = createRoomTarget();
    reportFloor(target, "lan", 100, 0);
    reportFloor(target, "slow4g", 480, 0);
    reportFloor(target, "tight", 1500, 0);
    expect(roomTargetMs(target, 100)).toBe(520);
  });

  it("tăng ngay nhưng giảm chậm sau thời gian giữ", () => {
    const target = createRoomTarget();
    reportFloor(target, "slow", 400, 0);
    expect(roomTargetMs(target, 0)).toBe(440);
    reportFloor(target, "slow", 100, 1000);
    expect(roomTargetMs(target, 1000)).toBe(440);
    reportFloor(target, "slow", 100, 11_000);
    // fallSince = 1000 ms; tại 11_000 ms giảm 20 ms/s × 10 s = 200 → 240 ms;
    // đến 16_000 ms mới chạm want = 140 ms.
    expect(roomTargetMs(target, 11_000)).toBe(240);
    expect(roomTargetMs(target, 16_000)).toBe(140);
  });
});
