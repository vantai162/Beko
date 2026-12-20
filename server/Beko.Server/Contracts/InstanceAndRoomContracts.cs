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
    AdminAuthPolicySpec AuthPolicy,
    IReadOnlyList<ActiveRoomSummary> Rooms);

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
    long? WaitTimeoutMs = null);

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
    long WaitTimeoutMs);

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
