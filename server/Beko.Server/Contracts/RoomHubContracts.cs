namespace Beko.Server.Contracts;

// Contract web ↔ coordinator (docs/research/service-boundary.md); đổi cùng web/src/lib/contracts.ts.

// Số thực ms: cắt xuống số nguyên ms làm offset lệch trung bình −0,5 ms (client-playback-sync.md, câu hỏi mở 5).
public sealed record ClockPong(double ClientSendMs, double ServerReceiveMs, double ServerSendMs);

// Mốc playhead (ADR 0001): vị trí lúc t = PositionMs + (t − AtServerMs) khi Playing.
public sealed record Anchor(long PositionMs, long AtServerMs, bool Playing);

public static class PlaybackCommandKind
{
    public const string Play = "play";
    public const string Pause = "pause";
    public const string Seek = "seek";
}

// Seq tăng dần trong một Room: Viewer bỏ lệnh cũ tới sau lệnh mới.
// IssuedBy: ViewerId của người bấm, hoặc PlaybackIssuers.WaitForAll khi coordinator tự dừng/chạy vì đợt chờ.
public sealed record PlaybackCommand(string Kind, Anchor Anchor, string IssuedBy, long Seq, long LeadMs);

public static class PlaybackIssuers
{
    public const string WaitForAll = "waitForAll";
    public const string System = "system";
}

// Playback Control của Room (CONTEXT.md). Chọn trong Room Settings thuộc #37; tới lúc đó mọi Room là Everyone
// (user-journey.md).
public static class PlaybackControls
{
    public const string Everyone = "everyone";
    public const string HostOnly = "hostOnly";

    public static readonly IReadOnlySet<string> All =
        new HashSet<string>([Everyone, HostOnly], StringComparer.Ordinal);
}

// Đợt chờ của Wait for All (#10, sync-policy.md mục 19): đang chờ ai, tới khi nào. Hết đợt thì Active = false kèm lý do.
// FallenBack: Viewer vừa rơi về Degrade then Skip, phòng thôi chờ họ (hết hạn, hoặc lag lại ngay sau đợt trước).
public sealed record RoomWait(
    bool Active,
    long? DeadlineAtServerMs,
    IReadOnlyList<WaitedViewer> Waiting,
    string? EndReason,
    string? EndedBy,
    IReadOnlyList<string> FallenBack);

public sealed record WaitedViewer(string ViewerId, string DisplayName, bool Online);

public static class WaitEndReasons
{
    public const string Ready = "ready";
    public const string Timeout = "timeout";
    public const string Forced = "forced";
    public const string Withdrawn = "withdrawn";
    public const string Cancelled = "cancelled";
}

public sealed record WaitTimeoutChange(long TimeoutMs, string ChangedBy);

public sealed record SetSourceRequest(
    string Source,
    string? DeliveryMode = null,
    string? PlayoutPriority = null,
    string? Target = null);

public sealed record SetQualityCeilingRequest(
    int? MaxHeight,
    int? MaxFps,
    double? ReservedUploadMbps);

public sealed record PlaybackControlChange(string PlaybackControl, string ChangedBy);

public sealed record PlayoutPriorityChange(string PlayoutPriority, string ChangedBy);

public sealed record QualityCeilingChange(RoomQualityCeiling Ceiling, string ChangedBy);

// Thông báo cả Room khi Host đổi Source/Delivery Mode giữa chừng (user-journey.md mục 2, 8).
public sealed record SourceChange(
    RoomSourceSpec Source,
    string ChangedBy,
    long Seq,
    Anchor Anchor,
    int SourceSeq);

// Kết quả dò khả năng phát mà mỗi Viewer gửi lên Room để dựng dự báo cho nhóm đang có mặt (quality.md mục 13, 31).
public sealed record ViewerCapabilityReportRequest(
    int SourceSeq,
    bool OriginalSupported,
    string MethodKind,
    string MethodLabel,
    string Reason,
    bool? DisplayHdr);

public sealed record ViewerCapabilitySnapshot(
    string ViewerId,
    string DisplayName,
    bool IsHost,
    int SourceSeq,
    bool OriginalSupported,
    string MethodKind,
    string MethodLabel,
    string Reason,
    bool? DisplayHdr);

