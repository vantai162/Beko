// Vòng điều khiển kín cho Server Stream (#5, #73), port từ media/cmd/pion-fanout/playout_control.go.
// Số đo và nguồn ngưỡng: docs/research/server-stream-sync.md. Không dùng Date.now(): mọi nhịp nhận nowMs().

export type LoopSample = {
  e2eMs: number;
  actualMs: number;
  minimumMs: number;
};

// PlayoutControlInterval: ~15 frame ở 30 fps, đủ trung vị khử nhiễu vsync ~15 ms p99 (#70).
export const PLAYOUT_CONTROL_INTERVAL_MS = 500;
// Dưới nửa chu kỳ quét màn hình 60 Hz, nhỏ hơn thì chỉ là nhiễu đo.
export const PLAYOUT_DEAD_ZONE_MS = 5;
// Bước tối đa 80 ms/s theo LiveKit maxDelayChangePerSec (docs/research/drift-and-resync.md).
export const PLAYOUT_LOOP_GAIN = 0.5;
export const PLAYOUT_MAX_STEP_MS = 40;
// Chỉ chặn chiều giảm: đệm cạn lúc mạng chậm đột ngột không được hạ mức yêu cầu.
export const PLAYOUT_WINDUP_MS = 120;
// Trần của RTCRtpReceiver.jitterBufferTarget (MDN, [S3]).
export const JITTER_BUFFER_TARGET_MAX_MS = 4000;
// Khoảng dư trên mức sàn của Viewer chậm nhất (lựa chọn dự phòng; Bảng 2 research).
export const ROOM_TARGET_MARGIN_MS = 40;
// Vượt mức này thì Viewer là Lagging, để Sync Policy xử lý thay vì kéo cả Room (lựa chọn UX).
export const ROOM_TARGET_MAX_MS = 1000;
// Hạ chậm để một nhịp mạng tốt không làm mục tiêu lên xuống (lựa chọn UX).
export const ROOM_TARGET_FALL_HOLD_MS = 10_000;
export const ROOM_TARGET_FALL_SLACK_MS = 30;
export const ROOM_TARGET_FALL_MS_PER_SEC = 20;
export const ROOM_FLOOR_EXPIRY_MS = 5000;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export type PlayoutLoopState = {
  requestedMs: number;
  started: boolean;
};

export function createPlayoutLoop(): PlayoutLoopState {
  return { requestedMs: 0, started: false };
}

export function stepPlayoutLoop(state: PlayoutLoopState, targetE2EMs: number, sample: LoopSample): number {
  let requested = state.started ? state.requestedMs : sample.actualMs;
  const errorMs = targetE2EMs - sample.e2eMs;
  if (Math.abs(errorMs) > PLAYOUT_DEAD_ZONE_MS) {
    requested += clamp(PLAYOUT_LOOP_GAIN * errorMs, -PLAYOUT_MAX_STEP_MS, PLAYOUT_MAX_STEP_MS);
  }
  requested = Math.max(requested, sample.actualMs - PLAYOUT_WINDUP_MS);
  requested = clamp(requested, Math.max(0, sample.minimumMs - PLAYOUT_MAX_STEP_MS), JITTER_BUFFER_TARGET_MAX_MS);
  state.requestedMs = requested;
  state.started = true;
  return requested;
}

export type FloorReport = { ms: number; atMs: number };

export type RoomTargetState = {
  fixedMs: number;
  floors: Map<string, FloorReport>;
  currentMs: number;
  fallSinceMs: number | null;
};

export function createRoomTarget(fixedMs = 0): RoomTargetState {
  return { fixedMs, floors: new Map(), currentMs: 0, fallSinceMs: null };
}

export function reportFloor(state: RoomTargetState, viewerId: string, floorMs: number, nowMs: number): void {
  state.floors.set(viewerId, { ms: floorMs, atMs: nowMs });
}

export function roomTargetMs(state: RoomTargetState, nowMs: number, marginMs = ROOM_TARGET_MARGIN_MS): number {
  if (state.fixedMs > 0) {
    return state.fixedMs;
  }
  let want = 0;
  for (const [id, floor] of state.floors) {
    if (nowMs - floor.atMs > ROOM_FLOOR_EXPIRY_MS) {
      state.floors.delete(id);
      continue;
    }
    if (floor.ms + marginMs <= ROOM_TARGET_MAX_MS) {
      want = Math.max(want, floor.ms + marginMs);
    }
  }
  const elapsed = state.fallSinceMs === null ? 0 : (nowMs - state.fallSinceMs) / 1000;
  if (want >= state.currentMs) {
    state.currentMs = want;
    state.fallSinceMs = null;
  } else if (want > state.currentMs - ROOM_TARGET_FALL_SLACK_MS) {
    state.fallSinceMs = null;
  } else if (state.fallSinceMs === null) {
    state.fallSinceMs = nowMs;
  } else if (nowMs - state.fallSinceMs >= ROOM_TARGET_FALL_HOLD_MS) {
    state.currentMs = Math.max(want, state.currentMs - ROOM_TARGET_FALL_MS_PER_SEC * elapsed);
  }
  return state.currentMs;
}
