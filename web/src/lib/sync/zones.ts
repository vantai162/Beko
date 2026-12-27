// Ba vùng In sync / Correcting / Lagging của một Viewer (sync-policy.md mục 1). Ngưỡng lấy từ số đo của
// docs/research/sync-zones.md (#6); vùng đổi theo hysteresis và thời gian giữ để chip trạng thái không nhấp nháy.

export type SyncZone = "inSync" | "correcting" | "lagging";

// Nhịp tính vùng: bằng nhịp lab đã đo (sync-zones.md), mịn hơn mọi thời gian giữ (≥ 300 ms).
export const ZONE_TICK_MS = 100;

export type ZoneThresholds = {
  // |lệch| vượt mức này (giữ đủ leaveDwellMs) thì rời In sync.
  inSyncExitMs: number;
  // |lệch| dưới mức này (giữ đủ settleMs) thì về In sync. Khoảng giữa hai mức là hysteresis.
  inSyncEnterMs: number;
  leaveDwellMs: number;
  settleMs: number;
  // Room đang phát mà video đứng yên lâu hơn mức này: Lagging.
  stallMs: number;
  // Đã sửa lâu hơn mức này mà vẫn ngoài In sync: Lagging ("Skew vẫn vượt ngưỡng sau khi đã sửa").
  correctingTimeoutMs: number;
};

// errorMs: trung vị lệch trong cửa sổ Drift Correction (dương: đi trước Room); null khi không đo được (Room dừng, đang
// seek). stalled: Room đang phát mà video không chạy.
export type ZoneInput = { atMs: number; errorMs: number | null; stalled: boolean };

export type ZoneState = {
  zone: SyncZone;
  sinceMs: number;
  // Vùng ứng viên và lúc nó bắt đầu đúng liên tục; chỉ đổi vùng khi ứng viên giữ đủ lâu.
  candidate: SyncZone | null;
  candidateSinceMs: number;
  stalledSinceMs: number | null;
  stallEndedAtMs: number | null;
  // Lagging vì đứng hình (hết đứng thì sang Correcting) hay vì sửa quá lâu (chỉ ra khi về In sync).
  laggingCause: "stall" | "timeout" | null;
  // Đang hồi phục sau seek từ lúc này (startRecovery); null khi không.
  recoveringSinceMs: number | null;
};

export function initialZoneState(atMs: number): ZoneState {
  return {
    zone: "inSync",
    sinceMs: atMs,
    candidate: null,
    candidateSinceMs: atMs,
    stalledSinceMs: null,
    stallEndedAtMs: null,
    laggingCause: null,
    recoveringSinceMs: null,
  };
}

function enter(state: ZoneState, zone: SyncZone, atMs: number, laggingCause: ZoneState["laggingCause"]): ZoneState {
  const recoveringSinceMs = zone === "inSync" ? null : state.recoveringSinceMs;
  return { ...state, zone, sinceMs: atMs, candidate: null, candidateSinceMs: atMs, laggingCause, recoveringSinceMs };
}

// Seek: mọi người cùng nhảy, trạng thái Lagging bị xoá, chỉ tính thời gian hồi phục (sync-policy.md mục 15). Viewer ở
// Correcting tới khi về In sync; đứng hình hay lệch trong lúc đó không thành Lagging, trừ khi hồi phục lâu hơn
// correctingTimeoutMs (đợt Correcting dài nhất đo được khi không lag mãn tính, sync-zones.md).
export function startRecovery(state: ZoneState, atMs: number): ZoneState {
  return {
    ...enter(state, "correcting", atMs, null),
    stalledSinceMs: null,
    stallEndedAtMs: null,
    recoveringSinceMs: atMs,
  };
}

// Vùng mà số đo hiện tại chỉ ra, chưa tính thời gian giữ; null: giữ vùng hiện tại (trong hysteresis, chưa có số đo).
function wantedZone(state: ZoneState, input: ZoneInput, t: ZoneThresholds): SyncZone | null {
  if (input.errorMs === null) {
    return null;
  }
  const size = Math.abs(input.errorMs);
  if (size <= t.inSyncEnterMs) {
    return "inSync";
  }
  if (size <= t.inSyncExitMs) {
    return null;
  }
  return state.zone === "lagging" ? "lagging" : "correcting";
}

