using System.Globalization;
using System.Security.Cryptography;
using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Services;

// Thứ cần gửi cho cả Room sau một thao tác: lệnh phát (nếu có), trạng thái đợt chờ (nếu đổi) và độ trễ live (nếu là Source live).
public sealed record RoomUpdate(
    string RoomId,
    PlaybackCommand? Command,
    RoomWait? Wait,
    RoomLiveState? LiveState = null);

public sealed record PlaybackActionOutcome(
    bool Allowed,
    RoomUpdate? Update,
    RoomBreakState? BreakState = null,
    RoomNotice? Notice = null,
    MediaEndedState? MediaEnded = null);

public enum WaitActionResult
{
    Done,
    NotAllowed,
    NotWaiting,
}

public sealed record WaitActionOutcome(WaitActionResult Result, RoomUpdate? Update);

public enum WaitTimeoutResult
{
    Changed,
    NotHost,
    Invalid,
}

public sealed record WaitTimeoutOutcome(
    WaitTimeoutResult Result,
    string? RoomId,
    WaitTimeoutChange? Change,
    RoomUpdate? Update = null);

// ChangedRoomId: Room có danh sách Viewer vừa đổi (cần gửi lại cho cả phòng).
public sealed record ViewerEventOutcome(bool Valid, string? ChangedRoomId, RoomUpdate? Update = null);

public sealed record LeaveOutcome(
    string RoomId,
    RoomUpdate? Update,
    string? DisplayName = null,
    HostGrace? HostGrace = null);

public enum TransferHostResult
{
    Transferred,
    NotHost,
    TargetNotFound,
    AlreadyHost,
}

public sealed record TransferHostOutcome(
    TransferHostResult Result,
    string? RoomId = null,
    HostChange? Change = null,
    HostGrace? EndedHostGrace = null);

public sealed record HostGraceExpirationOutcome(
    string RoomId,
    HostChange Change,
    HostGrace EndedHostGrace);

public sealed record ClaimHostOutcome(
    ClaimHostResponse Response,
    string? RoomId = null,
    HostChange? Change = null,
    HostGrace? EndedHostGrace = null);

public enum KickViewerResult
{
    Kicked,
    NotHost,
    TargetNotFound,
    CannotKickSelf,
}

public sealed record KickViewerOutcome(
    KickViewerResult Result,
    string? RoomId = null,
    IReadOnlyList<string>? KickedConnectionIds = null,
    string? HostDisplayName = null,
    string? TargetDisplayName = null,
    RoomUpdate? WaitUpdate = null,
    RoomBreakState? BreakState = null,
    IReadOnlyList<ViewerCapabilitySnapshot>? Capabilities = null);

public sealed record BreakActionOutcome(
    bool Succeeded,
    bool Allowed = true,
    string? RoomId = null,
    RoomBreakState? BreakState = null,
    RoomUpdate? Update = null,
    RoomNotice? Notice = null,
    bool ViewersChanged = false,
    string? ErrorMessage = null);

public sealed record ReturnFromBreakOutcome(
    ReturnFromBreakResult Result,
    string? RoomId = null,
    RoomBreakState? BreakState = null,
    RoomUpdate? Update = null,
    RoomNotice? Notice = null,
    bool ViewersChanged = false);

public sealed record BreakCountdownExpirationOutcome(string RoomId, RoomBreakState BreakState);

public sealed record RoomNoticeOutcome(string RoomId, RoomNotice Notice);

public enum SyncPolicyResult
{
    Changed,
    Unchanged,
    NotHost,
    Invalid,
    LockedByInteractive,
}

public sealed record SyncPolicyOutcome(SyncPolicyResult Result, string? RoomId, SyncPolicyChange? Change, RoomUpdate? Update = null);

public enum JumpToLiveResult
{
    Jumped,
    NotHost,
    NotLive,
    RequiresWaitForAll,
}

public sealed record JumpToLiveOutcome(
    JumpToLiveResult Result,
    string? RoomId = null,
    long SkippedDelayMs = 0,
    RoomUpdate? Update = null,
    RoomNotice? Notice = null);

public enum SetSourceResult
{
    Changed,
    NotHost,
    Invalid,
}

public sealed record SetSourceOutcome(
    SetSourceResult Result,
    string? ErrorMessage = null,
    string? RoomId = null,
    SourceChange? Change = null,
    RoomUpdate? WaitUpdate = null,
    SyncPolicyChange? SyncPolicyChange = null,
    IReadOnlyList<ViewerCapabilitySnapshot>? Capabilities = null,
    RoomBreakState? BreakState = null,
    RoomLiveState? LiveState = null);

public sealed record CapabilitiesOutcome(
    bool Accepted,
    string? RoomId = null,
    IReadOnlyList<ViewerCapabilitySnapshot>? Capabilities = null);

public enum RoomSettingResult
{
    Changed,
    Unchanged,
    NotHost,
    Invalid,
    NotLive,
}

public sealed record PlaybackControlOutcome(
    RoomSettingResult Result,
    string? RoomId = null,
    PlaybackControlChange? Change = null);

public sealed record PlayoutPriorityOutcome(
    RoomSettingResult Result,
    string? RoomId = null,
    PlayoutPriorityChange? Change = null,
    SyncPolicyChange? SyncPolicyChange = null,
    RoomUpdate? WaitUpdate = null,
    RoomLiveState? LiveState = null);

public sealed record QualityCeilingOutcome(
    RoomSettingResult Result,
    string? ErrorMessage = null,
    string? RoomId = null,
    QualityCeilingChange? Change = null);

public enum RotateInviteResult
{
    Changed,
    NotHost,
    NotFound,
}

public sealed record RotateInviteOutcome(
    RotateInviteResult Result,
    string? RoomId = null,
    string? InviteCode = null,
    InviteChange? Change = null);

