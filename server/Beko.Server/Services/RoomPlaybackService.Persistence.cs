using System.Text.Json;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Repositories;

namespace Beko.Server.Services;

public sealed record PersistedRoomSettings(
    int MaxHeight,
    int MaxFps,
    double ReservedUploadMbps,
    string SyncPolicy,
    long WaitTimeoutMs,
    string PlaybackControl,
    string DeliveryMode,
    string? PlayoutPriority,
    int SourceSeq,
    long Seq,
    long MemberJoinSeq,
    bool MediaEnded);

public sealed record RestoredPlaybackRoom(
    string RoomId,
    string HostTokenHash,
    Anchor Anchor,
    long Seq,
    int SourceSeq,
    long MemberJoinSeq,
    string SyncPolicy,
    long WaitTimeoutMs,
    string PlaybackControl,
    RoomQualityCeiling Ceiling,
    RoomSourceSpec SourceSpec,
    bool MediaEnded,
    long CreatedAtMs,
    long LastOccupiedAtMs,
    IReadOnlyList<ViewerRow> Viewers);

public sealed record MediaEndedOutcome(
    string RoomId,
    MediaEndedState State,
    PlaybackCommand Command,
    RoomNotice Notice,
    RoomUpdate? WaitUpdate = null,
    RoomBreakState? BreakState = null);

public sealed partial class RoomPlaybackService
{
    private static readonly JsonSerializerOptions PersistenceJson = JsonSerializerOptions.Web;
    private Action<string>? _dirtySink;

    public void RegisterPersistenceSink(Action<string> markDirty) =>
        _dirtySink = markDirty;

    public bool IsExpiredInviteCode(string inviteCode) =>
        rooms.IsExpiredInviteCode(inviteCode);

