import type {
  DeliveryMode,
  HostChange,
  HostGrace,
  InviteChange,
  PlaybackCommandKind,
  PlaybackControl,
  PlaybackControlChange,
  PlayoutPriority,
  PlayoutPriorityChange,
  QualityCeilingChange,
  RoomNotice,
  SourceChange,
  SourceKind,
  SyncPolicy,
  SyncPolicyChange,
  WaitTimeoutChange,
} from "./contracts";

// Lựa chọn UX (user-journey.md, sync-policy.md mục 17): giữ quyền Host 60 s khi Host thoát trước khi tự chuyển.
export const DEFAULT_HOST_GRACE_MS = 60_000;

// Lựa chọn UX (user-journey.md mục 2): sự kiện nhỏ đứng ngắn (4s), sự kiện lớn ảnh hưởng cả phòng đứng lâu hơn (8s).
export const SMALL_EVENT_NOTICE_DURATION_SEC = 4;
export const MAJOR_EVENT_NOTICE_DURATION_SEC = 8;

// Lựa chọn UX: giữ 20 thông báo gần nhất trong nhật ký sự kiện của Room để Viewer xem lại vừa vào thấy gì.
export const MAX_ROOM_NOTICE_HISTORY = 20;

export const IDLE_HOST_GRACE: HostGrace = {
  active: false,
  deadlineAtServerMs: null,
  hostViewerId: null,
  hostDisplayName: null,
  endReason: null,
};

export function hostGraceSecondsLeft(grace: HostGrace, nowMs: number): number {
  if (!grace.active || grace.deadlineAtServerMs === null) {
    return 0;
  }

  return Math.max(0, Math.ceil((grace.deadlineAtServerMs - nowMs) / 1000));
}

export type RoomEventCategory =
  | "playbackCommand"
  | "sourceChange"
  | "roomSettings"
  | "hostTransfer"
  | "membership"
  | "skip"
  | "serverDegrade"
  | "breakRequest";

export type FormattedRoomNotice = {
  id: string;
  category: RoomEventCategory;
  severity: "info" | "warning";
  text: string;
  actorName: string;
  durationSec: number;
  isMajor: boolean;
  atServerMs: number;
};