// Playhead và Viewer đang kết nối của mỗi Room, trong RAM (ADR 0001, 0002). Lưu xuống SQLite thuộc story persistence.
public sealed partial class RoomPlaybackService(
    InstanceCoordinatorService rooms,
    TelemetryService telemetry,
    TimeProvider clock,
    ILogger<RoomPlaybackService> logger)
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, RoomState> _rooms = new(StringComparer.Ordinal);
    private readonly Dictionary<string, ViewerConnection> _viewers = new(StringComparer.Ordinal);

    // Token ngắn hơn thì coi như không có và cấp token mới: chặn token đoán được.
    public const int MinViewerTokenLength = 16;
    public const int MaxViewerTokenLength = 256;

    private sealed class RoomState
    {
        public required Anchor Anchor { get; set; }
        public long Seq { get; set; }

        // Mặc định của Media File là Wait for All (sync-policy.md mục 5); Host đổi giữa chừng.
        public string SyncPolicy { get; set; } = SyncPolicies.WaitForAll;

        public required long WaitTimeoutMs { get; set; }

        // Mặc định Everyone (user-journey.md); Host đổi giữa chừng ở #37.
        public string PlaybackControl { get; set; } = PlaybackControls.Everyone;

        public required RoomQualityCeiling Ceiling { get; set; }

        public required RoomSourceSpec SourceSpec { get; set; }

        public int SourceSeq { get; set; } = 1;

        public WaitForAll Wait { get; } = new();

        public LiveDelayTracker LiveDelay { get; } = new();

        public RoomBreakTracker Break { get; } = new();

        // Mọi Viewer từng vào Room theo token trình duyệt; còn giữ khi họ mất kết nối để vào lại không thành người mới.
        public Dictionary<string, RoomMember> Members { get; } = new(StringComparer.Ordinal);

        // Trạng thái Viewer báo gần nhất theo ViewerId (StateChanged); người mới vào bắt đầu ở Joining.
        public Dictionary<string, string> States { get; } = new(StringComparer.Ordinal);

        // Kết quả dò khả năng phát mới nhất theo ViewerId cho SourceSeq hiện tại (#35).
        public Dictionary<string, ViewerCapabilitySnapshot> Capabilities { get; } = new(StringComparer.Ordinal);

        // Chất lượng / Variant đang phát gần nhất của từng ViewerId (quality.md mục 21).
        public Dictionary<string, ViewerQuality> Qualities { get; } = new(StringComparer.Ordinal);

        public long MemberJoinSeq { get; set; }

        // Mốc hết grace khi Host thoát trước khi quyền Host tự chuyển (sync-policy.md mục 17).
        public long? HostGraceDeadlineMs { get; set; }

        public bool MediaEnded { get; set; }

        public long LastOccupiedAtMs { get; set; }
    }

    private sealed record RoomMember(
        string ViewerId,
        string DisplayName,
        bool IsHost,
        long JoinedAtMs,
        long JoinSeq);

    private sealed class ViewerConnection
    {
        public required string RoomId { get; init; }
        public required RoomMember Member { get; set; }
        public double? MaxRttMs { get; set; }

        public string ViewerId => Member.ViewerId;
    }

    // Late join và vào lại không đổi playhead của Room và không phát lệnh nào: Room không bao giờ dừng vì người mới vào
    // (sync-policy.md mục 10). Viewer tự nhập vào bằng Joining phía trình duyệt.
    public RoomSnapshot? Join(string connectionId, string inviteCode, string? displayName, string? viewerToken)
    {
        var room = rooms.FindRoomByInviteCode(inviteCode);
        if (room is null)
        {
            return null;
        }

        var token = viewerToken?.Trim() is { Length: >= MinViewerTokenLength and <= MaxViewerTokenLength } given
            ? given
            : Convert.ToHexString(RandomNumberGenerator.GetBytes(RoomIdentity.ViewerTokenRandomBytes)).ToLowerInvariant();
        var tokenHash = RoomIdentity.HashViewerToken(token);
        var isHost = rooms.IsHostToken(room.RoomId, token);

        var nowMs = NowMs();
        lock (_gate)
        {
            if (!_rooms.TryGetValue(room.RoomId, out var state))
            {
                var sourceSpec = room.SourceSpec ?? new RoomSourceSpec(SourceKinds.MediaFile, DeliveryModes.ClientPlayback);
                state = new RoomState
                {
                    Anchor = Playhead.Initial(nowMs),
                    WaitTimeoutMs = room.WaitTimeoutMs,
                    PlaybackControl = room.PlaybackControl,
                    Ceiling = room.Ceiling,
                    SourceSpec = sourceSpec,
                    SyncPolicy = room.SyncPolicy,
                    LastOccupiedAtMs = nowMs,
                };
                _rooms[room.RoomId] = state;
                // Timeline ghi policy từ đầu để báo cáo tách được nhóm đối chứng Free (sync-policy.md mục 3).
                telemetry.Record(room.RoomId, null, nowMs, TelemetryKinds.SyncPolicy, new { policy = state.SyncPolicy, changedBy = (string?)null });
            }
            else
            {
                state.LastOccupiedAtMs = nowMs;
                state.Break.ExpireCountdown(nowMs);
            }

            var rejoined = state.Members.TryGetValue(tokenHash, out var member);
            if (member is null)
            {
                var joinSeq = ++state.MemberJoinSeq;
                if (isHost)
                {
                    member = new RoomMember(room.HostViewerId, room.HostDisplayName, IsHost: true, nowMs, joinSeq);
                }
                else
                {
                    var existingNames = state.Members.Values
                        .Select(m => m.DisplayName)
                        .Append(room.HostDisplayName);
                    var uniqueName = RoomIdentity.ResolveUniqueDisplayName(displayName, existingNames);
                    member = new RoomMember(
                        $"v-{Convert.ToHexString(RandomNumberGenerator.GetBytes(4)).ToLowerInvariant()}",
                        uniqueName,
                        IsHost: false,
                        nowMs,
                        joinSeq);
                }

                state.Members[tokenHash] = member;
            }

            // Kết nối cũ của cùng Viewer (mạng rớt, server chưa thấy) nhường cho kết nối mới.
            foreach (var stale in _viewers.Where(kv => kv.Value.Member == member).Select(kv => kv.Key).ToList())
            {
                _viewers.Remove(stale);
            }

            _viewers[connectionId] = new ViewerConnection { RoomId = room.RoomId, Member = member };
            MarkTicketLocked(_viewers[connectionId], leftAtMs: null);
            state.States[member.ViewerId] = ViewerStates.Joining;

            // Grace đã hết lúc phòng trống, hoặc server vừa restart: người vào trước mở một đợt grace mới để Host cũ còn cơ
            // hội giữ quyền mà phòng vẫn không kẹt không có Host (sync-policy.md mục 17).
            var aloneInRoom = !_viewers.Any(kv => kv.Key != connectionId && kv.Value.RoomId == room.RoomId);
            if (!member.IsHost &&
                (state.HostGraceDeadlineMs is null || (aloneInRoom && state.HostGraceDeadlineMs <= nowMs)) &&
                state.Members.Values.FirstOrDefault(m => m.IsHost) is { } absentHost &&
                !_viewers.Values.Any(v => v.RoomId == room.RoomId && v.ViewerId == absentHost.ViewerId))
            {
                state.HostGraceDeadlineMs = nowMs + HostGraceRules.DefaultGraceMs;
                telemetry.Record(
                    room.RoomId,
                    absentHost.ViewerId,
                    nowMs,
                    TelemetryKinds.HostGraceStarted,
                    new { deadlineAtServerMs = state.HostGraceDeadlineMs });
            }

            HostGrace? snapshotGrace = null;
            if (member.IsHost && state.HostGraceDeadlineMs is not null)
            {
                // Host quay lại trong grace: giữ quyền và báo cả phòng hết đợt grace (sync-policy.md mục 17).
                state.HostGraceDeadlineMs = null;
                telemetry.Record(
                    room.RoomId,
                    member.ViewerId,
                    nowMs,
                    TelemetryKinds.HostGraceCancelled,
                    new { endReason = HostGraceEndReasons.Returned });
                snapshotGrace = new HostGrace(false, null, member.ViewerId, member.DisplayName, HostGraceEndReasons.Returned);
            }
            else if (state.HostGraceDeadlineMs is { } activeDeadline)
            {
                var currentHost = state.Members.Values.FirstOrDefault(m => m.IsHost);
                snapshotGrace = new HostGrace(
                    true,
                    activeDeadline,
                    currentHost?.ViewerId ?? room.HostViewerId,
                    currentHost?.DisplayName ?? room.HostDisplayName);
            }

            telemetry.Record(
                room.RoomId,
                member.ViewerId,
                nowMs,
                TelemetryKinds.ViewerJoined,
                new { displayName = member.DisplayName, isHost = member.IsHost, rejoined });
            MarkDirtyLocked(room.RoomId);
            return new RoomSnapshot(
                room.RoomId,
                room.Name,
                state.Anchor,
                state.Seq,
                member.ViewerId,
                member.DisplayName,
                member.IsHost,
                rejoined,
                token,
                state.SyncPolicy,
                state.WaitTimeoutMs,
                state.PlaybackControl,
                WaitViewLocked(room.RoomId, state, WaitStep.None, null),
                state.SourceSpec,
                state.SourceSeq,
                CapabilitiesViewLocked(state),
                state.Ceiling,
                snapshotGrace,
                BreakViewLocked(state),
                state.MediaEnded,
                LiveStateViewLocked(state));
        }
    }

    // Chỉ Host đổi Sync Policy (sync-policy.md mục 5); áp dụng ngay cho cả phòng.
    public SyncPolicyOutcome SetSyncPolicy(string connectionId, string policy)
    {
        if (!SyncPolicies.All.Contains(policy))
        {
            return new SyncPolicyOutcome(SyncPolicyResult.Invalid, null, null);
        }

        lock (_gate)
        {
            if (!_viewers.TryGetValue(connectionId, out var viewer) ||
                !viewer.Member.IsHost ||
                !_rooms.TryGetValue(viewer.RoomId, out var room))
            {
                return new SyncPolicyOutcome(SyncPolicyResult.NotHost, null, null);
            }

            if (!RoomSourcePolicy.IsSyncPolicyAllowed(room.SourceSpec.Source, room.SourceSpec.PlayoutPriority, policy))
            {
                return new SyncPolicyOutcome(SyncPolicyResult.LockedByInteractive, viewer.RoomId, null);
            }

            if (room.SyncPolicy == policy)
            {
                return new SyncPolicyOutcome(SyncPolicyResult.Unchanged, viewer.RoomId, null);
            }

            room.SyncPolicy = policy;
            rooms.UpdateRoomSyncPolicy(viewer.RoomId, policy);
            var change = new SyncPolicyChange(policy, viewer.Member.DisplayName);
            var nowMs = NowMs();
            telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.SyncPolicy, new { policy, changedBy = viewer.ViewerId });
            // Đổi giữa chừng: đợt chờ đang diễn ra kết thúc và phòng chạy tiếp; đổi sang Wait for All thì đưa các
            // Viewer đang Lagging sẵn vào đợt chờ ngay (sync-policy.md mục 5).
            RoomUpdate? update;
            if (policy == SyncPolicies.WaitForAll)
            {
                update = ApplyWaitLocked(
                    viewer.RoomId,
                    room,
                    WaitForLaggingViewersLocked(viewer.RoomId, room, nowMs),
                    resume: true,
                    PlaybackIssuers.WaitForAll,
                    null);
            }
            else
            {
                var ended = room.Wait.End(WaitEndReason.Cancelled, nowMs);
                room.Wait.ResetForPolicySwitch();
                update = ApplyWaitLocked(
                    viewer.RoomId,
                    room,
                    ended,
                    resume: true,
                    PlaybackIssuers.WaitForAll,
                    viewer.Member.DisplayName);
            }

            MarkDirtyLocked(viewer.RoomId);
            return new SyncPolicyOutcome(SyncPolicyResult.Changed, viewer.RoomId, change, update);
        }
    }

    // Source live + Wait for All: Host đưa cả phòng nhảy cóc về gần live, xoá độ trễ đã cộng dồn khi chờ (sync-policy.md mục 4).
    public JumpToLiveOutcome JumpToLive(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || !viewer.Member.IsHost)
            {
                return new JumpToLiveOutcome(JumpToLiveResult.NotHost);
            }

            if (!RoomSourcePolicy.IsLive(room.SourceSpec.Source))
            {
                return new JumpToLiveOutcome(JumpToLiveResult.NotLive, viewer.RoomId);
            }

            if (room.SyncPolicy != SyncPolicies.WaitForAll)
            {
                return new JumpToLiveOutcome(JumpToLiveResult.RequiresWaitForAll, viewer.RoomId);
            }

            var nowMs = NowMs();
            room.Break.ExpireCountdown(nowMs);
            RoomWait? waitView = null;
            if (room.Wait.Active)
            {
                var step = room.Wait.End(WaitEndReason.Cancelled, nowMs);
                waitView = WaitViewLocked(viewer.RoomId, room, step, viewer.Member.DisplayName);
                telemetry.Record(viewer.RoomId, null, nowMs, TelemetryKinds.Wait, waitView);
            }

            var leadMs = CommandLead.LeadMs(_viewers.Values
                .Where(v => v.RoomId == viewer.RoomId && v.MaxRttMs is not null)
                .Select(v => v.MaxRttMs!.Value));
            var atMs = Math.Max(nowMs + leadMs, room.Anchor.AtServerMs);
            var (nextAnchor, skippedDelayMs) = room.LiveDelay.JumpToLive(room.Anchor, atMs);

            room.Anchor = nextAnchor;
            room.Seq++;
            NotifyMediaChanged();

            var command = new PlaybackCommand(PlaybackCommandKind.Seek, nextAnchor, viewer.ViewerId, room.Seq, leadMs);
            telemetry.Record(viewer.RoomId, viewer.ViewerId, nextAnchor.AtServerMs, TelemetryKinds.Command, command);
            telemetry.Record(
                viewer.RoomId,
                viewer.ViewerId,
                nowMs,
                TelemetryKinds.JumpedToLive,
                new { skippedDelayMs, jumpedBy = viewer.ViewerId });

            var notice = new RoomNotice(
                RoomNoticeKinds.ReturnedToLive,
                viewer.Member.DisplayName,
                null,
                skippedDelayMs > 0 ? skippedDelayMs.ToString(CultureInfo.InvariantCulture) : null,
                nowMs,
                IsMajor: true);

            MarkDirtyLocked(viewer.RoomId);
            return new JumpToLiveOutcome(
                JumpToLiveResult.Jumped,
                viewer.RoomId,
                skippedDelayMs,
                new RoomUpdate(viewer.RoomId, command, waitView, LiveStateViewLocked(room)),
                notice);
        }
    }

    // Chỉ Host đổi link mời: link cũ hết hiệu lực, mọi Viewer đang ở trong Room không bị ngắt kết nối (user-journey.md mục 9).
    public RotateInviteOutcome RotateInvite(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out _) || !viewer.Member.IsHost)
            {
                return new RotateInviteOutcome(RotateInviteResult.NotHost);
            }

            var nextCode = rooms.RotateInviteCode(viewer.RoomId);
            if (nextCode is null)
            {
                return new RotateInviteOutcome(RotateInviteResult.NotFound);
            }

            telemetry.Record(viewer.RoomId, viewer.ViewerId, NowMs(), TelemetryKinds.InviteRotated, new { changedBy = viewer.ViewerId });
            MarkDirtyLocked(viewer.RoomId);
            return new RotateInviteOutcome(
                RotateInviteResult.Changed,
                viewer.RoomId,
                nextCode,
                new InviteChange(viewer.Member.DisplayName));
        }
    }

    // Host đổi Source / Delivery Mode giữa chừng (user-journey.md mục 8): playhead về đầu tạm dừng,
    // mọi Viewer đi qua Joining và cả phòng được báo.
    public SetSourceOutcome SetSource(
        string connectionId,
        SetSourceRequest request,
        SourceMediaSummary? mediaSummary = null)
    {
        ArgumentNullException.ThrowIfNull(request);

        var resolved = RoomSourcePolicy.ResolveSelection(
            request.Source,
            request.DeliveryMode,
            request.PlayoutPriority,
            request.Target,
            mediaSummary);
        if (!resolved.Succeeded || resolved.Spec is null)
        {
            return new SetSourceOutcome(SetSourceResult.Invalid, resolved.ErrorMessage);
        }

        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || !viewer.Member.IsHost)
            {
                return new SetSourceOutcome(SetSourceResult.NotHost);
            }

            var nowMs = NowMs();
            room.SourceSpec = resolved.Spec;
            rooms.UpdateRoomSource(viewer.RoomId, resolved.Spec);
            room.SourceSeq++;
            room.MediaEnded = false;
            RevokeRoomTicketsLocked(viewer.RoomId);
            room.Capabilities.Clear();
            room.Qualities.Clear();
            room.Anchor = Playhead.Initial(nowMs);
            room.LiveDelay.Reset();
            room.Seq++;

            RoomUpdate? waitUpdate = null;
            if (room.Wait.Active)
            {
                var step = room.Wait.End(WaitEndReason.Cancelled, nowMs);
                if (step.Kind != WaitStepKind.None)
                {
                    waitUpdate = new RoomUpdate(
                        viewer.RoomId,
                        null,
                        WaitViewLocked(viewer.RoomId, room, step, viewer.Member.DisplayName));
                }
            }

            RoomBreakState? clearedBreak = null;
            if (room.Break.Active)
            {
                room.Break.Clear();
                clearedBreak = BreakViewLocked(room, BreakEndReasons.Cancelled, viewer.Member.DisplayName);
            }

            SyncPolicyChange? policyChange = null;
            if (!RoomSourcePolicy.IsSyncPolicyAllowed(resolved.Spec.Source, resolved.Spec.PlayoutPriority, room.SyncPolicy))
            {
                room.SyncPolicy = SyncPolicies.DegradeThenSkip;
                rooms.UpdateRoomSyncPolicy(viewer.RoomId, room.SyncPolicy);
                room.Wait.ResetForPolicySwitch();
                policyChange = new SyncPolicyChange(room.SyncPolicy, viewer.Member.DisplayName);
                telemetry.Record(
                    viewer.RoomId,
                    viewer.ViewerId,
                    nowMs,
                    TelemetryKinds.SyncPolicy,
                    new { policy = room.SyncPolicy, changedBy = viewer.ViewerId });
            }

            foreach (var member in room.Members.Values)
            {
                room.States[member.ViewerId] = ViewerStates.Joining;
            }

            telemetry.Record(
                viewer.RoomId,
                viewer.ViewerId,
                nowMs,
                TelemetryKinds.SourceChanged,
                new
                {
                    source = resolved.Spec.Source,
                    deliveryMode = resolved.Spec.DeliveryMode,
                    playoutPriority = resolved.Spec.PlayoutPriority,
                    target = resolved.Spec.Target,
                    changedBy = viewer.ViewerId,
                });

            MarkDirtyLocked(viewer.RoomId);
            return new SetSourceOutcome(
                SetSourceResult.Changed,
                null,
                viewer.RoomId,
                new SourceChange(resolved.Spec, viewer.Member.DisplayName, room.Seq, room.Anchor, room.SourceSeq),
                waitUpdate,
                policyChange,
                [],
                clearedBreak,
                LiveStateViewLocked(room));
        }
    }

    public CapabilitiesOutcome ReportViewerCapabilities(string connectionId, ViewerCapabilityReportRequest report)
    {
        ArgumentNullException.ThrowIfNull(report);
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new CapabilitiesOutcome(false);
            }

            if (report.SourceSeq != room.SourceSeq)
            {
                return new CapabilitiesOutcome(false);
            }

            room.Capabilities[viewer.ViewerId] = new ViewerCapabilitySnapshot(
                viewer.ViewerId,
                viewer.Member.DisplayName,
                viewer.Member.IsHost,
                report.SourceSeq,
                report.OriginalSupported,
                report.MethodKind,
                report.MethodLabel,
                report.Reason,
                report.DisplayHdr);
            return new CapabilitiesOutcome(true, viewer.RoomId, CapabilitiesViewLocked(room));
        }
    }

    // Host đổi Playback Control (everyone / hostOnly) giữa chừng; có hiệu lực ngay và báo cả phòng (#37).
    public PlaybackControlOutcome SetPlaybackControl(string connectionId, string playbackControl)
    {
        if (!PlaybackControls.All.Contains(playbackControl))
        {
            return new PlaybackControlOutcome(RoomSettingResult.Invalid);
        }

        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || !viewer.Member.IsHost)
            {
                return new PlaybackControlOutcome(RoomSettingResult.NotHost);
            }

            if (room.PlaybackControl == playbackControl)
            {
                return new PlaybackControlOutcome(RoomSettingResult.Unchanged, viewer.RoomId);
            }

            room.PlaybackControl = playbackControl;
            rooms.UpdateRoomPlaybackControl(viewer.RoomId, playbackControl);
            telemetry.Record(
                viewer.RoomId,
                viewer.ViewerId,
                NowMs(),
                TelemetryKinds.PlaybackControl,
                new { playbackControl, changedBy = viewer.ViewerId });
            MarkDirtyLocked(viewer.RoomId);
            return new PlaybackControlOutcome(
                RoomSettingResult.Changed,
                viewer.RoomId,
                new PlaybackControlChange(playbackControl, viewer.Member.DisplayName));
        }
    }

    // Host đổi Playout Priority (synchronized / interactive) cho Source live (#37); interactive khoá Wait for All.
    public PlayoutPriorityOutcome SetPlayoutPriority(string connectionId, string priority)
    {
        if (!PlayoutPriorities.All.Contains(priority))
        {
            return new PlayoutPriorityOutcome(RoomSettingResult.Invalid);
        }

        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || !viewer.Member.IsHost)
            {
                return new PlayoutPriorityOutcome(RoomSettingResult.NotHost);
            }

            if (!RoomSourcePolicy.IsLive(room.SourceSpec.Source))
            {
                return new PlayoutPriorityOutcome(RoomSettingResult.NotLive, viewer.RoomId);
            }

            if (room.SourceSpec.PlayoutPriority == priority)
            {
                return new PlayoutPriorityOutcome(RoomSettingResult.Unchanged, viewer.RoomId);
            }

            var nowMs = NowMs();
            room.SourceSpec = room.SourceSpec with { PlayoutPriority = priority };
            rooms.UpdateRoomSource(viewer.RoomId, room.SourceSpec);
            telemetry.Record(
                viewer.RoomId,
                viewer.ViewerId,
                nowMs,
                TelemetryKinds.PlayoutPriority,
                new { playoutPriority = priority, changedBy = viewer.ViewerId });

            RoomUpdate? waitUpdate = null;
            SyncPolicyChange? policyChange = null;
            if (priority == PlayoutPriorities.Interactive)
            {
                room.LiveDelay.ClearDelay(room.Anchor.Playing, nowMs);
            }

            if (!RoomSourcePolicy.IsSyncPolicyAllowed(room.SourceSpec.Source, priority, room.SyncPolicy))
            {
                room.SyncPolicy = SyncPolicies.DegradeThenSkip;
                rooms.UpdateRoomSyncPolicy(viewer.RoomId, room.SyncPolicy);
                policyChange = new SyncPolicyChange(room.SyncPolicy, viewer.Member.DisplayName);
                telemetry.Record(
                    viewer.RoomId,
                    viewer.ViewerId,
                    nowMs,
                    TelemetryKinds.SyncPolicy,
                    new { policy = room.SyncPolicy, changedBy = viewer.ViewerId });
                if (room.Wait.Active)
                {
                    var ended = room.Wait.End(WaitEndReason.Cancelled, nowMs);
                    waitUpdate = ApplyWaitLocked(
                        viewer.RoomId,
                        room,
                        ended,
                        resume: true,
                        PlaybackIssuers.WaitForAll,
                        viewer.Member.DisplayName);
                }

                room.Wait.ResetForPolicySwitch();
            }

            MarkDirtyLocked(viewer.RoomId);
            return new PlayoutPriorityOutcome(
                RoomSettingResult.Changed,
                viewer.RoomId,
                new PlayoutPriorityChange(priority, viewer.Member.DisplayName),
                policyChange,
                waitUpdate,
                LiveStateIfLiveLocked(room));
        }
    }

    // Host đổi Quality Ceiling của Room trong trần của instance (#37, quality.md mục 1); có hiệu lực ngay và báo cả phòng.
    public QualityCeilingOutcome SetQualityCeiling(string connectionId, SetQualityCeilingRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || !viewer.Member.IsHost)
            {
                return new QualityCeilingOutcome(RoomSettingResult.NotHost);
            }

            var updated = rooms.UpdateRoomCeiling(
                viewer.RoomId,
                request.MaxHeight,
                request.MaxFps,
                request.ReservedUploadMbps);
            if (!updated.Succeeded || updated.Ceiling is null)
            {
                return new QualityCeilingOutcome(RoomSettingResult.Invalid, updated.ErrorMessage, viewer.RoomId);
            }

            if (updated.Ceiling == room.Ceiling)
            {
                return new QualityCeilingOutcome(RoomSettingResult.Unchanged, null, viewer.RoomId);
            }

            room.Ceiling = updated.Ceiling;
            telemetry.Record(
                viewer.RoomId,
                viewer.ViewerId,
                NowMs(),
                TelemetryKinds.QualityCeiling,
                new
                {
                    maxHeight = updated.Ceiling.MaxHeight,
                    maxFps = updated.Ceiling.MaxFps,
                    reservedUploadMbps = updated.Ceiling.ReservedUploadMbps,
                    changedBy = viewer.ViewerId,
                });
            MarkDirtyLocked(viewer.RoomId);
            return new QualityCeilingOutcome(
                RoomSettingResult.Changed,
                null,
                viewer.RoomId,
                new QualityCeilingChange(updated.Ceiling, viewer.Member.DisplayName));
        }
    }

    private WaitStep WaitForLaggingViewersLocked(string roomId, RoomState room, long nowMs)
    {
        var started = false;
        var updated = false;
        var fallen = new List<string>();
        foreach (var viewerId in _viewers.Values.Where(v => v.RoomId == roomId).Select(v => v.ViewerId))
        {
            if (room.States.GetValueOrDefault(viewerId) != ViewerStates.Lagging)
            {
                continue;
            }

            var step = room.Wait.Report(viewerId, ViewerStates.Lagging, nowMs, room.WaitTimeoutMs, room.Anchor.Playing);
            if (step.Kind == WaitStepKind.Started)
            {
                started = true;
            }
            else if (step.Kind == WaitStepKind.Updated)
            {
                updated = true;
            }

            if (step.FallenBack.Count > 0)
            {
                fallen.AddRange(step.FallenBack);
            }
        }

        if (started)
        {
            return new WaitStep(WaitStepKind.Started, null, fallen);
        }

        return updated || fallen.Count > 0 ? new WaitStep(WaitStepKind.Updated, null, fallen) : WaitStep.None;
    }

    // Trả Room có danh sách Viewer vừa đổi (Viewer đó thành mất kết nối) kèm đợt chờ nếu mất mạng giữa chừng
    // kích hoạt hoặc cập nhật Wait for All (sync-policy.md mục 16, 19).
    public LeaveOutcome? Leave(string connectionId)
    {
        lock (_gate)
        {
            if (!_viewers.Remove(connectionId, out var viewer))
            {
                return null;
            }

            var nowMs = NowMs();
            MarkTicketLocked(viewer, nowMs);
            telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.ViewerLeft, new { });
            RoomUpdate? update = null;
            HostGrace? hostGrace = null;
            if (_rooms.TryGetValue(viewer.RoomId, out var room))
            {
                room.LastOccupiedAtMs = nowMs;
                var remainingOnline = _viewers.Values.Count(v => string.Equals(v.RoomId, viewer.RoomId, StringComparison.Ordinal));
                if (remainingOnline == 0)
                {
                    // Room trống tự pause tại vị trí hiện tại (user-journey.md mục 16).
                    ApplyEmptyRoomPauseLocked(viewer.RoomId, room, nowMs);
                    if (viewer.Member.IsHost)
                    {
                        room.HostGraceDeadlineMs = nowMs + HostGraceRules.DefaultGraceMs;
                        telemetry.Record(
                            viewer.RoomId,
                            viewer.ViewerId,
                            nowMs,
                            TelemetryKinds.HostGraceStarted,
                            new { deadlineAtServerMs = room.HostGraceDeadlineMs });
                        hostGrace = new HostGrace(
                            true,
                            room.HostGraceDeadlineMs,
                            viewer.ViewerId,
                            viewer.Member.DisplayName);
                    }
                }
                else if (viewer.Member.IsHost)
                {
                    // Host thoát: phòng vẫn phát (sync-policy.md mục 17). Nếu đang Wait for All vì chính Host thì bỏ chờ.
                    if (room.Wait.Active && room.Wait.Waiting.Contains(viewer.ViewerId))
                    {
                        var step = room.Wait.Withdraw(viewer.ViewerId, nowMs);
                        update = ApplyWaitLocked(
                            viewer.RoomId, room, step, resume: true, PlaybackIssuers.WaitForAll, viewer.Member.DisplayName);
                    }

                    room.HostGraceDeadlineMs = nowMs + HostGraceRules.DefaultGraceMs;
                    telemetry.Record(
                        viewer.RoomId,
                        viewer.ViewerId,
                        nowMs,
                        TelemetryKinds.HostGraceStarted,
                        new { deadlineAtServerMs = room.HostGraceDeadlineMs });
                    hostGrace = new HostGrace(
                        true,
                        room.HostGraceDeadlineMs,
                        viewer.ViewerId,
                        viewer.Member.DisplayName);
                }
                else if (room.Wait.Active && room.Wait.Waiting.Contains(viewer.ViewerId))
                {
                    // Đang được chờ sẵn: giữ nguyên deadline, phát lại RoomWaitChanged để hiện (mất kết nối).
                    update = ApplyWaitLocked(
                        viewer.RoomId, room, new WaitStep(WaitStepKind.Updated, null, []), resume: true, PlaybackIssuers.WaitForAll, null);
                }
                else if (room.SyncPolicy == SyncPolicies.WaitForAll &&
                         room.States.GetValueOrDefault(viewer.ViewerId) is not (ViewerStates.Away or ViewerStates.Joining))
                {
                    // Mất mạng giữa chừng tính như stall trong cùng timeout (sync-policy.md mục 16).
                    var step = room.Wait.Report(viewer.ViewerId, ViewerStates.Lagging, nowMs, room.WaitTimeoutMs, room.Anchor.Playing);
                    update = ApplyWaitLocked(viewer.RoomId, room, step, resume: true, PlaybackIssuers.WaitForAll, null);
                }

                MarkDirtyLocked(viewer.RoomId);
            }

            return new LeaveOutcome(viewer.RoomId, update, viewer.Member.DisplayName, hostGrace);
        }
    }

    // Chuyển quyền Host cho một Viewer khác trong Room (user-journey.md mục 2).
    public TransferHostOutcome TransferHost(string connectionId, string targetViewerId)
    {
        if (string.IsNullOrWhiteSpace(targetViewerId))
        {
            return new TransferHostOutcome(TransferHostResult.TargetNotFound);
        }

        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || !viewer.Member.IsHost)
            {
                return new TransferHostOutcome(TransferHostResult.NotHost);
            }

            if (string.Equals(viewer.ViewerId, targetViewerId, StringComparison.Ordinal))
            {
                return new TransferHostOutcome(TransferHostResult.AlreadyHost, viewer.RoomId);
            }

            var oldEntry = room.Members.FirstOrDefault(kv => string.Equals(kv.Value.ViewerId, viewer.ViewerId, StringComparison.Ordinal));
            var targetEntry = room.Members.FirstOrDefault(kv => string.Equals(kv.Value.ViewerId, targetViewerId, StringComparison.Ordinal));
            if (oldEntry.Key is null || targetEntry.Key is null)
            {
                return new TransferHostOutcome(TransferHostResult.TargetNotFound, viewer.RoomId);
            }

            var nowMs = NowMs();
            var hadGrace = room.HostGraceDeadlineMs is not null;
            room.HostGraceDeadlineMs = null;
            var change = PromoteHostLocked(viewer.RoomId, room, oldEntry, targetEntry, oldEntry.Value.DisplayName, "manual", nowMs);
            var endedGrace = hadGrace
                ? new HostGrace(false, null, change.NewHostViewerId, change.NewHostDisplayName, HostGraceEndReasons.Transferred)
                : null;
            return new TransferHostOutcome(TransferHostResult.Transferred, viewer.RoomId, change, endedGrace);
        }
    }

    public ClaimHostOutcome ClaimHost(string connectionId, string callerKey, ClaimHostRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (FindViewer(connectionId) is null)
        {
            return new ClaimHostOutcome(new ClaimHostResponse(false, "not_in_room", "Bạn chưa vào Room."));
        }

        var auth = rooms.VerifyAdminAccess(callerKey, request.AdminPassword, request.AdminToken, request.RememberAdmin);
        if (!auth.Succeeded || auth.Error is not null)
        {
            var err = auth.Error!;
            return new ClaimHostOutcome(
                new ClaimHostResponse(false, err.Code, err.Message, err.RemainingAttempts, err.LockedUntilMs, err.RetryAfterMs));
        }

        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new ClaimHostOutcome(new ClaimHostResponse(false, "not_in_room", "Bạn chưa vào Room."));
            }

            var callerEntry = room.Members.FirstOrDefault(kv => string.Equals(kv.Value.ViewerId, viewer.ViewerId, StringComparison.Ordinal));
            if (callerEntry.Key is null)
            {
                return new ClaimHostOutcome(new ClaimHostResponse(false, "not_in_room", "Bạn chưa vào Room."));
            }

            var nowMs = NowMs();
            var hadGrace = room.HostGraceDeadlineMs is not null;
            room.HostGraceDeadlineMs = null;

            if (viewer.Member.IsHost)
            {
                var clearedGrace = hadGrace
                    ? new HostGrace(false, null, viewer.ViewerId, viewer.Member.DisplayName, HostGraceEndReasons.Claimed)
                    : null;
                return new ClaimHostOutcome(
                    new ClaimHostResponse(true, "already_host", "Bạn đang là Host.", AdminSession: auth.AdminSession),
                    viewer.RoomId,
                    EndedHostGrace: clearedGrace);
            }

            var currentHostEntry = room.Members.FirstOrDefault(kv => kv.Value.IsHost);
            var change = PromoteHostLocked(
                viewer.RoomId,
                room,
                currentHostEntry,
                callerEntry,
                callerEntry.Value.DisplayName,
                "adminReclaim",
                nowMs);
            var endedGrace = hadGrace
                ? new HostGrace(false, null, change.NewHostViewerId, change.NewHostDisplayName, HostGraceEndReasons.Claimed)
                : null;
            return new ClaimHostOutcome(
                new ClaimHostResponse(
                    true,
                    "ok",
                    "Đã lấy lại quyền Host.",
                    AdminSession: auth.AdminSession,
                    HostChange: change),
                viewer.RoomId,
                change,
                endedGrace);
        }
    }

    // Host mời một Viewer ra khỏi Room; không có danh sách cấm nên người đó vẫn vào lại được nếu link chưa đổi (user-journey.md mục 14).
    public KickViewerOutcome KickViewer(string connectionId, string targetViewerId)
    {
        if (string.IsNullOrWhiteSpace(targetViewerId))
        {
            return new KickViewerOutcome(KickViewerResult.TargetNotFound);
        }

        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || !viewer.Member.IsHost)
            {
                return new KickViewerOutcome(KickViewerResult.NotHost);
            }

            if (string.Equals(viewer.ViewerId, targetViewerId, StringComparison.Ordinal))
            {
                return new KickViewerOutcome(KickViewerResult.CannotKickSelf, viewer.RoomId);
            }

            var targetEntry = room.Members.FirstOrDefault(kv => string.Equals(kv.Value.ViewerId, targetViewerId, StringComparison.Ordinal));
            if (targetEntry.Key is null)
            {
                return new KickViewerOutcome(KickViewerResult.TargetNotFound, viewer.RoomId);
            }

            var nowMs = NowMs();
            var kickedConnections = _viewers
                .Where(kv => string.Equals(kv.Value.RoomId, viewer.RoomId, StringComparison.Ordinal) &&
                             string.Equals(kv.Value.ViewerId, targetViewerId, StringComparison.Ordinal))
                .Select(kv => kv.Key)
                .ToList();
            foreach (var connId in kickedConnections)
            {
                _viewers.Remove(connId);
            }

            RevokeViewerTicketsLocked(viewer.RoomId, targetViewerId);
            room.Members.Remove(targetEntry.Key);
            room.States.Remove(targetViewerId);
            room.Capabilities.Remove(targetViewerId);
            room.Qualities.Remove(targetViewerId);

            RoomUpdate? waitUpdate = null;
            if (room.Wait.Active && room.Wait.Waiting.Contains(targetViewerId))
            {
                var step = room.Wait.Withdraw(targetViewerId, nowMs);
                waitUpdate = ApplyWaitLocked(
                    viewer.RoomId,
                    room,
                    step,
                    resume: true,
                    PlaybackIssuers.WaitForAll,
                    viewer.Member.DisplayName);
            }

            var breakCleared = string.Equals(room.Break.RequesterViewerId, targetViewerId, StringComparison.Ordinal);
            room.Break.RemoveViewer(targetViewerId);
            var updatedBreak = breakCleared ? BreakViewLocked(room, BreakEndReasons.Cancelled, viewer.Member.DisplayName) : null;

            telemetry.Record(
                viewer.RoomId,
                viewer.ViewerId,
                nowMs,
                TelemetryKinds.ViewerKicked,
                new { targetViewerId, targetDisplayName = targetEntry.Value.DisplayName });
            MarkDirtyLocked(viewer.RoomId);

            return new KickViewerOutcome(
                KickViewerResult.Kicked,
                viewer.RoomId,
                kickedConnections,
                viewer.Member.DisplayName,
                targetEntry.Value.DisplayName,
                waitUpdate,
                updatedBreak,
                CapabilitiesViewLocked(room));
        }
    }

    // Kiểm tra các Room có Host hết hạn grace -> tự chuyển quyền Host cho Viewer online ở trong Room lâu nhất (sync-policy.md mục 17).
    public IReadOnlyList<HostGraceExpirationOutcome> ExpireHostGraces()
    {
        var outcomes = new List<HostGraceExpirationOutcome>();
        lock (_gate)
        {
            var nowMs = NowMs();
            foreach (var (roomId, room) in _rooms)
            {
                if (ExpireHostGraceLocked(roomId, room, nowMs) is { } expired)
                {
                    outcomes.Add(expired);
                }
            }
        }

        return outcomes;
    }

    private HostGraceExpirationOutcome? ExpireHostGraceLocked(string roomId, RoomState room, long nowMs)
    {
        if (room.HostGraceDeadlineMs is not { } deadline || nowMs < deadline)
        {
            return null;
        }

        room.HostGraceDeadlineMs = null;
        var currentHostEntry = room.Members.FirstOrDefault(kv => kv.Value.IsHost);
        var onlineIds = _viewers.Values
            .Where(v => string.Equals(v.RoomId, roomId, StringComparison.Ordinal))
            .Select(v => v.ViewerId)
            .ToHashSet(StringComparer.Ordinal);
        var nextHostEntry = room.Members
            .Where(kv => !kv.Value.IsHost && onlineIds.Contains(kv.Value.ViewerId))
            .OrderBy(kv => kv.Value.JoinedAtMs)
            .ThenBy(kv => kv.Value.JoinSeq)
            .ThenBy(kv => kv.Value.ViewerId, StringComparer.Ordinal)
            .FirstOrDefault();

        if (nextHostEntry.Key is null)
        {
            telemetry.Record(
                roomId,
                currentHostEntry.Key is not null ? currentHostEntry.Value.ViewerId : null,
                nowMs,
                TelemetryKinds.HostGraceCancelled,
                new { endReason = HostGraceEndReasons.Expired, transferred = false });
            return null;
        }

        var previousHostName = currentHostEntry.Key is not null ? currentHostEntry.Value.DisplayName : "Host";
        var change = PromoteHostLocked(
            roomId,
            room,
            currentHostEntry,
            nextHostEntry,
            previousHostName,
            "graceExpired",
            nowMs);
        var endedGrace = new HostGrace(
            false,
            null,
            change.NewHostViewerId,
            change.NewHostDisplayName,
            HostGraceEndReasons.Expired);
        return new HostGraceExpirationOutcome(roomId, change, endedGrace);
    }

    private HostChange PromoteHostLocked(
        string roomId,
        RoomState room,
        KeyValuePair<string, RoomMember> previousHostEntry,
        KeyValuePair<string, RoomMember> targetEntry,
        string changedBy,
        string reason,
        long nowMs)
    {
        RoomMember? updatedOld = null;
        if (previousHostEntry.Key is { } previousKey &&
            !string.Equals(previousKey, targetEntry.Key, StringComparison.Ordinal))
        {
            updatedOld = previousHostEntry.Value with { IsHost = false };
            room.Members[previousKey] = updatedOld;
            if (room.Capabilities.TryGetValue(updatedOld.ViewerId, out var oldCap))
            {
                room.Capabilities[updatedOld.ViewerId] = oldCap with { IsHost = false };
            }
        }

        var updatedTarget = targetEntry.Value with { IsHost = true };
        room.Members[targetEntry.Key] = updatedTarget;

        foreach (var conn in _viewers.Values.Where(v => string.Equals(v.RoomId, roomId, StringComparison.Ordinal)))
        {
            if (updatedOld is not null && string.Equals(conn.ViewerId, updatedOld.ViewerId, StringComparison.Ordinal))
            {
                conn.Member = updatedOld;
            }
            else if (string.Equals(conn.ViewerId, updatedTarget.ViewerId, StringComparison.Ordinal))
            {
                conn.Member = updatedTarget;
            }
        }

        if (room.Capabilities.TryGetValue(updatedTarget.ViewerId, out var targetCap))
        {
            room.Capabilities[updatedTarget.ViewerId] = targetCap with { IsHost = true };
        }

        rooms.TransferRoomHost(roomId, updatedTarget.ViewerId, updatedTarget.DisplayName, targetEntry.Key);
        MarkDirtyLocked(roomId);
        telemetry.Record(
            roomId,
            updatedTarget.ViewerId,
            nowMs,
            TelemetryKinds.HostChanged,
            new
            {
                fromViewerId = updatedOld?.ViewerId,
                toViewerId = updatedTarget.ViewerId,
                reason,
            });

        return new HostChange(
            updatedTarget.ViewerId,
            updatedTarget.DisplayName,
            changedBy,
            reason);
    }

    public BreakActionOutcome RequestBreak(string connectionId, string? note)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new BreakActionOutcome(false, Allowed: false, ErrorMessage: "Bạn chưa vào Room.");
            }

            var nowMs = NowMs();
            room.Break.ExpireCountdown(nowMs);
            if (!room.Break.Start(viewer.ViewerId, note, nowMs))
            {
                return new BreakActionOutcome(
                    false,
                    Allowed: true,
                    RoomId: viewer.RoomId,
                    ErrorMessage: "Đang có một Break Request khác đang chờ.");
            }

            telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakRequested, new { detail = room.Break.Note });
            var breakView = BreakViewLocked(room);
            telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakStateChanged, breakView);
            return new BreakActionOutcome(
                true,
                RoomId: viewer.RoomId,
                BreakState: breakView,
                Notice: new RoomNotice(RoomNoticeKinds.BreakRequested, viewer.Member.DisplayName, null, room.Break.Note, nowMs, IsMajor: true));
        }
    }

    public BreakActionOutcome AcknowledgeBreak(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new BreakActionOutcome(false, Allowed: false);
            }

            var nowMs = NowMs();
            room.Break.ExpireCountdown(nowMs);
            if (!room.Break.Acknowledge(viewer.ViewerId))
            {
                return new BreakActionOutcome(false, RoomId: viewer.RoomId);
            }

            var breakView = BreakViewLocked(room);
            telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakStateChanged, breakView);
            return new BreakActionOutcome(true, RoomId: viewer.RoomId, BreakState: breakView);
        }
    }

    public BreakActionOutcome StepAwayFromBreak(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new BreakActionOutcome(false, Allowed: false);
            }

            var nowMs = NowMs();
            room.Break.ExpireCountdown(nowMs);
            var wasPausedWaitingForCaller = room.Break.Phase == BreakPhases.PausedWaiting &&
                                            string.Equals(room.Break.RequesterViewerId, viewer.ViewerId, StringComparison.Ordinal);
            var wasActiveForCaller = room.Break.Active &&
                                     string.Equals(room.Break.RequesterViewerId, viewer.ViewerId, StringComparison.Ordinal);
            var mediaPosMs = Playhead.PositionAt(room.Anchor, nowMs);

            room.Break.RecordStepAway(viewer.ViewerId, mediaPosMs, nowMs);
            room.States[viewer.ViewerId] = ViewerStates.Away;

            RoomUpdate? waitUpdate = null;
            if (room.Wait.Active && room.Wait.Waiting.Contains(viewer.ViewerId))
            {
                var step = room.Wait.Withdraw(viewer.ViewerId, nowMs);
                waitUpdate = ApplyWaitLocked(viewer.RoomId, room, step, resume: true, PlaybackIssuers.WaitForAll, viewer.Member.DisplayName);
            }

            var update = waitUpdate;
            if (wasPausedWaitingForCaller && !room.Anchor.Playing && !room.Wait.Active)
            {
                update = Command(viewer, room, PlaybackCommandKind.Play, Playhead.Play, null);
            }

            RoomBreakState? breakView = null;
            if (wasActiveForCaller)
            {
                breakView = BreakViewLocked(room, BreakEndReasons.SteppedAway, viewer.Member.DisplayName);
                telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakStateChanged, breakView);
            }

            return new BreakActionOutcome(
                true,
                RoomId: viewer.RoomId,
                BreakState: breakView,
                Update: update,
                Notice: new RoomNotice(RoomNoticeKinds.BreakSteppedAway, viewer.Member.DisplayName, null, null, nowMs, IsMajor: false),
                ViewersChanged: true);
        }
    }

    public ReturnFromBreakOutcome ReturnFromBreak(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new ReturnFromBreakOutcome(new ReturnFromBreakResult(false, "none", Message: "Bạn chưa vào Room."));
            }

            var nowMs = NowMs();
            room.Break.ExpireCountdown(nowMs);

            var currentMediaPos = Playhead.PositionAt(room.Anchor, nowMs);
            if (room.Break.CompleteReturnFromAway(viewer.ViewerId, currentMediaPos) is { } missedMs)
            {
                room.States[viewer.ViewerId] = ViewerStates.Joining;
                telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakStateChanged, new { mode = "awayReturn", missedMs });
                var notice = new RoomNotice(
                    RoomNoticeKinds.BreakReturned,
                    viewer.Member.DisplayName,
                    null,
                    missedMs.ToString(CultureInfo.InvariantCulture),
                    nowMs,
                    IsMajor: false);
                return new ReturnFromBreakOutcome(
                    new ReturnFromBreakResult(true, "awayReturn", MissedMs: missedMs),
                    viewer.RoomId,
                    Notice: notice,
                    ViewersChanged: true);
            }

            if (!room.Break.Active || !string.Equals(room.Break.RequesterViewerId, viewer.ViewerId, StringComparison.Ordinal))
            {
                return new ReturnFromBreakOutcome(
                    new ReturnFromBreakResult(false, "none", Message: "Không có Break Request nào đang chờ bạn."),
                    viewer.RoomId);
            }

            if (room.Break.Phase == BreakPhases.PausedWaiting)
            {
                var command = IssueLocked(
                    viewer.RoomId,
                    room,
                    viewer.ViewerId,
                    PlaybackCommandKind.Play,
                    Playhead.Play,
                    minLeadMs: BreakRequestRules.ResumeCountdownMs);
                if (command is null)
                {
                    room.Break.Clear();
                    return new ReturnFromBreakOutcome(
                        new ReturnFromBreakResult(true, "endedEarly"),
                        viewer.RoomId,
                        BreakViewLocked(room, BreakEndReasons.Returned, viewer.Member.DisplayName));
                }

                room.Break.BeginCountdown(command.Anchor.AtServerMs);
                var breakView = BreakViewLocked(room);
                telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakStateChanged, breakView);
                return new ReturnFromBreakOutcome(
                    new ReturnFromBreakResult(true, "countdown", ResumeAtServerMs: command.Anchor.AtServerMs),
                    viewer.RoomId,
                    breakView,
                    new RoomUpdate(viewer.RoomId, command, null, LiveStateIfLiveLocked(room)),
                    new RoomNotice(RoomNoticeKinds.BreakReturned, viewer.Member.DisplayName, null, "countdown", nowMs, IsMajor: true));
            }

            if (room.Break.Phase == BreakPhases.Resuming)
            {
                return new ReturnFromBreakOutcome(
                    new ReturnFromBreakResult(true, "countdown", ResumeAtServerMs: room.Break.ResumeAtMs),
                    viewer.RoomId);
            }

            room.Break.Clear();
            var endedEarly = BreakViewLocked(room, BreakEndReasons.Returned, viewer.Member.DisplayName);
            telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakStateChanged, endedEarly);
            return new ReturnFromBreakOutcome(
                new ReturnFromBreakResult(true, "endedEarly"),
                viewer.RoomId,
                endedEarly,
                Notice: new RoomNotice(RoomNoticeKinds.BreakReturned, viewer.Member.DisplayName, null, "early", nowMs, IsMajor: false));
        }
    }

    public BreakActionOutcome CancelBreak(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new BreakActionOutcome(false, Allowed: false);
            }

            var nowMs = NowMs();
            room.Break.ExpireCountdown(nowMs);
            if (!room.Break.Active)
            {
                return new BreakActionOutcome(false, RoomId: viewer.RoomId);
            }

            var isRequester = string.Equals(viewer.ViewerId, room.Break.RequesterViewerId, StringComparison.Ordinal);
            if (!BreakRequestRules.CanRunEarlyOrCancel(room.PlaybackControl, viewer.Member.IsHost, isRequester, allowRequester: true))
            {
                return new BreakActionOutcome(false, Allowed: false, RoomId: viewer.RoomId);
            }

            RoomUpdate? update = null;
            if (room.Break.Phase == BreakPhases.Resuming)
            {
                update = Command(viewer, room, PlaybackCommandKind.Pause, Playhead.Pause, null);
            }

            room.Break.Clear();
            var breakView = BreakViewLocked(room, BreakEndReasons.Cancelled, viewer.Member.DisplayName);
            telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakStateChanged, breakView);
            return new BreakActionOutcome(
                true,
                RoomId: viewer.RoomId,
                BreakState: breakView,
                Update: update,
                Notice: new RoomNotice(RoomNoticeKinds.BreakCancelled, viewer.Member.DisplayName, null, null, nowMs, IsMajor: true));
        }
    }

    public IReadOnlyList<BreakCountdownExpirationOutcome> ExpireBreakCountdowns()
    {
        var outcomes = new List<BreakCountdownExpirationOutcome>();
        lock (_gate)
        {
            var nowMs = NowMs();
            foreach (var (roomId, room) in _rooms)
            {
                if (room.Break.ExpireCountdown(nowMs))
                {
                    var view = BreakViewLocked(room, BreakEndReasons.Resumed, null);
                    telemetry.Record(roomId, null, nowMs, TelemetryKinds.BreakStateChanged, view);
                    outcomes.Add(new BreakCountdownExpirationOutcome(roomId, view));
                }
            }
        }

        return outcomes;
    }

    public RoomNoticeOutcome? CreateNotice(string connectionId, string kind, string? detail, bool isMajor)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out _))
            {
                return null;
            }

            var nowMs = NowMs();
            var trimmedDetail = string.IsNullOrWhiteSpace(detail) ? null : detail.Trim();
            var telemetryKind = kind switch
            {
                RoomNoticeKinds.BreakRequested => TelemetryKinds.BreakRequested,
                RoomNoticeKinds.ViewerSkipped => TelemetryKinds.ViewerSkipped,
                RoomNoticeKinds.ServerDegraded => TelemetryKinds.ServerDegraded,
                _ => kind,
            };
            telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, telemetryKind, new { detail = trimmedDetail });
            return new RoomNoticeOutcome(
                viewer.RoomId,
                new RoomNotice(kind, viewer.Member.DisplayName, null, trimmedDetail, nowMs, isMajor));
        }
    }

    public IReadOnlyList<RoomViewer> Viewers(string roomId)
    {
        lock (_gate)
        {
            if (!_rooms.TryGetValue(roomId, out var room))
            {
                return [];
            }

            var online = _viewers.Values.Where(v => v.RoomId == roomId).Select(v => v.Member).ToHashSet();
            return room.Members.Values
                .Select(m => new RoomViewer(
                    m.ViewerId,
                    m.DisplayName,
                    m.IsHost,
                    room.States.GetValueOrDefault(m.ViewerId, ViewerStates.Joining),
                    online.Contains(m),
                    room.Qualities.GetValueOrDefault(m.ViewerId),
                    room.SyncPolicy == SyncPolicies.WaitForAll && room.Wait.IsFallenBack(m.ViewerId)))
                .ToList();
        }
    }

    public void ReportFrameTimings(string connectionId, IReadOnlyList<FrameTiming> batch)
    {
        if (FindViewer(connectionId) is { } viewer)
        {
            telemetry.AddFrameTimings(viewer.RoomId, viewer.ViewerId, batch);
        }
    }

    public ViewerEventOutcome ReportViewerEvent(string connectionId, ViewerEventReport report)
    {
        ArgumentNullException.ThrowIfNull(report);
        if (FindViewer(connectionId) is not { } viewer || !ViewerEvents.IsValid(report))
        {
            return new ViewerEventOutcome(false, null);
        }

        object payload = report.Kind == ViewerEventKinds.StateChanged
            ? new { state = report.State }
            : new
            {
                variantId = report.VariantId,
                reason = report.Reason,
                degradedFrom = report.DegradedFrom,
                detail = report.Detail,
            };
        telemetry.Record(viewer.RoomId, viewer.ViewerId, report.AtServerMs, report.Kind, payload);

        lock (_gate)
        {
            if (!_rooms.TryGetValue(viewer.RoomId, out var room))
            {
                return new ViewerEventOutcome(true, null);
            }

            if (report.Kind == ViewerEventKinds.VariantChanged)
            {
                var nextQuality = new ViewerQuality(
                    Label: report.VariantId!.Trim(),
                    Reason: report.Reason,
                    Degraded: string.Equals(report.Reason, "degrade", StringComparison.Ordinal) ||
                              !string.IsNullOrWhiteSpace(report.DegradedFrom),
                    DegradedFrom: string.IsNullOrWhiteSpace(report.DegradedFrom) ? null : report.DegradedFrom.Trim(),
                    Detail: string.IsNullOrWhiteSpace(report.Detail) ? null : report.Detail.Trim());
                room.Wait.ReportQuality(
                    viewer.ViewerId, nextQuality is { Reason: "degrade", DegradedFrom: not null }, NowMs());
                if (Equals(room.Qualities.GetValueOrDefault(viewer.ViewerId), nextQuality))
                {
                    return new ViewerEventOutcome(true, null);
                }

                room.Qualities[viewer.ViewerId] = nextQuality;
                return new ViewerEventOutcome(true, viewer.RoomId);
            }

            var nextState = room.Break.IsSteppedAway(viewer.ViewerId) ? ViewerStates.Away : report.State!;
            if (room.States.GetValueOrDefault(viewer.ViewerId) == nextState)
            {
                return new ViewerEventOutcome(true, null);
            }

            room.States[viewer.ViewerId] = nextState;
            RoomUpdate? update = null;
            if (room.SyncPolicy == SyncPolicies.WaitForAll)
            {
                var step = room.Wait.Report(viewer.ViewerId, nextState, NowMs(), room.WaitTimeoutMs, room.Anchor.Playing);
                update = ApplyWaitLocked(viewer.RoomId, room, step, resume: true, PlaybackIssuers.WaitForAll, null);
            }

            return new ViewerEventOutcome(true, viewer.RoomId, update);
        }
    }

    // Bỏ chờ cho cả phòng (sync-policy.md mục 8): theo Playback Control.
    public WaitActionOutcome ForceRun(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new WaitActionOutcome(WaitActionResult.NotAllowed, null);
            }

            return ForceRunLocked(viewer, room);
        }
    }

    // Tự rút khỏi đợt chờ cho chính mình: ai cũng được, ở mọi chế độ Playback Control.
    public WaitActionOutcome WithdrawFromWait(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room))
            {
                return new WaitActionOutcome(WaitActionResult.NotAllowed, null);
            }

            var step = room.Wait.Withdraw(viewer.ViewerId, NowMs());
            return step.Kind == WaitStepKind.None
                ? new WaitActionOutcome(WaitActionResult.NotWaiting, null)
                : new WaitActionOutcome(
                    WaitActionResult.Done,
                    ApplyWaitLocked(viewer.RoomId, room, step, resume: true, PlaybackIssuers.WaitForAll, viewer.Member.DisplayName));
        }
    }

    // Host chỉnh timeout giữa chừng (sync-policy.md mục 6); áp dụng ngay cho đợt đang chờ.
    public WaitTimeoutOutcome SetWaitTimeout(string connectionId, long timeoutMs)
    {
        if (!WaitForAllRules.IsValidTimeout(timeoutMs))
        {
            return new WaitTimeoutOutcome(WaitTimeoutResult.Invalid, null, null);
        }

        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || !viewer.Member.IsHost)
            {
                return new WaitTimeoutOutcome(WaitTimeoutResult.NotHost, null, null);
            }

            room.WaitTimeoutMs = timeoutMs;
            room.Wait.SetTimeout(timeoutMs);
            RoomUpdate? update = null;
            if (room.Wait.Active)
            {
                var expired = room.Wait.Expire(NowMs());
                var step = expired.Kind != WaitStepKind.None ? expired : new WaitStep(WaitStepKind.Updated, null, []);
                update = ApplyWaitLocked(viewer.RoomId, room, step, resume: true, PlaybackIssuers.WaitForAll, null);
            }

            MarkDirtyLocked(viewer.RoomId);
            return new WaitTimeoutOutcome(
                WaitTimeoutResult.Changed, viewer.RoomId, new WaitTimeoutChange(timeoutMs, viewer.Member.DisplayName), update);
        }
    }

    // Gọi theo nhịp từ WaitForAllWorker: đợt chờ nào hết hạn thì những người còn được chờ rơi về Degrade then Skip.
    public IReadOnlyList<RoomUpdate> ExpireWaits()
    {
        var updates = new List<RoomUpdate>();
        lock (_gate)
        {
            foreach (var (roomId, room) in _rooms)
            {
                var update = ApplyWaitLocked(
                    roomId, room, room.Wait.Expire(NowMs()), resume: true, PlaybackIssuers.WaitForAll, null);
                if (update is not null)
                {
                    updates.Add(update);
                }
            }
        }

        return updates;
    }

    public void ReportClock(string connectionId, ClockReport report)
    {
        ArgumentNullException.ThrowIfNull(report);
        ViewerConnection? viewer;
        lock (_gate)
        {
            if (_viewers.TryGetValue(connectionId, out viewer))
            {
                viewer.MaxRttMs = Math.Max(0, report.MaxRttMs);
            }
        }

        if (viewer is null)
        {
            return;
        }

        telemetry.Record(
            viewer.RoomId,
            viewer.ViewerId,
            NowMs(),
            TelemetryKinds.Clock,
            new { report.OffsetMs, report.RttMs, report.MaxRttMs, report.SampleCount });

        var errorBoundMs = ClockQuality.ErrorBoundMs(report.RttMs);
        if (ClockQuality.IsWithinBudget(report.RttMs))
        {
            LogClock(viewer.RoomId, viewer.ViewerId, report.OffsetMs, errorBoundMs, report.RttMs, report.MaxRttMs, report.SampleCount);
        }
        else
        {
            LogClockOverBudget(viewer.RoomId, viewer.ViewerId, report.OffsetMs, errorBoundMs, report.RttMs, report.MaxRttMs, report.SampleCount);
        }
    }

    // Play lúc phòng đang chờ là bỏ chờ, cùng quyền với nút "Chạy luôn". Mọi lệnh Play/Pause/Seek theo Playback Control.
    public PlaybackActionOutcome Play(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) ||
                !WaitForAllRules.CanControlPlayback(room.PlaybackControl, viewer.Member.IsHost))
            {
                return new PlaybackActionOutcome(false, null);
            }

            var nowMs = NowMs();
            room.Break.ExpireCountdown(nowMs);
            if (room.MediaEnded)
            {
                return new PlaybackActionOutcome(true, null);
            }

            if (room.Wait.Active)
            {
                return new PlaybackActionOutcome(true, ForceRunLocked(viewer, room).Update);
            }

            if (room.Break.Phase is BreakPhases.PausedWaiting or BreakPhases.Resuming)
            {
                var wasResuming = room.Break.Phase == BreakPhases.Resuming;
                room.Break.Clear();
                var breakView = BreakViewLocked(room, BreakEndReasons.ResumedEarly, viewer.Member.DisplayName);
                var notice = new RoomNotice(RoomNoticeKinds.BreakResumedEarly, viewer.Member.DisplayName, null, null, nowMs, IsMajor: true);
                var cmd = wasResuming
                    ? IssueLocked(
                        viewer.RoomId,
                        room,
                        viewer.ViewerId,
                        PlaybackCommandKind.Seek,
                        (anchor, atMs) => new Anchor(anchor.PositionMs, atMs, Playing: true),
                        bypassFloor: true)
                    : IssueLocked(viewer.RoomId, room, viewer.ViewerId, PlaybackCommandKind.Play, Playhead.Play);
                return new PlaybackActionOutcome(
                    true,
                    cmd is null ? null : new RoomUpdate(viewer.RoomId, cmd, null, LiveStateIfLiveLocked(room)),
                    breakView,
                    notice);
            }

            return new PlaybackActionOutcome(
                true,
                Command(viewer, room, PlaybackCommandKind.Play, (anchor, atMs) => Playhead.Play(anchor, atMs), null));
        }
    }

    // Pause lúc phòng đang chờ: đợt chờ kết thúc, phòng giữ dừng theo ý người bấm.
    public PlaybackActionOutcome Pause(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) ||
                !WaitForAllRules.CanControlPlayback(room.PlaybackControl, viewer.Member.IsHost))
            {
                return new PlaybackActionOutcome(false, null);
            }

            var nowMs = NowMs();
            room.Break.ExpireCountdown(nowMs);
            var wait = room.Wait.Active
                ? ApplyWaitLocked(viewer.RoomId, room, room.Wait.End(WaitEndReason.Cancelled, nowMs), resume: false, viewer.ViewerId, viewer.Member.DisplayName)
                : null;
            var update = Command(viewer, room, PlaybackCommandKind.Pause, (anchor, atMs) => Playhead.Pause(anchor, atMs), wait?.Wait);
            RoomBreakState? breakView = null;
            if (update?.Command is { } pauseCommand && room.Break.OnRoomPaused(pauseCommand.Anchor.AtServerMs))
            {
                breakView = BreakViewLocked(room);
                telemetry.Record(viewer.RoomId, viewer.ViewerId, nowMs, TelemetryKinds.BreakStateChanged, breakView);
            }

            return new PlaybackActionOutcome(true, update, breakView);
        }
    }

    // Seek xoá trạng thái Lagging, mọi người cùng nhảy (sync-policy.md mục 15). Lúc phòng đang chờ thì đợt chờ kết thúc và
    // phòng phát tiếp từ vị trí mới: dừng là của đợt chờ, không phải của ai bấm.
    public PlaybackActionOutcome Seek(string connectionId, long positionMs)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) ||
                !WaitForAllRules.CanControlPlayback(room.PlaybackControl, viewer.Member.IsHost))
            {
                return new PlaybackActionOutcome(false, null);
            }

            var durationMs = room.SourceSpec.Media?.DurationMs;
            var targetPos = durationMs is { } dur && dur > 0
                ? Math.Clamp(positionMs, 0L, dur)
                : Math.Max(0L, positionMs);
            var wasMediaEnded = room.MediaEnded;
            MediaEndedState? clearedEnd = null;
            if (room.MediaEnded && (durationMs is null || durationMs <= 0 || targetPos < durationMs.Value))
            {
                room.MediaEnded = false;
                MarkDirtyLocked(viewer.RoomId);
            }

            var resume = room.Wait.Active;
            var wait = resume
                ? ApplyWaitLocked(viewer.RoomId, room, room.Wait.End(WaitEndReason.Cancelled, NowMs()), resume: false, viewer.ViewerId, viewer.Member.DisplayName)
                : null;
            var update = Command(
                viewer,
                room,
                PlaybackCommandKind.Seek,
                (anchor, atMs) => Playhead.Seek(resume ? anchor with { Playing = true } : anchor, atMs, targetPos),
                wait?.Wait);
            if (wasMediaEnded && !room.MediaEnded && update?.Command is { } seekCmd)
            {
                clearedEnd = new MediaEndedState(Ended: false, seekCmd.Anchor.PositionMs, seekCmd.Anchor, seekCmd.Seq);
            }

            return new PlaybackActionOutcome(true, update, MediaEnded: clearedEnd);
        }
    }

    private RoomUpdate? Command(ViewerConnection viewer, RoomState room, string kind, Func<Anchor, long, Anchor?> next, RoomWait? wait)
    {
        var command = IssueLocked(viewer.RoomId, room, viewer.ViewerId, kind, next);
        var live = command is null ? null : LiveStateIfLiveLocked(room);
        return command is null && wait is null ? null : new RoomUpdate(viewer.RoomId, command, wait, live);
    }

    private WaitActionOutcome ForceRunLocked(ViewerConnection viewer, RoomState room)
    {
        if (!room.Wait.Active)
        {
            return new WaitActionOutcome(WaitActionResult.NotWaiting, null);
        }

        if (!WaitForAllRules.CanForceRun(room.PlaybackControl, viewer.Member.IsHost))
        {
            return new WaitActionOutcome(WaitActionResult.NotAllowed, null);
        }

        var step = room.Wait.End(WaitEndReason.Forced, NowMs());
        return new WaitActionOutcome(
            WaitActionResult.Done,
            ApplyWaitLocked(viewer.RoomId, room, step, resume: true, viewer.ViewerId, viewer.Member.DisplayName));
    }

    // Đợt chờ mở thì cả phòng dừng bằng lệnh hẹn giờ như mọi lệnh; hết đợt thì chạy lại (trừ khi lệnh khác thay chỗ).
    private RoomUpdate? ApplyWaitLocked(string roomId, RoomState room, WaitStep step, bool resume, string issuerId, string? endedBy)
    {
        if (step.Kind == WaitStepKind.None)
        {
            return null;
        }

        PlaybackCommand? command = step.Kind switch
        {
            WaitStepKind.Started => IssueLocked(roomId, room, PlaybackIssuers.WaitForAll, PlaybackCommandKind.Pause, Playhead.Pause),
            WaitStepKind.Ended when resume => IssueLocked(roomId, room, issuerId, PlaybackCommandKind.Play, Playhead.Play),
            _ => null,
        };
        var view = WaitViewLocked(roomId, room, step, endedBy);
        if (step.Kind != WaitStepKind.Updated || step.FallenBack.Count > 0)
        {
            telemetry.Record(roomId, null, NowMs(), TelemetryKinds.Wait, view);
        }

        return new RoomUpdate(roomId, command, view, command is null ? null : LiveStateIfLiveLocked(room));
    }

    private static RoomLiveState LiveStateViewLocked(RoomState room) =>
        room.LiveDelay.ToView(RoomSourcePolicy.IsLive(room.SourceSpec.Source), room.Anchor.Playing);

    private static RoomLiveState? LiveStateIfLiveLocked(RoomState room) =>
        RoomSourcePolicy.IsLive(room.SourceSpec.Source) ? LiveStateViewLocked(room) : null;

    private static List<ViewerCapabilitySnapshot> CapabilitiesViewLocked(RoomState room) =>
        room.Members.Values
            .Select(m => room.Capabilities.GetValueOrDefault(m.ViewerId))
            .Where(c => c is not null)
            .Select(c => c!)
            .ToList();

    private RoomWait WaitViewLocked(string roomId, RoomState room, WaitStep step, string? endedBy)
    {
        var online = _viewers.Values.Where(v => v.RoomId == roomId).Select(v => v.ViewerId).ToHashSet(StringComparer.Ordinal);
        var names = room.Members.Values.ToDictionary(m => m.ViewerId, m => m.DisplayName, StringComparer.Ordinal);
        var waiting = room.Wait.Waiting
            .Select(id => new WaitedViewer(id, names.GetValueOrDefault(id, "Viewer"), online.Contains(id)))
            .ToList();
        return new RoomWait(
            room.Wait.Active,
            room.Wait.DeadlineMs,
            waiting,
            step.EndReason is { } reason ? EndReasonName(reason) : null,
            step.Kind == WaitStepKind.Ended ? endedBy : null,
            step.FallenBack);
    }

    private static string EndReasonName(WaitEndReason reason) => reason switch
    {
        WaitEndReason.Ready => WaitEndReasons.Ready,
        WaitEndReason.Timeout => WaitEndReasons.Timeout,
        WaitEndReason.Forced => WaitEndReasons.Forced,
        WaitEndReason.Withdrawn => WaitEndReasons.Withdrawn,
        _ => WaitEndReasons.Cancelled,
    };

    private static RoomBreakState BreakViewLocked(RoomState room, string? endReason = null, string? endedBy = null)
    {
        var names = room.Members.Values.ToDictionary(m => m.ViewerId, m => m.DisplayName, StringComparer.Ordinal);
        var willing = room.Break.WillingViewerIds
            .Select(id => new BreakAcknowledgeViewer(id, names.GetValueOrDefault(id, "Viewer")))
            .ToList();
        return new RoomBreakState(
            room.Break.Active,
            room.Break.Phase,
            room.Break.RequesterViewerId,
            room.Break.RequesterViewerId is { } reqId ? names.GetValueOrDefault(reqId, "Viewer") : null,
            room.Break.Note,
            willing,
            room.Break.RequestedAtMs,
            room.Break.PausedAtMs,
            room.Break.ResumeAtMs,
            endReason,
            endedBy);
    }

    private PlaybackCommand? IssueLocked(
        string roomId,
        RoomState room,
        string issuerId,
        string kind,
        Func<Anchor, long, Anchor?> next,
        long? minLeadMs = null,
        bool bypassFloor = false)
    {
        var leadMs = Math.Max(
            CommandLead.LeadMs(_viewers.Values.Where(v => v.RoomId == roomId && v.MaxRttMs is not null).Select(v => v.MaxRttMs!.Value)),
            minLeadMs ?? 0);
        // Lệnh trước còn chưa tới mốc thì lệnh mới không được hẹn sớm hơn nó (trừ khi cố ý huỷ đếm ngược Play).
        var targetAt = NowMs() + leadMs;
        var atMs = bypassFloor ? targetAt : Math.Max(targetAt, room.Anchor.AtServerMs);
        var anchor = next(room.Anchor, atMs);
        if (anchor is null)
        {
            return null;
        }

        room.Anchor = anchor;
        if (RoomSourcePolicy.IsLive(room.SourceSpec.Source))
        {
            if (anchor.Playing)
            {
                room.LiveDelay.OnResumed(anchor.AtServerMs);
            }
            else
            {
                room.LiveDelay.OnPaused(anchor.AtServerMs);
            }
        }

        room.Seq++;
        NotifyMediaChanged();
        MarkDirtyLocked(roomId);
        var command = new PlaybackCommand(kind, anchor, issuerId, room.Seq, leadMs);
        telemetry.Record(roomId, issuerId == PlaybackIssuers.WaitForAll ? null : issuerId, anchor.AtServerMs, TelemetryKinds.Command, command);
        return command;
    }

    private bool TryGetLocked(string connectionId, out ViewerConnection viewer, out RoomState room)
    {
        room = null!;
        return _viewers.TryGetValue(connectionId, out viewer!) && _rooms.TryGetValue(viewer.RoomId, out room!);
    }

    private ViewerConnection? FindViewer(string connectionId)
    {
        lock (_gate)
        {
            return _viewers.GetValueOrDefault(connectionId);
        }
    }

    private long NowMs() => clock.GetUtcNow().ToUnixTimeMilliseconds();

    private const string ClockMessage =
        "Clock Room {RoomId} Viewer {ViewerId}: offset {OffsetMs:F1} ms, sai số ≤ ±{ErrorBoundMs:F1} ms (RTT {RttMs:F1} ms), RTT lớn nhất {MaxRttMs:F1} ms, {SampleCount} mẫu";

    [LoggerMessage(Level = LogLevel.Information, Message = ClockMessage)]
    private partial void LogClock(
        string roomId, string viewerId, double offsetMs, double errorBoundMs, double rttMs, double maxRttMs, int sampleCount);

    [LoggerMessage(Level = LogLevel.Warning, Message = ClockMessage + " (vượt ngưỡng)")]
    private partial void LogClockOverBudget(
        string roomId, string viewerId, double offsetMs, double errorBoundMs, double rttMs, double maxRttMs, int sampleCount);
}