export function nextZoneState(state: ZoneState, input: ZoneInput, t: ZoneThresholds): ZoneState {
  const stalledSinceMs = input.stalled ? (state.stalledSinceMs ?? input.atMs) : null;
  const stallEnded = !input.stalled && state.stalledSinceMs !== null;
  const recoveryOver =
    state.recoveringSinceMs !== null && input.atMs - state.recoveringSinceMs >= t.correctingTimeoutMs;
  const current = {
    ...state,
    stalledSinceMs,
    stallEndedAtMs: stallEnded ? input.atMs : state.stallEndedAtMs,
    recoveringSinceMs: recoveryOver ? null : state.recoveringSinceMs,
  };
  if (current.recoveringSinceMs !== null) {
    const wanted = wantedZone(current, input, t);
    if (wanted !== "inSync") {
      return { ...current, candidate: null, candidateSinceMs: input.atMs };
    }
    const candidateSinceMs = current.candidate === "inSync" ? current.candidateSinceMs : input.atMs;
    return input.atMs - candidateSinceMs >= t.settleMs
      ? enter(current, "inSync", input.atMs, null)
      : { ...current, candidate: "inSync", candidateSinceMs };
  }

  if (stalledSinceMs !== null) {
    const stalledLongEnough = input.atMs - stalledSinceMs >= t.stallMs;
    return stalledLongEnough && current.zone !== "lagging" ? enter(current, "lagging", input.atMs, "stall") : current;
  }
  if (current.zone === "lagging" && current.laggingCause === "stall") {
    // Hết đứng hình đủ lâu (không đứng lại ngay): Drift Correction kéo về từ đây.
    const resumedMs = input.atMs - (current.stallEndedAtMs ?? input.atMs);
    return resumedMs >= t.leaveDwellMs ? enter(current, "correcting", input.atMs, null) : current;
  }
  if (current.zone === "correcting" && input.atMs - current.sinceMs >= t.correctingTimeoutMs) {
    // Không đo được (Room dừng, đang seek) thì chưa kết luận.
    if (input.errorMs !== null && Math.abs(input.errorMs) > t.inSyncEnterMs) {
      return enter(current, "lagging", input.atMs, "timeout");
    }
  }

  const wanted = wantedZone(current, input, t);
  if (wanted === null || wanted === current.zone) {
    return { ...current, candidate: null, candidateSinceMs: input.atMs };
  }
  const candidateSinceMs = current.candidate === wanted ? current.candidateSinceMs : input.atMs;
  const dwellMs = wanted === "inSync" ? t.settleMs : t.leaveDwellMs;
  if (input.atMs - candidateSinceMs >= dwellMs) {
    return enter(current, wanted, input.atMs, null);
  }
  return { ...current, candidate: wanted, candidateSinceMs };
}

// Client Playback: số đo lab `playout-lab.sh zones` / `zones-degraded`, 6 lượt × 5 Viewer, chạy lại bằng
// docs/research/scripts/zone-replay.mjs (docs/research/sync-zones.md, mục Số đo).
export const CLIENT_PLAYBACK_ZONES: ZoneThresholds = {
  // Nửa mục tiêu p99 Skew cặp 90 ms của (Client Playback, Media File): hai Viewer cùng ở In sync thì cặp không vượt.
  // p99 |lệch| lúc ổn định đo được 10–57 ms (trung vị 26 ms).
  inSyncExitMs: 45,
  // Hysteresis 15 ms: ≥ 3 lần độ lệch chuẩn 2–5 ms của lệch tự đo (client-playback-sync.md mục 3).
  inSyncEnterMs: 30,
  // Bằng cửa sổ trung vị của Drift Correction (DRIFT_ERROR_WINDOW_MS): một cửa sổ lệch mới là một số đo độc lập.
  leaveDwellMs: 500,
  // Gấp đôi leaveDwellMs: về In sync chậm hơn rời đi, chip không nhấp nháy khi lệch vừa xuống dưới ngưỡng.
  settleMs: 1000,
  // Lớn hơn đứng hình vặt 100–200 ms đo được khi phát bản đã hạ dưới băng thông giới hạn, nhỏ hơn đợt đứng ngắn nhất của
  // lag thật (390 ms) và cao hơn 200–265 ms Chrome đứng sau mỗi seek (client-playback-sync.md mục 3).
  stallMs: 300,
  // Đợt Correcting dài nhất đo được khi không lag mãn tính là 4,9 s (sau resume, mạng giới hạn); sau play 2,4–3,1 s,
  // sau đứng hình 1,3–1,8 s.
  correctingTimeoutMs: 5000,
};

// Server Stream: CHƯA ĐO ĐƯỢC (media server chưa có WebRTC, #70; vòng điều khiển kín ở #5). Tạm dùng ngưỡng của Client
// Playback, trừ thời gian sửa: Server Stream kéo lệch bằng jitterBufferTarget, đổi tối đa 80 ms/s để không méo tiếng
// (LiveKit maxDelayChangePerSec, drift-and-resync.md mục 3.4), nên lệch 600 ms sau một lần đứng cần ~7,5 s (suy ra).
export const SERVER_STREAM_ZONES: ZoneThresholds = {
  ...CLIENT_PLAYBACK_ZONES,
  correctingTimeoutMs: 10_000,
};

// External URL · YouTube IFrame API (#81): bước chỉnh tốc độ ±0.05 (50 ms/s) dưới ngưỡng seek 250 ms + 1,4 s ổn định
// sau seek cần tối đa ~6,1–7,1 s để kéo hết lệch về In sync, vượt 5 s của Media File (7% / 20 ms rVFC).
export const YOUTUBE_PLAYBACK_ZONES: ZoneThresholds = {
  ...CLIENT_PLAYBACK_ZONES,
  correctingTimeoutMs: 10_000,
};
