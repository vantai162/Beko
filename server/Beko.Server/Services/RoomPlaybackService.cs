using System.Security.Cryptography;
using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Services;

public sealed record RoomCommand(string RoomId, PlaybackCommand Command);

// ChangedRoomId: Room có danh sách Viewer vừa đổi (cần gửi lại cho cả phòng).
public sealed record ViewerEventOutcome(bool Valid, string? ChangedRoomId);

public enum SyncPolicyResult
{
    Changed,
    Unchanged,
    NotHost,
    Invalid,
}

public sealed record SyncPolicyOutcome(SyncPolicyResult Result, string? RoomId, SyncPolicyChange? Change);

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

        // Mọi Viewer từng vào Room theo token trình duyệt; còn giữ khi họ mất kết nối để vào lại không thành người mới.
        public Dictionary<string, RoomMember> Members { get; } = new(StringComparer.Ordinal);

        // Trạng thái Viewer báo gần nhất theo ViewerId (StateChanged); người mới vào bắt đầu ở Joining.
        public Dictionary<string, string> States { get; } = new(StringComparer.Ordinal);
    }

    private sealed record RoomMember(string ViewerId, string DisplayName, bool IsHost);

    private sealed class ViewerConnection
    {
        public required string RoomId { get; init; }
        public required RoomMember Member { get; init; }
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
            : Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
        var isHost = rooms.IsHostToken(room.RoomId, token);

        lock (_gate)
        {
            if (!_rooms.TryGetValue(room.RoomId, out var state))
            {
                state = new RoomState { Anchor = Playhead.Initial(NowMs()) };
                _rooms[room.RoomId] = state;
                // Timeline ghi policy từ đầu để báo cáo tách được nhóm đối chứng Free (sync-policy.md mục 3).
                telemetry.Record(room.RoomId, null, NowMs(), TelemetryKinds.SyncPolicy, new { policy = state.SyncPolicy, changedBy = (string?)null });
            }

            var rejoined = state.Members.TryGetValue(token, out var member);
            if (member is null)
            {
                member = isHost
                    ? new RoomMember(room.HostViewerId, room.HostDisplayName, IsHost: true)
                    : new RoomMember(
                        $"v-{Convert.ToHexString(RandomNumberGenerator.GetBytes(4)).ToLowerInvariant()}",
                        string.IsNullOrWhiteSpace(displayName) ? "Viewer" : displayName.Trim(),
                        IsHost: false);
                state.Members[token] = member;
            }

            // Kết nối cũ của cùng Viewer (mạng rớt, server chưa thấy) nhường cho kết nối mới.
            foreach (var stale in _viewers.Where(kv => kv.Value.Member == member).Select(kv => kv.Key).ToList())
            {
                _viewers.Remove(stale);
            }

            _viewers[connectionId] = new ViewerConnection { RoomId = room.RoomId, Member = member };
            state.States[member.ViewerId] = ViewerStates.Joining;
            telemetry.Record(
                room.RoomId,
                member.ViewerId,
                NowMs(),
                TelemetryKinds.ViewerJoined,
                new { displayName = member.DisplayName, isHost = member.IsHost, rejoined });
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
                state.SyncPolicy);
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

            if (room.SyncPolicy == policy)
            {
                return new SyncPolicyOutcome(SyncPolicyResult.Unchanged, viewer.RoomId, null);
            }

            room.SyncPolicy = policy;
            var change = new SyncPolicyChange(policy, viewer.Member.DisplayName);
            telemetry.Record(viewer.RoomId, viewer.ViewerId, NowMs(), TelemetryKinds.SyncPolicy, new { policy, changedBy = viewer.ViewerId });
            return new SyncPolicyOutcome(SyncPolicyResult.Changed, viewer.RoomId, change);
        }
    }

    // Trả Room có danh sách Viewer vừa đổi (Viewer đó thành mất kết nối), hoặc null.
    public string? Leave(string connectionId)
    {
        lock (_gate)
        {
            if (!_viewers.Remove(connectionId, out var viewer))
            {
                return null;
            }

            telemetry.Record(viewer.RoomId, viewer.ViewerId, NowMs(), TelemetryKinds.ViewerLeft, new { });
            return viewer.RoomId;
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
                    online.Contains(m)))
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
            : new { variantId = report.VariantId, reason = report.Reason };
        telemetry.Record(viewer.RoomId, viewer.ViewerId, report.AtServerMs, report.Kind, payload);
        if (report.Kind != ViewerEventKinds.StateChanged)
        {
            return new ViewerEventOutcome(true, null);
        }

        lock (_gate)
        {
            if (!_rooms.TryGetValue(viewer.RoomId, out var room) ||
                room.States.GetValueOrDefault(viewer.ViewerId) == report.State)
            {
                return new ViewerEventOutcome(true, null);
            }

            room.States[viewer.ViewerId] = report.State!;
            return new ViewerEventOutcome(true, viewer.RoomId);
        }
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

    public RoomCommand? Play(string connectionId) =>
        Issue(connectionId, PlaybackCommandKind.Play, (anchor, atMs) => Playhead.Play(anchor, atMs));

    public RoomCommand? Pause(string connectionId) =>
        Issue(connectionId, PlaybackCommandKind.Pause, (anchor, atMs) => Playhead.Pause(anchor, atMs));

    public RoomCommand? Seek(string connectionId, long positionMs) =>
        Issue(connectionId, PlaybackCommandKind.Seek, (anchor, atMs) => Playhead.Seek(anchor, atMs, positionMs));

    // Playback Control (Host Only / Everyone) chưa có trong Room Settings; mặc định Everyone (user-journey.md).
    private RoomCommand? Issue(string connectionId, string kind, Func<Anchor, long, Anchor?> next)
    {
        lock (_gate)
        {
            if (!_viewers.TryGetValue(connectionId, out var viewer) || !_rooms.TryGetValue(viewer.RoomId, out var room))
            {
                return null;
            }

            var leadMs = CommandLead.LeadMs(
                _viewers.Values.Where(v => v.RoomId == viewer.RoomId && v.MaxRttMs is not null).Select(v => v.MaxRttMs!.Value));
            // Lệnh trước còn chưa tới mốc thì lệnh mới không được hẹn sớm hơn nó.
            var atMs = Math.Max(NowMs() + leadMs, room.Anchor.AtServerMs);
            var anchor = next(room.Anchor, atMs);
            if (anchor is null)
            {
                return null;
            }

            room.Anchor = anchor;
            room.Seq++;
            var command = new PlaybackCommand(kind, anchor, viewer.ViewerId, room.Seq, leadMs);
            telemetry.Record(viewer.RoomId, viewer.ViewerId, anchor.AtServerMs, TelemetryKinds.Command, command);
            return new RoomCommand(viewer.RoomId, command);
        }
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
