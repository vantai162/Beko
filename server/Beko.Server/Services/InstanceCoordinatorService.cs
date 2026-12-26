using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Services;

public sealed record CreateRoomOperationResult(
    int HttpStatusCode,
    CreateRoomResponse? Payload,
    ApiErrorResponse? Error);

public sealed record StreamAllocationOperationResult(
    bool Succeeded,
    int HttpStatusCode,
    RoomInfo? Room,
    ApiErrorResponse? Error,
    EncodeSharingSpec? Sharing = null);

public sealed record RoomCeilingUpdateResult(
    bool Succeeded,
    RoomQualityCeiling? Ceiling,
    string? ErrorCode,
    string? ErrorMessage);

public sealed record AdminAccessCheckResult(
    bool Succeeded,
    int HttpStatusCode,
    AdminSessionTicket? AdminSession,
    ApiErrorResponse? Error);

public enum RoomInviteLookupStatus
{
    NotFound,
    Found,
    Expired,
}

public sealed record RoomInviteLookup(RoomInviteLookupStatus Status, RoomInfo? Room);

public sealed record CoordinatorRoomSnapshot(
    string RoomId,
    string InviteCode,
    string Name,
    string HostViewerId,
    string HostDisplayName,
    string HostTokenHash,
    RoomQualityCeiling Ceiling,
    long CreatedAtMs,
    long WaitTimeoutMs,
    string PlaybackControl,
    string SyncPolicy,
    RoomSourceSpec SourceSpec);

public sealed record RestoredCoordinatorRoom(
    string RoomId,
    string InviteCode,
    string Name,
    string HostViewerId,
    string HostDisplayName,
    string HostTokenHash,
    RoomQualityCeiling Ceiling,
    long CreatedAtMs,
    long WaitTimeoutMs,
    string PlaybackControl,
    string SyncPolicy,
    RoomSourceSpec SourceSpec);

public sealed class InstanceCoordinatorService
{
    private readonly Lock _gate = new();
    private readonly TimeProvider _clock;
    private readonly string _configuredAdminPassword;
    private readonly QualityCeilingSpec _instanceCeiling;
    private readonly int _maxConcurrentRooms;
    private readonly AdminAttemptTracker _attemptTracker;
    private readonly List<MutableRoomState> _rooms = [];
    private readonly HashSet<string> _expiredInviteCodes = new(StringComparer.Ordinal);
    private readonly string _encodeBackend;
    private readonly long _roomExpiryMs;
    private readonly long _roomExpirySweepIntervalMs;
    private readonly long _playheadCheckpointIntervalMs;

    public event Action<string>? RoomChanged;

    // Đo on-demand / override của admin sống trong RAM; restart về env (ADR 0002: instance config không vào SQLite).
    private double? _measuredUploadMbps;
    private long? _measuredUploadAtMs;
    private double? _overrideUploadMbps;

    private sealed class MutableRoomState
    {
        public required string RoomId { get; init; }
        public required string InviteCode { get; set; }
        public required string Name { get; set; }
        public required string HostViewerId { get; set; }
        public required string HostTokenHash { get; set; }
        public required string HostDisplayName { get; set; }
        public required RoomQualityCeiling Ceiling { get; set; }
        public required long CreatedAtMs { get; init; }
        public double ReservedUploadMbps { get; set; }
        public double AllocatedStreamUploadMbps { get; set; }
        public int UsedEncodeSlots { get; set; }
        public long WaitTimeoutMs { get; init; }
        public string PlaybackControl { get; set; } = PlaybackControls.Everyone;
        public string SyncPolicy { get; set; } = SyncPolicies.WaitForAll;
        public required RoomSourceSpec SourceSpec { get; set; }
        public double TotalCommittedUploadMbps => Math.Max(ReservedUploadMbps, AllocatedStreamUploadMbps);
    }

    public InstanceCoordinatorService(IConfiguration configuration, TimeProvider clock)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        ArgumentNullException.ThrowIfNull(clock);

        _clock = clock;
        _configuredAdminPassword = configuration["BEKO_ADMIN_PASSWORD"] ?? string.Empty;

        _instanceCeiling = new QualityCeilingSpec(
            MaxHeight: ReadPositiveInt(configuration, "BEKO_MAX_HEIGHT", InstanceDefaults.DefaultMaxHeight),
            MaxFps: ReadPositiveInt(configuration, "BEKO_MAX_FPS", InstanceDefaults.DefaultMaxFps),
            MaxConcurrentEncodeSlots: ReadPositiveInt(
                configuration,
                "BEKO_MAX_ENCODE_SLOTS",
                InstanceDefaults.DefaultMaxConcurrentEncodeSlots),
            TotalUploadMbps: ReadPositiveDouble(
                configuration,
                "BEKO_SERVER_UPLOAD_MBPS",
                InstanceDefaults.DefaultTotalUploadMbps),
            AllowPreEncode: ReadBool(configuration, "BEKO_ALLOW_PRE_ENCODE", defaultValue: true));

