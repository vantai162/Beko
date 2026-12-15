using System.Security.Cryptography;
using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Services;

public sealed record RoomCommand(string RoomId, PlaybackCommand Command);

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

    private sealed class RoomState
    {
        public required Anchor Anchor { get; set; }
        public long Seq { get; set; }
    }

    private sealed class ViewerConnection
    {
        public required string RoomId { get; init; }
        public required string ViewerId { get; init; }
        public required string DisplayName { get; init; }
        public double? MaxRttMs { get; set; }
    }

    public RoomSnapshot? Join(string connectionId, string inviteCode, string? displayName)
    {
        var room = rooms.FindRoomByInviteCode(inviteCode);
        if (room is null)
        {
            return null;
        }

        lock (_gate)
        {
            if (!_rooms.TryGetValue(room.RoomId, out var state))
            {
                state = new RoomState { Anchor = Playhead.Initial(NowMs()) };
                _rooms[room.RoomId] = state;
            }

            var viewer = new ViewerConnection
            {
                RoomId = room.RoomId,
                ViewerId = $"v-{Convert.ToHexString(RandomNumberGenerator.GetBytes(4)).ToLowerInvariant()}",
                DisplayName = string.IsNullOrWhiteSpace(displayName) ? "Viewer" : displayName.Trim(),
            };
            _viewers[connectionId] = viewer;
            telemetry.Record(
                room.RoomId,
                viewer.ViewerId,
                NowMs(),
                TelemetryKinds.ViewerJoined,
                new { displayName = viewer.DisplayName });
            return new RoomSnapshot(room.RoomId, room.Name, state.Anchor, state.Seq, viewer.ViewerId);
        }
    }

    public void Leave(string connectionId)
    {
        lock (_gate)
        {
            if (_viewers.Remove(connectionId, out var viewer))
            {
                telemetry.Record(viewer.RoomId, viewer.ViewerId, NowMs(), TelemetryKinds.ViewerLeft, new { });
            }
        }
    }

    public void ReportFrameTimings(string connectionId, IReadOnlyList<FrameTiming> batch)
    {
        if (FindViewer(connectionId) is { } viewer)
        {
            telemetry.AddFrameTimings(viewer.RoomId, viewer.ViewerId, batch);
        }
    }

    public bool ReportViewerEvent(string connectionId, ViewerEventReport report)
    {
        ArgumentNullException.ThrowIfNull(report);
        if (FindViewer(connectionId) is not { } viewer || !ViewerEvents.IsValid(report))
        {
            return false;
        }

        object payload = report.Kind == ViewerEventKinds.StateChanged
            ? new { state = report.State }
            : new { variantId = report.VariantId, reason = report.Reason };
        telemetry.Record(viewer.RoomId, viewer.ViewerId, report.AtServerMs, report.Kind, payload);
        return true;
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