// ViewerToken: danh tính của trình duyệt, gửi lại khi vào lại để giữ tên và vai trò (sync-policy.md mục 16). Rejoined:
// Viewer này đã ở trong Room trước đó (reconnect), không phải người mới.
public sealed record RoomSnapshot(
    string RoomId,
    string Name,
    Anchor Anchor,
    long Seq,
    string ViewerId,
    string DisplayName,
    bool IsHost,
    bool Rejoined,
    string ViewerToken,
    string SyncPolicy,
    long WaitTimeoutMs,
    string PlaybackControl,
    RoomWait Wait,
    RoomSourceSpec SourceSpec,
    int SourceSeq,
    IReadOnlyList<ViewerCapabilitySnapshot> ViewerCapabilities,
    RoomQualityCeiling Ceiling,
    HostGrace? HostGrace = null,
    RoomBreakState? BreakState = null,
    bool MediaEnded = false,
    RoomLiveState? LiveState = null);

// Sync Policy của Room (CONTEXT.md, sync-policy.md mục 2). Free không chống spoil: chỉ để đo đối chứng.
public static class SyncPolicies
{
    public const string WaitForAll = "waitForAll";
    public const string DegradeThenSkip = "degradeThenSkip";
    public const string Free = "free";

    public static readonly IReadOnlySet<string> All =
        new HashSet<string>([WaitForAll, DegradeThenSkip, Free], StringComparer.Ordinal);
}

// Gửi cho cả Room khi Host đổi Sync Policy (sync-policy.md mục 5: cả phòng được báo).
public sealed record SyncPolicyChange(string Policy, string ChangedBy);

// Gửi cho cả Room khi Host đổi link mời mới (link cũ hết hiệu lực, người đang ở trong không bị đá).
public sealed record InviteChange(string ChangedBy);

// Viewer báo mẫu clock đã lọc (RTT nhỏ nhất trong 16) và RTT lớn nhất gần đây (để chọn lead time của lệnh).
public sealed record ClockReport(double OffsetMs, double RttMs, double MaxRttMs, int SampleCount);

public static class RoomHubEvents
{
    public const string PlaybackCommand = "PlaybackCommand";

    // Danh sách Viewer của Room, gửi cho cả phòng mỗi khi có người vào, mất kết nối hoặc đổi trạng thái.
    public const string RoomViewers = "RoomViewers";

    public const string SyncPolicyChanged = "SyncPolicyChanged";

    public const string RoomWaitChanged = "RoomWaitChanged";

    public const string WaitTimeoutChanged = "WaitTimeoutChanged";

    public const string InviteChanged = "InviteChanged";

    public const string SourceChanged = "SourceChanged";

    public const string RoomCapabilitiesChanged = "RoomCapabilitiesChanged";

    public const string PlaybackControlChanged = "PlaybackControlChanged";

    public const string PlayoutPriorityChanged = "PlayoutPriorityChanged";

    public const string QualityCeilingChanged = "QualityCeilingChanged";

    public const string HostChanged = "HostChanged";

    public const string HostGraceChanged = "HostGraceChanged";

    public const string Kicked = "Kicked";

    public const string BreakStateChanged = "BreakStateChanged";

    public const string RoomNotice = "RoomNotice";

    public const string LiveStateChanged = "LiveStateChanged";
    public const string MediaEndedChanged = "MediaEndedChanged";

    // Độ trễ đầu-cuối mục tiêu của Room cho vòng điều khiển kín Server Stream (#5, #73).
    public const string ServerStreamTargetChanged = "ServerStreamTargetChanged";
}

// Trạng thái trễ live cộng dồn cho Source live (Virtual Browser / Host Screen) khi Synchronized + Wait for All
// (sync-policy.md mục 4).
public sealed record RoomLiveState(
    bool IsLive,
    long AccumulatedDelayMs,
    bool Paused,
    long? PausedAtServerMs)
{
    public static readonly RoomLiveState Inactive = new(false, 0, false, null);
}

public sealed record MediaEndedState(
    bool Ended,
    long PositionMs,
    Anchor Anchor,
    long Seq);

public sealed record BreakAcknowledgeViewer(string ViewerId, string DisplayName);

// Trạng thái Break Request của Room (sync-policy.md mục 20-23).
public sealed record RoomBreakState(
    bool Active,
    string Phase,
    string? RequesterViewerId,
    string? RequesterDisplayName,
    string? Note,
    IReadOnlyList<BreakAcknowledgeViewer> WillingViewers,
    long? RequestedAtServerMs,
    long? PausedAtServerMs,
    long? ResumeAtServerMs,
    string? EndReason = null,
    string? EndedBy = null);

public sealed record ReturnFromBreakResult(
    bool Succeeded,
    string Mode,
    long? ResumeAtServerMs = null,
    long? MissedMs = null,
    string? Message = null);