export function formatMediaPosition(positionMs: number): string {
  const clampedSec = Math.max(0, Math.floor(positionMs / 1000));
  const hours = Math.floor(clampedSec / 3600);
  const minutes = Math.floor((clampedSec % 3600) / 60);
  const seconds = clampedSec % 60;
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${ss}`;
  }

  return `${minutes}:${ss}`;
}

export function formatPlaybackCommandNotice(params: {
  kind: PlaybackCommandKind;
  positionMs: number;
  actorName: string;
  seq: number;
  atServerMs: number;
}): FormattedRoomNotice {
  const actor = params.actorName.trim() || "Ai đó";
  let text: string;
  switch (params.kind) {
    case "play":
      text = `${actor} đã phát`;
      break;
    case "pause":
      text = `${actor} đã tạm dừng`;
      break;
    case "seek":
      text = `${actor} đã tua tới ${formatMediaPosition(params.positionMs)}`;
      break;
  }

  return {
    id: `cmd-${params.seq}-${params.atServerMs}`,
    category: "playbackCommand",
    severity: "info",
    text,
    actorName: actor,
    durationSec: SMALL_EVENT_NOTICE_DURATION_SEC,
    isMajor: false,
    atServerMs: params.atServerMs,
  };
}

export function formatRoomNoticeEvent(notice: RoomNotice): FormattedRoomNotice {
  const actor = notice.actorName.trim() || "Ai đó";
  const detail = notice.detail?.trim();
  const durationSec = notice.isMajor ? MAJOR_EVENT_NOTICE_DURATION_SEC : SMALL_EVENT_NOTICE_DURATION_SEC;

  switch (notice.kind) {
    case "viewerJoined": {
      const text =
        detail === "hostReturned"
          ? `Host ${actor} đã quay lại trong thời gian chờ, giữ nguyên quyền Host`
          : detail === "rejoined"
            ? `${actor} đã vào lại Room`
            : `${actor} đã vào Room`;
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "membership",
        severity: "info",
        text,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    }
    case "viewerLeft":
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "membership",
        severity: detail === "hostGrace" ? "warning" : "info",
        text:
          detail === "hostGrace"
            ? `Host ${actor} đã thoát — giữ quyền trong ${DEFAULT_HOST_GRACE_MS / 1000}s; phòng vẫn phát bình thường`
            : `${actor} đã rời Room`,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    case "viewerKicked": {
      const target = notice.targetName?.trim() || "một Viewer";
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}-${target}`,
        category: "membership",
        severity: "warning",
        text: `${actor} đã mời ${target} ra khỏi Room (vào lại được bằng link nếu chưa đổi link)`,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    }
    case "viewerSkipped":
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "skip",
        severity: "warning",
        text: detail ? `${actor} bị Skip (${detail})` : `${actor} bị Skip để kịp nhịp chung`,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    case "serverDegraded":
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "serverDegrade",
        severity: "warning",
        text: detail ? `${actor} bị hạ chất lượng vì tải server: ${detail}` : `${actor} bị hạ chất lượng vì tải server`,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    case "breakRequested":
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "breakRequest",
        severity: "warning",
        text: detail ? `${actor} gửi Break Request (xin nghỉ): ${detail}` : `${actor} gửi Break Request (xin nghỉ)`,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    case "breakCancelled":
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "breakRequest",
        severity: "info",
        text: `${actor} đã huỷ Break Request`,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    case "breakResumedEarly":
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "breakRequest",
        severity: "info",
        text: `${actor} đã cho phòng chạy sớm sau Break Request`,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    case "breakSteppedAway":
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "breakRequest",
        severity: "info",
        text: `${actor} chọn Đi luôn (chuyển sang như Away, phòng không chờ)`,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    case "breakReturned": {
      let text: string;
      if (detail === "countdown") {
        text = `${actor} đã quay lại — cả phòng bắt đầu chạy lại sau đếm ngược 3-2-1`;
      } else if (detail && /^\d+$/.test(detail)) {
        text = `${actor} đã quay lại xem tiếp (bỏ lỡ ${formatMediaPosition(Number(detail))})`;
      } else {
        text = `${actor} đã quay lại`;
      }
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "breakRequest",
        severity: "info",
        text,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    }
    case "returnedToLive": {
      const skippedMs = detail && /^\d+$/.test(detail) ? Number(detail) : 0;
      const text =
        skippedMs >= 1000
          ? `${actor} đã đưa cả phòng về gần live (bỏ qua ${formatMediaPosition(skippedMs)} đã chờ)`
          : `${actor} đã đưa cả phòng về gần live`;
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}-${actor}`,
        category: "playbackCommand",
        severity: "info",
        text,
        actorName: actor,
        durationSec,
        isMajor: notice.isMajor,
        atServerMs: notice.atServerMs,
      };
    }
    case "mediaEnded":
      return {
        id: `notice-${notice.kind}-${notice.atServerMs}`,
        category: "playbackCommand",
        severity: "info",
        text: "Phim đã dừng ở cuối. Đang chờ Host chọn Source tiếp theo.",
        actorName: actor,
        durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
        isMajor: true,
        atServerMs: notice.atServerMs,
      };
  }
}

export function formatHostChangeNotice(change: HostChange, atServerMs: number): FormattedRoomNotice {
  let text: string;
  let actorName = change.changedBy;
  if (change.reason === "graceExpired") {
    text = `Hết ${DEFAULT_HOST_GRACE_MS / 1000}s chờ Host (${change.changedBy}): quyền Host tự chuyển cho ${change.newHostDisplayName}`;
  } else if (change.reason === "adminReclaim") {
    actorName = change.newHostDisplayName;
    text = `${change.newHostDisplayName} đã lấy lại quyền Host bằng admin password`;
  } else {
    text = `${change.changedBy} đã chuyển quyền Host cho ${change.newHostDisplayName}`;
  }

  return {
    id: `host-${change.newHostViewerId}-${change.reason}-${atServerMs}`,
    category: "hostTransfer",
    severity: "info",
    text,
    actorName,
    durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
    isMajor: true,
    atServerMs,
  };
}

export function formatSourceChangeNotice(
  change: SourceChange,
  sourceLabels: Record<SourceKind, string>,
  deliveryLabels: Record<DeliveryMode, string>,
  atServerMs: number,
): FormattedRoomNotice {
  return {
    id: `source-${change.sourceSeq}-${atServerMs}`,
    category: "sourceChange",
    severity: "info",
    text: `${change.changedBy} đã đổi Source sang ${sourceLabels[change.source.source]} (${deliveryLabels[change.source.deliveryMode]})`,
    actorName: change.changedBy,
    durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
    isMajor: true,
    atServerMs,
  };
}

export function formatSyncPolicyNotice(
  change: SyncPolicyChange,
  labels: Record<SyncPolicy, string>,
  atServerMs: number,
): FormattedRoomNotice {
  return {
    id: `sync-policy-${change.policy}-${atServerMs}`,
    category: "roomSettings",
    severity: "info",
    text: `${change.changedBy} đã đổi Sync Policy sang ${labels[change.policy]}`,
    actorName: change.changedBy,
    durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
    isMajor: true,
    atServerMs,
  };
}

export function formatWaitTimeoutNotice(change: WaitTimeoutChange, atServerMs: number): FormattedRoomNotice {
  return {
    id: `wait-timeout-${change.timeoutMs}-${atServerMs}`,
    category: "roomSettings",
    severity: "info",
    text: `${change.changedBy} đã đổi thời gian chờ Wait for All thành ${Math.round(change.timeoutMs / 1000)}s`,
    actorName: change.changedBy,
    durationSec: SMALL_EVENT_NOTICE_DURATION_SEC,
    isMajor: false,
    atServerMs,
  };
}

export function formatPlaybackControlNotice(
  change: PlaybackControlChange,
  labels: Record<PlaybackControl, string>,
  atServerMs: number,
): FormattedRoomNotice {
  return {
    id: `playback-control-${change.playbackControl}-${atServerMs}`,
    category: "roomSettings",
    severity: "info",
    text: `${change.changedBy} đã đổi Playback Control thành ${labels[change.playbackControl]}`,
    actorName: change.changedBy,
    durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
    isMajor: true,
    atServerMs,
  };
}

export function formatPlayoutPriorityNotice(
  change: PlayoutPriorityChange,
  labels: Record<PlayoutPriority, string>,
  atServerMs: number,
): FormattedRoomNotice {
  return {
    id: `playout-priority-${change.playoutPriority}-${atServerMs}`,
    category: "roomSettings",
    severity: "info",
    text: `${change.changedBy} đã đổi Playout Priority thành ${labels[change.playoutPriority]}`,
    actorName: change.changedBy,
    durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
    isMajor: true,
    atServerMs,
  };
}

export function formatQualityCeilingNotice(
  change: QualityCeilingChange,
  summary: string,
  atServerMs: number,
): FormattedRoomNotice {
  return {
    id: `quality-ceiling-${atServerMs}`,
    category: "roomSettings",
    severity: "info",
    text: `${change.changedBy} đã đổi Quality Ceiling thành ${summary}`,
    actorName: change.changedBy,
    durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
    isMajor: true,
    atServerMs,
  };
}

export function formatInviteChangeNotice(change: InviteChange, atServerMs: number): FormattedRoomNotice {
  return {
    id: `invite-${atServerMs}`,
    category: "roomSettings",
    severity: "info",
    text: `${change.changedBy} đã đổi link mời mới. Link cũ không còn hiệu lực; người đang ở trong vẫn giữ nguyên.`,
    actorName: change.changedBy,
    durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
    isMajor: true,
    atServerMs,
  };
}

export function formatWaitFallbackNotice(names: string[], atServerMs: number): FormattedRoomNotice {
  const actor = names.join(", ");
  return {
    id: `wait-fallback-${names.join(",")}-${atServerMs}`,
    category: "skip",
    severity: "warning",
    text: `Hết thời gian Wait for All: ${actor} bị chuyển sang Degrade then Skip`,
    actorName: actor,
    durationSec: MAJOR_EVENT_NOTICE_DURATION_SEC,
    isMajor: true,
    atServerMs,
  };
}

export function formatWaitEndedByActorNotice(
  reason: "forced" | "withdrawn",
  actorName: string,
  atServerMs: number,
): FormattedRoomNotice {
  const text =
    reason === "forced"
      ? `${actorName} đã bấm chạy luôn, kết thúc đợt chờ Wait for All`
      : `${actorName} đã tự rút khỏi đợt chờ Wait for All`;
  return {
    id: `wait-${reason}-${actorName}-${atServerMs}`,
    category: "roomSettings",
    severity: "info",
    text,
    actorName,
    durationSec: SMALL_EVENT_NOTICE_DURATION_SEC,
    isMajor: false,
    atServerMs,
  };
}