    public MediaEndedOutcome? ReportMediaEnded(string connectionId)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) ||
                room.MediaEnded ||
                !RoomLifecycleRules.CanAcceptMediaEndedReport(
                    room.Anchor,
                    room.SourceSpec.Source,
                    room.SourceSpec.Media?.DurationMs,
                    NowMs()))
            {
                return null;
            }

            return MarkMediaEndedLocked(viewer.RoomId, room, NowMs(), viewer.Member.DisplayName, viewer.ViewerId);
        }
    }

    public IReadOnlyList<MediaEndedOutcome> CompleteEndedMedia()
    {
        var outcomes = new List<MediaEndedOutcome>();
        lock (_gate)
        {
            var nowMs = NowMs();
            foreach (var (roomId, room) in _rooms)
            {
                if (!room.MediaEnded &&
                    RoomLifecycleRules.ShouldEndMediaAt(
                        room.Anchor,
                        room.SourceSpec.Source,
                        room.SourceSpec.Media?.DurationMs,
                        nowMs))
                {
                    outcomes.Add(MarkMediaEndedLocked(roomId, room, nowMs, "Hệ thống", null));
                }
            }
        }

        return outcomes;
    }

    public RoomPersistenceSnapshot? BuildPersistenceSnapshot(string roomId)
    {
        lock (_gate)
        {
            var coord = rooms.GetRoomPersistenceInfo(roomId);
            if (coord is null)
            {
                return null;
            }

            var hasState = _rooms.TryGetValue(roomId, out var state);
            var anchor = state?.Anchor ?? Playhead.Initial(coord.CreatedAtMs);
            var nowMs = NowMs();
            var lastAliveMs = anchor.Playing ? nowMs : anchor.AtServerMs;
            var sourceSpec = state?.SourceSpec ?? coord.SourceSpec;
            var ceiling = state?.Ceiling ?? coord.Ceiling;
            var syncPolicy = state?.SyncPolicy ?? coord.SyncPolicy;
            var waitTimeoutMs = state?.WaitTimeoutMs ?? coord.WaitTimeoutMs;
            var playbackControl = state?.PlaybackControl ?? coord.PlaybackControl;
            var lastOccupiedAtMs = state?.LastOccupiedAtMs ?? coord.CreatedAtMs;

            var settings = new PersistedRoomSettings(
                ceiling.MaxHeight,
                ceiling.MaxFps,
                ceiling.ReservedUploadMbps,
                syncPolicy,
                waitTimeoutMs,
                playbackControl,
                sourceSpec.DeliveryMode,
                sourceSpec.PlayoutPriority,
                state?.SourceSeq ?? 1,
                state?.Seq ?? 0,
                state?.MemberJoinSeq ?? 0,
                state?.MediaEnded ?? false);

            var viewers = new List<PersistedViewerSnapshot>();
            if (hasState && state is not null)
            {
                foreach (var (tokenHash, member) in state.Members)
                {
                    viewers.Add(new PersistedViewerSnapshot(
                        member.ViewerId,
                        tokenHash,
                        member.DisplayName,
                        member.JoinedAtMs,
                        member.JoinSeq));
                }
            }

            if (!viewers.Any(v => string.Equals(v.TokenHash, coord.HostTokenHash, StringComparison.Ordinal)))
            {
                // Host chưa vào SignalR nhưng vẫn cần dòng viewers để rooms.host_viewer_row_id giữ danh tính Host qua restart.
                viewers.Add(new PersistedViewerSnapshot(
                    coord.HostViewerId,
                    coord.HostTokenHash,
                    coord.HostDisplayName,
                    coord.CreatedAtMs,
                    0));
            }

            return new RoomPersistenceSnapshot(
                coord.RoomId,
                coord.InviteCode,
                coord.Name,
                coord.HostTokenHash,
                sourceSpec.Source,
                sourceSpec.Target,
                anchor.PositionMs,
                anchor.AtServerMs,
                anchor.Playing,
                lastAliveMs,
                JsonSerializer.Serialize(settings, PersistenceJson),
                coord.CreatedAtMs,
                lastOccupiedAtMs,
                ExpiredAtMs: null,
                viewers);
        }
    }

    public IReadOnlyDictionary<string, long> GetPlayingAliveTimestamps()
    {
        lock (_gate)
        {
            var nowMs = NowMs();
            var result = new Dictionary<string, long>(StringComparer.Ordinal);
            foreach (var (roomId, room) in _rooms)
            {
                if (room.Anchor.Playing)
                {
                    result[roomId] = nowMs;
                }
            }

            return result;
        }
    }

    public IReadOnlyList<RoomPersistenceSnapshot> ExpireIdleRooms(long expiryMs)
    {
        if (expiryMs <= 0)
        {
            return [];
        }

        var tombstones = new List<RoomPersistenceSnapshot>();
        lock (_gate)
        {
            var nowMs = NowMs();
            foreach (var roomId in rooms.GetActiveRoomIds())
            {
                if (_viewers.Values.Any(v => string.Equals(v.RoomId, roomId, StringComparison.Ordinal)))
                {
                    continue;
                }

                var coord = rooms.GetRoomPersistenceInfo(roomId);
                if (coord is null)
                {
                    continue;
                }

                var lastOccupiedAtMs = _rooms.TryGetValue(roomId, out var state)
                    ? state.LastOccupiedAtMs
                    : coord.CreatedAtMs;
                if (!RoomLifecycleRules.ShouldExpireRoom(lastOccupiedAtMs, 0, expiryMs, nowMs))
                {
                    continue;
                }

                if (rooms.ExpireRoom(roomId) is not { } expired)
                {
                    continue;
                }

                _rooms.Remove(roomId);
                RevokeRoomTicketsLocked(roomId);
                telemetry.Record(roomId, null, nowMs, TelemetryKinds.RoomExpired, new { inviteCode = expired.InviteCode });
                tombstones.Add(new RoomPersistenceSnapshot(
                    expired.RoomId,
                    expired.InviteCode,
                    string.Empty,
                    null,
                    string.Empty,
                    null,
                    0,
                    0,
                    false,
                    0,
                    "{}",
                    expired.CreatedAtMs,
                    lastOccupiedAtMs,
                    nowMs,
                    []));
            }
        }

        return tombstones;
    }

    public void RestorePersistedRooms(IReadOnlyList<RestoredPlaybackRoom> restoredRooms)
    {
        ArgumentNullException.ThrowIfNull(restoredRooms);
        lock (_gate)
        {
            foreach (var item in restoredRooms)
            {
                var roomState = new RoomState
                {
                    Anchor = item.Anchor,
                    Seq = item.Seq,
                    SyncPolicy = item.SyncPolicy,
                    WaitTimeoutMs = item.WaitTimeoutMs,
                    PlaybackControl = item.PlaybackControl,
                    Ceiling = item.Ceiling,
                    SourceSpec = item.SourceSpec,
                    SourceSeq = item.SourceSeq,
                    MemberJoinSeq = item.MemberJoinSeq,
                    MediaEnded = item.MediaEnded,
                    LastOccupiedAtMs = item.LastOccupiedAtMs,
                };

                foreach (var viewer in item.Viewers.Where(v => v.JoinSeq > 0))
                {
                    var isHost = RoomIdentity.FixedTimeHashEquals(item.HostTokenHash, viewer.TokenHash);
                    roomState.Members[viewer.TokenHash] = new RoomMember(
                        viewer.ViewerId,
                        viewer.DisplayName,
                        isHost,
                        viewer.JoinedAtMs,
                        viewer.JoinSeq);
                    roomState.States[viewer.ViewerId] = ViewerStates.Joining;
                }

                _rooms[item.RoomId] = roomState;
            }
        }
    }

    private MediaEndedOutcome MarkMediaEndedLocked(
        string roomId,
        RoomState room,
        long nowMs,
        string actorName,
        string? actorViewerId)
    {
        var endPos = room.SourceSpec.Media?.DurationMs is { } dur && dur > 0
            ? dur
            : Math.Max(0, Playhead.PositionAt(room.Anchor, nowMs));

        RoomUpdate? waitUpdate = null;
        if (room.Wait.Active)
        {
            var step = room.Wait.End(WaitEndReason.Cancelled, nowMs);
            if (step.Kind != WaitStepKind.None)
            {
                waitUpdate = new RoomUpdate(roomId, null, WaitViewLocked(roomId, room, step, null));
                telemetry.Record(roomId, null, nowMs, TelemetryKinds.Wait, waitUpdate.Wait!);
            }
        }

        RoomBreakState? clearedBreak = null;
        if (room.Break.Active)
        {
            room.Break.Clear();
            clearedBreak = BreakViewLocked(room, BreakEndReasons.Cancelled, actorName);
            telemetry.Record(roomId, actorViewerId, nowMs, TelemetryKinds.BreakStateChanged, clearedBreak);
        }

        room.MediaEnded = true;
        room.Anchor = new Anchor(endPos, nowMs, Playing: false);
        room.Seq++;
        NotifyMediaChanged();
        MarkDirtyLocked(roomId);

        var command = new PlaybackCommand(PlaybackCommandKind.Pause, room.Anchor, PlaybackIssuers.System, room.Seq, 0);
        telemetry.Record(roomId, actorViewerId, nowMs, TelemetryKinds.Command, command);
        telemetry.Record(roomId, actorViewerId, nowMs, TelemetryKinds.MediaEnded, new { positionMs = endPos });

        return new MediaEndedOutcome(
            roomId,
            new MediaEndedState(Ended: true, endPos, room.Anchor, room.Seq),
            command,
            new RoomNotice(RoomNoticeKinds.MediaEnded, actorName, null, null, nowMs, IsMajor: true),
            waitUpdate,
            clearedBreak);
    }

    private void ApplyEmptyRoomPauseLocked(string roomId, RoomState room, long nowMs)
    {
        if (room.Wait.Active)
        {
            var step = room.Wait.End(WaitEndReason.Cancelled, nowMs);
            if (step.Kind != WaitStepKind.None)
            {
                telemetry.Record(roomId, null, nowMs, TelemetryKinds.Wait, WaitViewLocked(roomId, room, step, null));
            }
        }

        if (room.Break.Phase == BreakPhases.Resuming)
        {
            room.Break.Clear();
            telemetry.Record(roomId, null, nowMs, TelemetryKinds.BreakStateChanged, BreakViewLocked(room, BreakEndReasons.Cancelled, null));
        }

        if (RoomLifecycleRules.PauseEmptyRoomAnchor(room.Anchor, room.SourceSpec.Media?.DurationMs, nowMs) is { } paused)
        {
            room.Anchor = paused;
            room.Seq++;
            NotifyMediaChanged();
            telemetry.Record(roomId, null, nowMs, TelemetryKinds.EmptyRoomPaused, new { positionMs = paused.PositionMs });
        }
    }

    private void MarkDirtyLocked(string roomId)
    {
        NotifyMediaChanged();
        _dirtySink?.Invoke(roomId);
    }
}