public sealed record HostChange(
    string NewHostViewerId,
    string NewHostDisplayName,
    string ChangedBy,
    string Reason);

public static class HostGraceEndReasons
{
    public const string Returned = "returned";
    public const string Expired = "expired";
    public const string Transferred = "transferred";
    public const string Claimed = "claimed";
}

// Thời gian ân hạn khi Host thoát trước khi quyền Host tự chuyển cho Viewer ở trong Room lâu nhất (sync-policy.md mục 17).
public sealed record HostGrace(
    bool Active,
    long? DeadlineAtServerMs,
    string? HostViewerId,
    string? HostDisplayName,
    string? EndReason = null);

public sealed record KickNotice(string RoomId, string KickedByDisplayName);

public sealed record ClaimHostRequest(
    string? AdminPassword,
    string? AdminToken = null,
    bool RememberAdmin = false);

public sealed record ClaimHostResponse(
    bool Succeeded,
    string Code,
    string Message,
    int? RemainingAttempts = null,
    long? LockedUntilMs = null,
    long? RetryAfterMs = null,
    AdminSessionTicket? AdminSession = null,
    HostChange? HostChange = null);

public static class RoomNoticeKinds
{
    public const string ViewerJoined = "viewerJoined";
    public const string ViewerLeft = "viewerLeft";
    public const string ViewerKicked = "viewerKicked";
    public const string ViewerSkipped = "viewerSkipped";
    public const string ServerDegraded = "serverDegraded";
    public const string BreakRequested = "breakRequested";
    public const string BreakCancelled = "breakCancelled";
    public const string BreakResumedEarly = "breakResumedEarly";
    public const string BreakSteppedAway = "breakSteppedAway";
    public const string BreakReturned = "breakReturned";
    public const string ReturnedToLive = "returnedToLive";
    public const string MediaEnded = "mediaEnded";
}

// Thông báo sự kiện cấp Room (kèm người gây ra) cho breadcrumb/toast (user-journey.md mục 2, 3).
public sealed record RoomNotice(
    string Kind,
    string ActorName,
    string? TargetName,
    string? Detail,
    long AtServerMs,
    bool IsMajor);

// Chất lượng / Variant đang phát của từng Viewer cho cả phòng thấy (quality.md mục 21, sync-policy.md mục 18).
public sealed record ViewerQuality(
    string Label,
    string? Reason = null,
    bool Degraded = false,
    string? DegradedFrom = null,
    string? Detail = null);

// Trạng thái của một Viewer cho cả phòng thấy (sync-policy.md mục 18). State: inSync, correcting, lagging, joining, away.
// Online = false khi mất kết nối; vào lại bằng token giữ nguyên ViewerId. FallenBack: Room là Wait for All nhưng thôi chờ
// người này, họ theo Degrade then Skip (sync-policy.md mục 7).
public sealed record RoomViewer(
    string ViewerId,
    string DisplayName,
    bool IsHost,
    string State,
    bool Online,
    ViewerQuality? Quality = null,
    bool FallenBack = false);

public sealed record CoordinatorHealth(MediaHealth? Media, double? MediaRttMs, string? MediaError);

// Một mẫu thời điểm frame lên màn hình (rVFC), giờ server. Gửi theo lô (skew-measurement.md, phương án B).
public sealed record FrameTiming(double MediaTimeMs, double PresentedAtMs);

// Sự kiện do Viewer báo cho timeline: StateChanged (state: inSync, correcting, lagging, joining, away) hoặc
// VariantChanged (variantId, reason: viewer, auto, degrade).
public sealed record ViewerEventReport(
    string Kind,
    long AtServerMs,
    string? State,
    string? VariantId,
    string? Reason,
    string? DegradedFrom = null,
    string? Detail = null);

public static class ViewerStates
{
    public const string InSync = "inSync";
    public const string Correcting = "correcting";
    public const string Lagging = "lagging";
    public const string Joining = "joining";
    public const string Away = "away";
}

public static class ViewerEventKinds
{
    public const string StateChanged = "stateChanged";
    public const string VariantChanged = "variantChanged";
}

// Tóm tắt Skew của một Room: phân bố trung bình cửa sổ của cặp Viewer xấu nhất (|ms|).
public sealed record RoomSkewSummary(
    string RoomId,
    long WindowMs,
    int Windows,
    double? WorstPairP50Ms,
    double? WorstPairP99Ms,
    double? WorstPairMaxMs,
    string? LastWorstPair,
    double? LastWorstPairMs);
