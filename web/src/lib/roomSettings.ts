import type {
  PlaybackControl,
  PlayoutPriority,
  QualityCeilingSpec,
  RoomQualityCeiling,
  SourceKind,
  SyncPolicy,
} from "~/lib/contracts";
import { isLiveSourceKind } from "~/lib/source/sourceRules";

export const DEFAULT_PLAYBACK_CONTROL: PlaybackControl = "everyone";

export const SYNC_POLICY_LABELS: Record<SyncPolicy, string> = {
  waitForAll: "Wait for All",
  degradeThenSkip: "Degrade then Skip",
  free: "Free (không chống spoil)",
};

export const SYNC_POLICY_DESCRIPTIONS: Record<SyncPolicy, string> = {
  waitForAll:
    "Cả phòng dừng chờ người đang lag, có giới hạn thời gian. Hết hạn thì riêng người đó nhảy tới vị trí phòng, phòng chạy tiếp.",
  degradeThenSkip:
    "Người lag hạ chất lượng rồi nhảy tới vị trí phòng; phòng không chờ. Nếu tắt tạm hạ thì nhảy thẳng tới nhịp phòng.",
  free: "Không can thiệp gì: tắt cả tự kéo về nhịp phòng. Skew vẫn được đo và ghi để làm nhóm đối chứng.",
};

export const PLAYBACK_CONTROL_LABELS: Record<PlaybackControl, string> = {
  everyone: "Everyone (mặc định)",
  hostOnly: "Host Only",
};

export const PLAYBACK_CONTROL_DESCRIPTIONS: Record<PlaybackControl, string> = {
  everyone: "Mọi Viewer trong Room đều có thể Play, Pause, Seek và cho phòng chạy luôn.",
  hostOnly: "Chỉ Host điều khiển Play, Pause, Seek và cho phòng chạy luôn (nhưng Viewer vẫn tự rút khỏi chờ được).",
};

export const PLAYOUT_PRIORITY_DESCRIPTIONS: Record<PlayoutPriority, string> = {
  synchronized: "Ưu tiên Skew thấp trước, mở khoá Wait for All (độ trễ đầu-cuối tăng khi phòng chờ).",
  interactive: "Ưu tiên độ trễ tương tác thấp trước; chỉ báo cáo Skew và khoá Wait for All.",
};

export const ROOM_SETTINGS_NON_HOST_REASON = "Chỉ Host chỉnh được Room Settings; bạn đang xem ở chế độ chỉ đọc.";
export const WAIT_FOR_ALL_INTERACTIVE_LOCK_REASON =
  "Khoá ở chế độ Interactive: chờ làm đơ màn hình người đang thao tác (sync-policy.md mục 4).";

export const JUMP_TO_LIVE_NON_HOST_REASON = "Chỉ Host đưa được cả phòng về gần live.";
export const JUMP_TO_LIVE_INTERACTIVE_REASON =
  "Khoá ở chế độ Interactive: phòng tự giữ độ trễ thấp và Wait for All bị khoá.";
export const JUMP_TO_LIVE_REQUIRES_WAIT_FOR_ALL_REASON =
  "Chỉ dùng khi Sync Policy là Wait for All (các policy khác không chờ làm trễ live).";

export function isWaitForAllLocked(source: SourceKind, playoutPriority: PlayoutPriority | null): boolean {
  return isLiveSourceKind(source) && playoutPriority === "interactive";
}

export function jumpToLiveAccess(params: {
  source: SourceKind;
  syncPolicy: SyncPolicy;
  playoutPriority: PlayoutPriority | null;
  isHost: boolean;
  joined: boolean;
}): { visible: boolean; enabled: boolean; disabledReason: string | null } {
  if (!isLiveSourceKind(params.source)) {
    return { visible: false, enabled: false, disabledReason: null };
  }
  if (!params.joined) {
    return { visible: true, enabled: false, disabledReason: "Chưa vào Room" };
  }
  if (!params.isHost) {
    return { visible: true, enabled: false, disabledReason: JUMP_TO_LIVE_NON_HOST_REASON };
  }
  if (params.syncPolicy !== "waitForAll") {
    return {
      visible: true,
      enabled: false,
      disabledReason:
        params.playoutPriority === "interactive"
          ? JUMP_TO_LIVE_INTERACTIVE_REASON
          : JUMP_TO_LIVE_REQUIRES_WAIT_FOR_ALL_REASON,
    };
  }
  return { visible: true, enabled: true, disabledReason: null };
}

export function resolveSyncPolicyForSourceChange(
  source: SourceKind,
  playoutPriority: PlayoutPriority | null,
  currentPolicy: SyncPolicy,
): SyncPolicy {
  if (isWaitForAllLocked(source, playoutPriority) && currentPolicy === "waitForAll") {
    return "degradeThenSkip";
  }
  return currentPolicy;
}

export function fallbackInstanceCeiling(roomCeiling: RoomQualityCeiling): QualityCeilingSpec {
  return {
    maxHeight: roomCeiling.maxHeight,
    maxFps: roomCeiling.maxFps,
    maxConcurrentEncodeSlots: 1,
    totalUploadMbps: Math.max(roomCeiling.reservedUploadMbps, 100),
    allowPreEncode: true,
  };
}

export function formatQualityCeilingSummary(ceiling: RoomQualityCeiling): string {
  return `${ceiling.maxHeight}p · ${ceiling.maxFps} fps · giữ chỗ ${ceiling.reservedUploadMbps} Mbit/s`;
}
