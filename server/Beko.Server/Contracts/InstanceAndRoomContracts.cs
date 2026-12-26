namespace Beko.Server.Contracts;

// Contract web ↔ coordinator cho instance, admin session và tạo Room; đổi cùng web/src/lib/contracts.ts.
public sealed record QualityCeilingSpec(
    int MaxHeight,
    int MaxFps,
    int MaxConcurrentEncodeSlots,
    double TotalUploadMbps,
    bool AllowPreEncode);

public sealed record InstanceUsageSpec(
    int ActiveRoomCount,
    int MaxConcurrentRooms,
    double UsedUploadMbps,
    double RemainingUploadMbps,
    int UsedEncodeSlots,
    int RemainingEncodeSlots);

// Nguồn upload mà coordinator dùng để cấp ngân sách (issue #48). override do admin đặt qua API, sống trong RAM theo ADR 0002.
public sealed record UploadBudgetSpec(
    double EffectiveMbps,
    string Source,
    double DeclaredMbps,
    double? MeasuredMbps,
    long? MeasuredAtMs,
    double? OverrideMbps);

public sealed record BudgetDegradeSpec(
    bool Degrade,
    string Action,
    string Reason,
    string Message);

public sealed record SetUploadOverrideRequest(double? Mbps);

public sealed record RecordUploadMeasurementRequest(double Mbps, long? MeasuredAtMs);

// Viewer xin một luồng mã hoá nhưng server đã hết slot (#56, quality.md mục 24): không chờ, dùng chung Variant đang
// chạy hoặc Degrade then Skip, luôn kèm lý do.
public sealed record EncodeSharingSpec(
    string Action,
    string Reason,
    string Message);

public sealed record SourceMediaSummary(
    string Path,
    string FormatName,
    long DurationMs,
    FpsVerdict Fps,
    VideoTrackInfo? Video,
    IReadOnlyList<AudioTrackInfo> Audio,
    IReadOnlyList<CostWarning> Warnings,
    long? StartTimeMs = null);

// Source và Delivery Mode đang chọn cho Room (overview.md, user-journey.md mục 8).
public sealed record RoomSourceSpec(
    string Source,
    string DeliveryMode,
    string? PlayoutPriority = null,
    string? Target = null,
    SourceMediaSummary? Media = null);

public sealed record AdminAuthPolicySpec(
    int MaxFailedAttempts,
    long FailureWindowMs,
    long LockoutDurationMs);

public sealed record RoomQualityCeiling(
    int MaxHeight,
    int MaxFps,
    double ReservedUploadMbps);

public sealed record ActiveRoomSummary(
    string RoomId,
    string Name,
    string HostDisplayName,
    RoomQualityCeiling Ceiling,
    double UsedUploadMbps,
    int UsedEncodeSlots,
    long CreatedAtMs);

public sealed record InstanceOverview(
    bool AdminPasswordConfigured,
    QualityCeilingSpec Ceiling,
    InstanceUsageSpec Usage,
    UploadBudgetSpec UploadBudget,
    BudgetDegradeSpec BudgetDegrade,
    AdminAuthPolicySpec AuthPolicy,
    IReadOnlyList<ActiveRoomSummary> Rooms,
    string EncodeBackend = "libx264",
    bool HasGpu = false,
    long RoomExpiryMs = 86_400_000);

public sealed record AdminSessionStatus(
    bool Valid,
    long? ExpiresAtMs,
    string? Error);

public sealed record CreateRoomRequest(
    string? AdminPassword,
    string? RoomName,
    string? HostDisplayName,
    string? HostToken,
    bool RememberAdmin,
    int? MaxHeight,
    int? MaxFps,
    double? ReservedUploadMbps,
    long? WaitTimeoutMs = null,
    string? PlaybackControl = null,
    string? Source = null,
    string? DeliveryMode = null,
    string? PlayoutPriority = null,
    string? SourceTarget = null,
    string? SyncPolicy = null);

public sealed record RoomInfo(
    string RoomId,
    string InviteCode,
    string Name,
    string HostViewerId,
    string HostDisplayName,
    RoomQualityCeiling Ceiling,
    double UsedUploadMbps,
    int UsedEncodeSlots,
    long CreatedAtMs,
    long WaitTimeoutMs,
    string PlaybackControl = PlaybackControls.Everyone,
    RoomSourceSpec? SourceSpec = null,
    string SyncPolicy = SyncPolicies.WaitForAll);

public sealed record AdminSessionTicket(
    string Token,
    long ExpiresAtMs);

public sealed record CreateRoomResponse(
    RoomInfo Room,
    string HostToken,
    AdminSessionTicket? AdminSession);

public sealed record RoomStreamAllocationRequest(
    double AdditionalUploadMbps,
    int AdditionalEncodeSlots);

public sealed record ApiErrorResponse(
    string Code,
    string Message,
    int? RemainingAttempts = null,
    long? LockedUntilMs = null,
    long? RetryAfterMs = null);