        _maxConcurrentRooms = ReadPositiveInt(configuration, "BEKO_MAX_ROOMS", InstanceDefaults.DefaultMaxConcurrentRooms);
        _encodeBackend = configuration["BEKO_ENCODE_BACKEND"] is { Length: > 0 } backend ? backend : "libx264";
        var maxFailed = ReadPositiveInt(configuration, "BEKO_ADMIN_MAX_ATTEMPTS", InstanceDefaults.AdminMaxFailedAttempts);
        var windowMs = ReadPositiveLong(configuration, "BEKO_ADMIN_WINDOW_MS", InstanceDefaults.AdminFailureWindowMs);
        var lockoutMs = ReadPositiveLong(configuration, "BEKO_ADMIN_LOCKOUT_MS", InstanceDefaults.AdminLockoutDurationMs);
        _attemptTracker = new AdminAttemptTracker(maxFailed, windowMs, lockoutMs);
        _roomExpiryMs = ReadNonNegativeLong(configuration, "BEKO_ROOM_EXPIRY_MS", RoomLifecycleRules.DefaultRoomExpiryMs);
        _roomExpirySweepIntervalMs = ReadPositiveLong(
            configuration,
            "BEKO_ROOM_EXPIRY_SWEEP_MS",
            RoomLifecycleRules.RoomExpirySweepIntervalMs);
        _playheadCheckpointIntervalMs = ReadPositiveLong(
            configuration,
            "BEKO_PLAYHEAD_CHECKPOINT_MS",
            RoomLifecycleRules.PlayheadCheckpointIntervalMs);
    }

    public long RoomExpiryMs => _roomExpiryMs;
    public long RoomExpirySweepIntervalMs => _roomExpirySweepIntervalMs;
    public long PlayheadCheckpointIntervalMs => _playheadCheckpointIntervalMs;

    public InstanceOverview GetOverview()
    {
        lock (_gate)
        {
            var usage = ComputeUsageLocked();
            var summaries = _rooms
                .Select(r => new ActiveRoomSummary(
                    r.RoomId,
                    r.Name,
                    r.HostDisplayName,
                    r.Ceiling,
                    r.TotalCommittedUploadMbps,
                    r.UsedEncodeSlots,
                    r.CreatedAtMs))
                .ToArray();

            // Variant registry chưa có (#57/#11): chưa biết có bản nhẹ đang chạy, nên luôn để Degrade then Skip lo.
            var budgetDegrade = UploadBudgetPolicy.ResolveBudgetDegrade(
                EffectiveUploadMbpsLocked(),
                usage.UsedUploadMbps,
                lighterVariantAvailable: false,
                degradeAllowed: true);
            return new InstanceOverview(
                AdminPasswordConfigured: !string.IsNullOrEmpty(_configuredAdminPassword),
                Ceiling: _instanceCeiling,
                Usage: usage,
                UploadBudget: new UploadBudgetSpec(
                    EffectiveMbps: EffectiveUploadMbpsLocked(),
                    Source: _overrideUploadMbps is not null
                        ? UploadSources.Declared
                        : _measuredUploadMbps is not null
                            ? UploadSources.Measured
                            : UploadSources.Declared,
                    DeclaredMbps: _instanceCeiling.TotalUploadMbps,
                    MeasuredMbps: _measuredUploadMbps,
                    MeasuredAtMs: _measuredUploadAtMs,
                    OverrideMbps: _overrideUploadMbps),
                BudgetDegrade: new BudgetDegradeSpec(
                    budgetDegrade.Degrade,
                    budgetDegrade.Action,
                    budgetDegrade.Reason,
                    budgetDegrade.Message),
                AuthPolicy: new AdminAuthPolicySpec(
                    InstanceDefaults.AdminMaxFailedAttempts,
                    InstanceDefaults.AdminFailureWindowMs,
                    InstanceDefaults.AdminLockoutDurationMs),
                Rooms: summaries,
                EncodeBackend: _encodeBackend,
                HasGpu: _encodeBackend != "libx264",
                RoomExpiryMs: _roomExpiryMs);
        }
    }

    // Admin override (khai tay) thắng kết quả đo; mbps = null xoá override, về measurement/env.
    public ApiErrorResponse? SetUploadOverride(double? mbps)
    {
        if (mbps is { } value && (!double.IsFinite(value) || value <= 0))
        {
            return new ApiErrorResponse("invalid_upload", "Upload phải là số lớn hơn 0 Mbit/s.");
        }
        lock (_gate)
        {
            _overrideUploadMbps = mbps;
        }
        return null;
    }

    // Nhận kết quả từ scripts/upload-probe.mjs chạy on-demand; không phát traffic nền (docs/research/self-host-network.md).
    public ApiErrorResponse? RecordUploadMeasurement(double mbps, long? measuredAtMs)
    {
        if (!double.IsFinite(mbps) || mbps <= 0)
        {
            return new ApiErrorResponse("invalid_upload", "Kết quả đo upload phải là số lớn hơn 0 Mbit/s.");
        }
        lock (_gate)
        {
            _measuredUploadMbps = mbps;
            _measuredUploadAtMs = measuredAtMs ?? _clock.GetUtcNow().ToUnixTimeMilliseconds();
        }
        return null;
    }

    public AdminSessionStatus VerifyAdminSessionToken(string? adminToken)
    {
        if (string.IsNullOrEmpty(_configuredAdminPassword))
        {
            return new AdminSessionStatus(false, null, "Instance chưa cấu hình BEKO_ADMIN_PASSWORD.");
        }

        var nowMs = _clock.GetUtcNow().ToUnixTimeMilliseconds();
        if (AdminPasswordPolicy.TryVerifyToken(adminToken, _configuredAdminPassword, nowMs, out var expiresAtMs))
        {
            return new AdminSessionStatus(true, expiresAtMs, null);
        }

        return new AdminSessionStatus(false, null, "Quyền admin đã lưu không hợp lệ hoặc đã hết hạn.");
    }

    public CreateRoomOperationResult CreateRoom(
        string callerKey,
        CreateRoomRequest request,
        string? adminTokenFromHeader,
        SourceMediaSummary? mediaSummary = null)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (string.IsNullOrEmpty(_configuredAdminPassword))
        {
            return new CreateRoomOperationResult(
                StatusCodes.Status503ServiceUnavailable,
                null,
                new ApiErrorResponse(
                    "admin_password_not_configured",
                    "Instance chưa cấu hình BEKO_ADMIN_PASSWORD; không thể tạo Room."));
        }

        var normalizedCaller = string.IsNullOrWhiteSpace(callerKey) ? "unknown" : callerKey;
        var nowMs = _clock.GetUtcNow().ToUnixTimeMilliseconds();
        CreateRoomResponse response;

        lock (_gate)
        {
            var auth = AuthorizeAdminLocked(
                normalizedCaller,
                request.AdminPassword,
                adminTokenFromHeader,
                request.RememberAdmin,
                nowMs);
            if (!auth.Succeeded)
            {
                return new CreateRoomOperationResult(auth.HttpStatusCode, null, auth.Error);
            }

            var effectiveCeiling = EffectiveCeilingLocked();
            var ceilingResult = InstanceQualityPolicy.ResolveRoomCeiling(
                effectiveCeiling,
                request.MaxHeight,
                request.MaxFps,
                request.ReservedUploadMbps);
            if (!ceilingResult.Succeeded || ceilingResult.RoomCeiling is null)
            {
                return new CreateRoomOperationResult(
                    StatusCodes.Status400BadRequest,
                    null,
                    new ApiErrorResponse(
                        ceilingResult.ErrorCode ?? "invalid_request",
                        ceilingResult.ErrorMessage ?? "Yêu cầu Quality Ceiling không hợp lệ."));
            }

            var waitTimeoutMs = request.WaitTimeoutMs ?? WaitForAllRules.DefaultTimeoutMs;
            if (!WaitForAllRules.IsValidTimeout(waitTimeoutMs))
            {
                return new CreateRoomOperationResult(
                    StatusCodes.Status400BadRequest,
                    null,
                    new ApiErrorResponse(
                        "invalid_wait_timeout",
                        $"Timeout chờ phải từ {WaitForAllRules.MinTimeoutMs / 1000} tới {WaitForAllRules.MaxTimeoutMs / 1000} giây."));
            }

            var playbackControl = request.PlaybackControl ?? PlaybackControls.Everyone;
            if (!PlaybackControls.All.Contains(playbackControl))
            {
                return new CreateRoomOperationResult(
                    StatusCodes.Status400BadRequest,
                    null,
                    new ApiErrorResponse(
                        "invalid_playback_control",
                        "Playback Control chỉ chấp nhận everyone hoặc hostOnly."));
            }

            var sourceResolution = RoomSourcePolicy.ResolveSelection(
                request.Source,
                request.DeliveryMode,
                request.PlayoutPriority,
                request.SourceTarget,
                mediaSummary);
            if (!sourceResolution.Succeeded || sourceResolution.Spec is null)
            {
                return new CreateRoomOperationResult(
                    StatusCodes.Status400BadRequest,
                    null,
                    new ApiErrorResponse(
                        sourceResolution.ErrorCode ?? "invalid_source",
                        sourceResolution.ErrorMessage ?? "Lựa chọn Source / Delivery Mode không hợp lệ."));
            }

            var syncPolicy = string.IsNullOrWhiteSpace(request.SyncPolicy)
                ? RoomSourcePolicy.DefaultSyncPolicy(sourceResolution.Spec.Source)
                : request.SyncPolicy.Trim();
            if (!SyncPolicies.All.Contains(syncPolicy))
            {
                return new CreateRoomOperationResult(
                    StatusCodes.Status400BadRequest,
                    null,
                    new ApiErrorResponse("invalid_sync_policy", "Sync Policy không hợp lệ."));
            }

            if (!RoomSourcePolicy.IsSyncPolicyAllowed(
                    sourceResolution.Spec.Source,
                    sourceResolution.Spec.PlayoutPriority,
                    syncPolicy))
            {
                return new CreateRoomOperationResult(
                    StatusCodes.Status400BadRequest,
                    null,
                    new ApiErrorResponse(
                        "wait_for_all_locked_interactive",
                        "Ở chế độ Interactive, Wait for All bị khoá vì chờ làm đơ màn hình người đang thao tác."));
            }

            var usage = ComputeUsageLocked();
            var admission = InstanceQualityPolicy.CanCreateRoom(
                effectiveCeiling,
                _maxConcurrentRooms,
                usage.ActiveRoomCount,
                usage.UsedUploadMbps,
                ceilingResult.RoomCeiling.ReservedUploadMbps);
            if (!admission.Allowed)
            {
                return new CreateRoomOperationResult(
                    StatusCodes.Status409Conflict,
                    null,
                    new ApiErrorResponse(
                        admission.ErrorCode ?? "instance_capacity_exceeded",
                        admission.ErrorMessage ?? "Instance không đủ tài nguyên để mở thêm Room."));
            }

            var roomId = CreateRandomToken(12);
            string inviteCode;
            do
            {
                inviteCode = CreateRandomToken(RoomIdentity.InviteCodeRandomBytes);
            }
            while (_rooms.Any(r => string.Equals(r.InviteCode, inviteCode, StringComparison.Ordinal)) ||
                   _expiredInviteCodes.Contains(inviteCode));

            var hostViewerId = $"v-{CreateRandomToken(8)}";
            var hostToken = string.IsNullOrWhiteSpace(request.HostToken)
                ? CreateRandomToken(24)
                : request.HostToken.Trim();
            var hostTokenHash = RoomIdentity.HashViewerToken(hostToken);
            var hostDisplayName = string.IsNullOrWhiteSpace(request.HostDisplayName)
                ? "Host"
                : request.HostDisplayName.Trim();
            var roomName = string.IsNullOrWhiteSpace(request.RoomName)
                ? $"Room {_rooms.Count + 1}"
                : request.RoomName.Trim();

            var roomState = new MutableRoomState
            {
                RoomId = roomId,
                InviteCode = inviteCode,
                Name = roomName,
                HostViewerId = hostViewerId,
                HostTokenHash = hostTokenHash,
                HostDisplayName = hostDisplayName,
                Ceiling = ceilingResult.RoomCeiling,
                CreatedAtMs = nowMs,
                ReservedUploadMbps = ceilingResult.RoomCeiling.ReservedUploadMbps,
                WaitTimeoutMs = waitTimeoutMs,
                PlaybackControl = playbackControl,
                SyncPolicy = syncPolicy,
                SourceSpec = sourceResolution.Spec,
            };
            _rooms.Add(roomState);
            response = new CreateRoomResponse(ToRoomInfo(roomState), hostToken, auth.AdminSession);
        }

        RoomChanged?.Invoke(response.Room.RoomId);
        return new CreateRoomOperationResult(StatusCodes.Status201Created, response, null);
    }

    public AdminAccessCheckResult VerifyAdminAccess(
        string callerKey,
        string? adminPassword,
        string? adminToken,
        bool rememberAdmin)
    {
        if (string.IsNullOrEmpty(_configuredAdminPassword))
        {
            return new AdminAccessCheckResult(
                false,
                StatusCodes.Status503ServiceUnavailable,
                null,
                new ApiErrorResponse(
                    "admin_password_not_configured",
                    "Instance chưa cấu hình BEKO_ADMIN_PASSWORD; không thể xác thực admin."));
        }

        var normalizedCaller = string.IsNullOrWhiteSpace(callerKey) ? "unknown" : callerKey;
        var nowMs = _clock.GetUtcNow().ToUnixTimeMilliseconds();
        lock (_gate)
        {
            return AuthorizeAdminLocked(normalizedCaller, adminPassword, adminToken, rememberAdmin, nowMs);
        }
    }

    private AdminAccessCheckResult AuthorizeAdminLocked(
        string normalizedCaller,
        string? adminPassword,
        string? adminToken,
        bool rememberAdmin,
        long nowMs)
    {
        var hasPasswordInput = !string.IsNullOrEmpty(adminPassword);
        long existingExpiryMs = 0;
        var tokenValid = !hasPasswordInput && AdminPasswordPolicy.TryVerifyToken(
            adminToken,
            _configuredAdminPassword,
            nowMs,
            out existingExpiryMs);
        var passwordValid = hasPasswordInput &&
                            AdminPasswordPolicy.VerifyPassword(adminPassword, _configuredAdminPassword);

        var authOutcome = _attemptTracker.EvaluateAttempt(normalizedCaller, tokenValid || passwordValid, nowMs);
        if (!authOutcome.Succeeded)
        {
            var statusCode = string.Equals(authOutcome.Code, "admin_rate_limited", StringComparison.Ordinal)
                ? StatusCodes.Status429TooManyRequests
                : StatusCodes.Status401Unauthorized;
            var code = !hasPasswordInput && !string.IsNullOrWhiteSpace(adminToken) &&
                       statusCode == StatusCodes.Status401Unauthorized
                ? "invalid_admin_token"
                : authOutcome.Code;
            return new AdminAccessCheckResult(
                false,
                statusCode,
                null,
                new ApiErrorResponse(
                    code,
                    authOutcome.Message,
                    authOutcome.RemainingAttempts,
                    authOutcome.LockedUntilMs,
                    authOutcome.RetryAfterMs));
        }

        AdminSessionTicket? sessionTicket = null;
        if (rememberAdmin)
        {
            if (tokenValid && !string.IsNullOrWhiteSpace(adminToken))
            {
                sessionTicket = new AdminSessionTicket(adminToken, existingExpiryMs);
            }
            else
            {
                var issued = AdminPasswordPolicy.IssueToken(_configuredAdminPassword, nowMs);
                sessionTicket = new AdminSessionTicket(issued.Token, issued.ExpiresAtMs);
            }
        }

        return new AdminAccessCheckResult(true, StatusCodes.Status200OK, sessionTicket, null);
    }

    public StreamAllocationOperationResult AllocateRoomResources(
        string roomId,
        double additionalUploadMbps,
        int additionalEncodeSlots)
    {
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (room is null)
            {
                return new StreamAllocationOperationResult(
                    false,
                    StatusCodes.Status404NotFound,
                    null,
                    new ApiErrorResponse("room_not_found", $"Không tìm thấy Room '{roomId}'."));
            }

            var usage = ComputeUsageLocked();
            var previousRoomCommitment = room.TotalCommittedUploadMbps;
            var projectedRoomUpload = room.AllocatedStreamUploadMbps + additionalUploadMbps;
            var newRoomCommitment = Math.Max(room.ReservedUploadMbps, projectedRoomUpload);
            var deltaUpload = Math.Max(0, newRoomCommitment - previousRoomCommitment);

            var admission = InstanceQualityPolicy.CanAllocateStreamResources(
                EffectiveCeilingLocked(),
                usage.UsedUploadMbps,
                usage.UsedEncodeSlots,
                deltaUpload,
                additionalEncodeSlots);
            if (!admission.Allowed)
            {
                // Hết slot mã hoá: một Viewer không bao giờ bị chặn vì server bận, họ dùng chung Variant đang chạy
                // (#56, quality.md mục 24). Xin nhiều slot một lúc thì vẫn là lỗi, nhưng kèm lý do và phương án.
                if (string.Equals(admission.ErrorCode, "instance_encode_slots_exceeded", StringComparison.Ordinal))
                {
                    var sharing = EncodeSlotSharingPolicy.Resolve(
                        usage.RemainingEncodeSlots,
                        roomHasRunningVariant: room.UsedEncodeSlots > 0,
                        viewerCanUseRunningVariant: null,
                        degradeAllowed: true);
                    if (additionalEncodeSlots == 1 && sharing.Action != EncodeSharingActions.None)
                    {
                        return new StreamAllocationOperationResult(
                            true,
                            StatusCodes.Status200OK,
                            ToRoomInfo(room),
                            null,
                            new EncodeSharingSpec(sharing.Action, sharing.Reason, sharing.Message));
                    }

                    return new StreamAllocationOperationResult(
                        false,
                        StatusCodes.Status409Conflict,
                        null,
                        new ApiErrorResponse(
                            admission.ErrorCode ?? "instance_capacity_exceeded",
                            admission.ErrorMessage ?? "Tài nguyên instance không đủ."),
                        new EncodeSharingSpec(sharing.Action, sharing.Reason, sharing.Message));
                }

                return new StreamAllocationOperationResult(
                    false,
                    StatusCodes.Status409Conflict,
                    null,
                    new ApiErrorResponse(
                        admission.ErrorCode ?? "instance_capacity_exceeded",
                        admission.ErrorMessage ?? "Tài nguyên instance không đủ."));
            }

            room.AllocatedStreamUploadMbps = projectedRoomUpload;
            room.UsedEncodeSlots += additionalEncodeSlots;
            return new StreamAllocationOperationResult(true, StatusCodes.Status200OK, ToRoomInfo(room), null);
        }
    }

    public bool ReleaseRoomResources(string roomId, double uploadMbps, int encodeSlots)
    {
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (room is null)
            {
                return false;
            }

            room.AllocatedStreamUploadMbps = Math.Max(0, room.AllocatedStreamUploadMbps - Math.Max(0, uploadMbps));
            room.UsedEncodeSlots = Math.Max(0, room.UsedEncodeSlots - Math.Max(0, encodeSlots));
            return true;
        }
    }

    public bool CloseRoom(string roomId)
    {
        lock (_gate)
        {
            var idx = _rooms.FindIndex(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (idx < 0)
            {
                return false;
            }

            _rooms.RemoveAt(idx);
            return true;
        }
    }

    // Token trình duyệt của Host gửi lúc tạo Room (CreateRoomRequest.HostToken): vào Room bằng token này là Host.
    public bool IsHostToken(string roomId, string viewerToken)
    {
        if (string.IsNullOrWhiteSpace(viewerToken))
        {
            return false;
        }

        var candidateHash = RoomIdentity.HashViewerToken(viewerToken);
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            return room is not null && RoomIdentity.FixedTimeHashEquals(room.HostTokenHash, candidateHash);
        }
    }

    public RoomInviteLookup LookupRoomByInviteCode(string inviteCode)
    {
        if (string.IsNullOrWhiteSpace(inviteCode))
        {
            return new RoomInviteLookup(RoomInviteLookupStatus.NotFound, null);
        }

        var trimmed = inviteCode.Trim();
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.InviteCode, trimmed, StringComparison.Ordinal));
            if (room is not null)
            {
                return new RoomInviteLookup(RoomInviteLookupStatus.Found, ToRoomInfo(room));
            }

            return _expiredInviteCodes.Contains(trimmed)
                ? new RoomInviteLookup(RoomInviteLookupStatus.Expired, null)
                : new RoomInviteLookup(RoomInviteLookupStatus.NotFound, null);
        }
    }

    public bool IsExpiredInviteCode(string inviteCode)
    {
        if (string.IsNullOrWhiteSpace(inviteCode))
        {
            return false;
        }

        var trimmed = inviteCode.Trim();
        lock (_gate)
        {
            return _expiredInviteCodes.Contains(trimmed);
        }
    }

    public RoomInfo? FindRoomByInviteCode(string inviteCode) =>
        LookupRoomByInviteCode(inviteCode).Room;

    // Đổi bí mật trong link mời của Room: link cũ hết hiệu lực ngay, RoomId và Viewer đang ở trong không đổi.
    public string? RotateInviteCode(string roomId)
    {
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (room is null)
            {
                return null;
            }

            string nextCode;
            do
            {
                nextCode = CreateRandomToken(RoomIdentity.InviteCodeRandomBytes);
            }
            while (_rooms.Any(r => string.Equals(r.InviteCode, nextCode, StringComparison.Ordinal)) ||
                   _expiredInviteCodes.Contains(nextCode));

            room.InviteCode = nextCode;
            return nextCode;
        }
    }

    public bool UpdateRoomSource(string roomId, RoomSourceSpec sourceSpec)
    {
        ArgumentNullException.ThrowIfNull(sourceSpec);
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (room is null)
            {
                return false;
            }

            room.SourceSpec = sourceSpec;
            return true;
        }
    }

    public bool UpdateRoomSyncPolicy(string roomId, string syncPolicy)
    {
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (room is null)
            {
                return false;
            }

            room.SyncPolicy = syncPolicy;
            return true;
        }
    }

    public bool UpdateRoomPlaybackControl(string roomId, string playbackControl)
    {
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (room is null)
            {
                return false;
            }

            room.PlaybackControl = playbackControl;
            return true;
        }
    }

    public RoomCeilingUpdateResult UpdateRoomCeiling(
        string roomId,
        int? maxHeight,
        int? maxFps,
        double? reservedUploadMbps)
    {
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (room is null)
            {
                return new RoomCeilingUpdateResult(false, null, "room_not_found", "Không tìm thấy Room.");
            }

            var effectiveCeiling = EffectiveCeilingLocked();
            var resolved = InstanceQualityPolicy.ResolveRoomCeiling(
                effectiveCeiling,
                maxHeight ?? room.Ceiling.MaxHeight,
                maxFps ?? room.Ceiling.MaxFps,
                reservedUploadMbps ?? room.Ceiling.ReservedUploadMbps);
            if (!resolved.Succeeded || resolved.RoomCeiling is null)
            {
                return new RoomCeilingUpdateResult(false, null, resolved.ErrorCode, resolved.ErrorMessage);
            }

            var previousCommitment = room.TotalCommittedUploadMbps;
            var newCommitment = Math.Max(resolved.RoomCeiling.ReservedUploadMbps, room.AllocatedStreamUploadMbps);
            var deltaUpload = Math.Max(0, newCommitment - previousCommitment);
            var usage = ComputeUsageLocked();
            var budgetCheck = InstanceQualityPolicy.CanAllocateStreamResources(
                effectiveCeiling,
                usage.UsedUploadMbps,
                usage.UsedEncodeSlots,
                deltaUpload,
                additionalEncodeSlots: 0);
            if (!budgetCheck.Allowed)
            {
                return new RoomCeilingUpdateResult(false, null, budgetCheck.ErrorCode, budgetCheck.ErrorMessage);
            }

            room.Ceiling = resolved.RoomCeiling;
            room.ReservedUploadMbps = resolved.RoomCeiling.ReservedUploadMbps;
            return new RoomCeilingUpdateResult(true, resolved.RoomCeiling, null, null);
        }
    }

    public bool TransferRoomHost(string roomId, string newHostViewerId, string newHostDisplayName, string newHostTokenHash)
    {
        if (string.IsNullOrWhiteSpace(roomId) ||
            string.IsNullOrWhiteSpace(newHostViewerId) ||
            string.IsNullOrWhiteSpace(newHostDisplayName) ||
            string.IsNullOrWhiteSpace(newHostTokenHash))
        {
            return false;
        }

        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (room is null)
            {
                return false;
            }

            room.HostViewerId = newHostViewerId;
            room.HostDisplayName = newHostDisplayName;
            room.HostTokenHash = newHostTokenHash;
            return true;
        }
    }

    public CoordinatorRoomSnapshot? GetRoomPersistenceInfo(string roomId)
    {
        lock (_gate)
        {
            var room = _rooms.FirstOrDefault(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            return room is null
                ? null
                : new CoordinatorRoomSnapshot(
                    room.RoomId,
                    room.InviteCode,
                    room.Name,
                    room.HostViewerId,
                    room.HostDisplayName,
                    room.HostTokenHash,
                    room.Ceiling,
                    room.CreatedAtMs,
                    room.WaitTimeoutMs,
                    room.PlaybackControl,
                    room.SyncPolicy,
                    room.SourceSpec);
        }
    }

    public IReadOnlyList<string> GetActiveRoomIds()
    {
        lock (_gate)
        {
            return _rooms.Select(r => r.RoomId).ToList();
        }
    }

    public void RestorePersistedRooms(
        IReadOnlyList<RestoredCoordinatorRoom> activeRooms,
        IReadOnlyList<string> expiredInviteCodes)
    {
        ArgumentNullException.ThrowIfNull(activeRooms);
        ArgumentNullException.ThrowIfNull(expiredInviteCodes);

        lock (_gate)
        {
            foreach (var expiredCode in expiredInviteCodes)
            {
                if (!string.IsNullOrWhiteSpace(expiredCode))
                {
                    _expiredInviteCodes.Add(expiredCode);
                }
            }

            foreach (var item in activeRooms)
            {
                if (_rooms.Any(r => string.Equals(r.RoomId, item.RoomId, StringComparison.Ordinal)))
                {
                    continue;
                }

                _rooms.Add(new MutableRoomState
                {
                    RoomId = item.RoomId,
                    InviteCode = item.InviteCode,
                    Name = item.Name,
                    HostViewerId = item.HostViewerId,
                    HostTokenHash = item.HostTokenHash,
                    HostDisplayName = item.HostDisplayName,
                    Ceiling = item.Ceiling,
                    CreatedAtMs = item.CreatedAtMs,
                    ReservedUploadMbps = item.Ceiling.ReservedUploadMbps,
                    WaitTimeoutMs = item.WaitTimeoutMs,
                    PlaybackControl = item.PlaybackControl,
                    SyncPolicy = item.SyncPolicy,
                    SourceSpec = item.SourceSpec,
                });
            }
        }
    }

    public CoordinatorRoomSnapshot? ExpireRoom(string roomId)
    {
        lock (_gate)
        {
            var idx = _rooms.FindIndex(r => string.Equals(r.RoomId, roomId, StringComparison.Ordinal));
            if (idx < 0)
            {
                return null;
            }

            var room = _rooms[idx];
            var snapshot = new CoordinatorRoomSnapshot(
                room.RoomId,
                room.InviteCode,
                room.Name,
                room.HostViewerId,
                room.HostDisplayName,
                room.HostTokenHash,
                room.Ceiling,
                room.CreatedAtMs,
                room.WaitTimeoutMs,
                room.PlaybackControl,
                room.SyncPolicy,
                room.SourceSpec);
            _expiredInviteCodes.Add(room.InviteCode);
            _rooms.RemoveAt(idx);
            return snapshot;
        }
    }

    private double EffectiveUploadMbpsLocked() =>
        UploadBudgetPolicy.ResolveEffectiveUploadMbps(
            _instanceCeiling.TotalUploadMbps,
            _overrideUploadMbps,
            _measuredUploadMbps);

    // Backend mã hoá của instance (transcode-variants.md §5.3): GPU là tuỳ chọn, mặc định CPU.
    public string EncodeBackend => _encodeBackend;

    private QualityCeilingSpec EffectiveCeilingLocked() =>
        _instanceCeiling with { TotalUploadMbps = EffectiveUploadMbpsLocked() };

    private InstanceUsageSpec ComputeUsageLocked()
    {
        var usedUpload = _rooms.Sum(r => r.TotalCommittedUploadMbps);
        var usedEncodeSlots = _rooms.Sum(r => r.UsedEncodeSlots);
        var effectiveCeiling = EffectiveCeilingLocked();
        return new InstanceUsageSpec(
            ActiveRoomCount: _rooms.Count,
            MaxConcurrentRooms: _maxConcurrentRooms,
            UsedUploadMbps: usedUpload,
            RemainingUploadMbps: Math.Max(0, effectiveCeiling.TotalUploadMbps - usedUpload),
            UsedEncodeSlots: usedEncodeSlots,
            RemainingEncodeSlots: Math.Max(0, effectiveCeiling.MaxConcurrentEncodeSlots - usedEncodeSlots));
    }

    private static RoomInfo ToRoomInfo(MutableRoomState state) =>
        new(
            state.RoomId,
            state.InviteCode,
            state.Name,
            state.HostViewerId,
            state.HostDisplayName,
            state.Ceiling,
            state.TotalCommittedUploadMbps,
            state.UsedEncodeSlots,
            state.CreatedAtMs,
            state.WaitTimeoutMs,
            state.PlaybackControl,
            state.SourceSpec,
            state.SyncPolicy);

    private static string CreateRandomToken(int byteCount) =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(byteCount))
            .TrimEnd('=')
            .Replace('+', '-')
            .Replace('/', '_');

    private static int ReadPositiveInt(IConfiguration config, string key, int defaultValue)
    {
        var raw = config[key];
        return int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) && parsed > 0
            ? parsed
            : defaultValue;
    }

    private static long ReadPositiveLong(IConfiguration config, string key, long defaultValue)
    {
        var raw = config[key];
        return long.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) && parsed > 0
            ? parsed
            : defaultValue;
    }

    private static long ReadNonNegativeLong(IConfiguration config, string key, long defaultValue)
    {
        var raw = config[key];
        return long.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) && parsed >= 0
            ? parsed
            : defaultValue;
    }

    private static double ReadPositiveDouble(IConfiguration config, string key, double defaultValue)
    {
        var raw = config[key];
        return double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) &&
               !double.IsNaN(parsed) &&
               !double.IsInfinity(parsed) &&
               parsed > 0
            ? parsed
            : defaultValue;
    }

    private static bool ReadBool(IConfiguration config, string key, bool defaultValue)
    {
        var raw = config[key];
        return bool.TryParse(raw, out var parsed) ? parsed : defaultValue;
    }
}
