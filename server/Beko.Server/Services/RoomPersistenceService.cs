using System.Text.Json;
using System.Threading.Channels;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Repositories;

namespace Beko.Server.Services;

// Điều phối lưu/khôi phục state Room qua SQLite theo 3 thời điểm ADR 0002 (lệnh, chu kỳ, SIGTERM) và quét hết hạn.
public sealed partial class RoomPersistenceService(
    InstanceCoordinatorService rooms,
    RoomPlaybackService playback,
    RoomStateRepository repository,
    MediaAnalysisService analysis,
    TimeProvider clock,
    ILogger<RoomPersistenceService> logger)
{
    private static readonly JsonSerializerOptions Json = JsonSerializerOptions.Web;

    private readonly Lock _dirtyLock = new();
    private readonly HashSet<string> _dirtyRooms = new(StringComparer.Ordinal);
    private readonly Channel<bool> _wakeups =
        Channel.CreateUnbounded<bool>(new UnboundedChannelOptions { SingleReader = true });
    private readonly Lock _writeQueueLock = new();
    private Task _writeTail = Task.CompletedTask;
    private bool _callbacksWired;

    public void EnsureCallbacksWired()
    {
        if (_callbacksWired)
        {
            return;
        }

        _callbacksWired = true;
        rooms.RoomChanged += MarkDirty;
        playback.RegisterPersistenceSink(MarkDirty);
    }

    public void MarkDirty(string roomId)
    {
        if (string.IsNullOrWhiteSpace(roomId))
        {
            return;
        }

        lock (_dirtyLock)
        {
            _dirtyRooms.Add(roomId);
        }

        _wakeups.Writer.TryWrite(true);
    }

    public ValueTask<bool> WaitForDirtyAsync(CancellationToken ct) =>
        _wakeups.Reader.WaitToReadAsync(ct);

    public void ConsumeWakeups()
    {
        while (_wakeups.Reader.TryRead(out _))
        {
        }
    }

    public async Task RestoreAsync(CancellationToken ct)
    {
        EnsureCallbacksWired();
        var loaded = await repository.LoadPersistedStateAsync(ct);
        var nowMs = clock.GetUtcNow().ToUnixTimeMilliseconds();

        var coordinatorRooms = new List<RestoredCoordinatorRoom>(loaded.ActiveRooms.Count);
        var playbackRooms = new List<RestoredPlaybackRoom>(loaded.ActiveRooms.Count);
        var roomsToNormalize = new List<string>();

        foreach (var item in loaded.ActiveRooms)
        {
            var row = item.Room;
            var settings = ParseSettings(row.SettingsJson);
            var ceiling = InstanceQualityPolicy.ResolveRoomCeiling(
                rooms.GetOverview().Ceiling,
                settings?.MaxHeight,
                settings?.MaxFps,
                settings?.ReservedUploadMbps).RoomCeiling
                ?? new RoomQualityCeiling(
                    InstanceDefaults.DefaultMaxHeight,
                    InstanceDefaults.DefaultMaxFps,
                    InstanceDefaults.DefaultRoomReservedUploadMbps);

            var sourceKind = string.IsNullOrWhiteSpace(row.SourceKind) ? SourceKinds.MediaFile : row.SourceKind;
            var deliveryMode = string.IsNullOrWhiteSpace(settings?.DeliveryMode)
                ? DeliveryModes.ClientPlayback
                : settings.DeliveryMode;
            SourceMediaSummary? mediaSummary = null;
            if (string.Equals(sourceKind, SourceKinds.MediaFile, StringComparison.Ordinal) &&
                !string.IsNullOrWhiteSpace(row.SourceRef))
            {
                mediaSummary = await analysis.FindLatestSummaryAsync(row.SourceRef, ct);
            }

            var rawSpec = new RoomSourceSpec(
                sourceKind,
                deliveryMode,
                settings?.PlayoutPriority,
                row.SourceRef,
                mediaSummary);
            var sourceSpec = RoomLifecycleRules.SanitizeSourceForRestart(rawSpec);

            var restoredAnchor = RoomLifecycleRules.RestoreAnchorOnStartup(
                row.AnchorPositionMs,
                row.AnchorAtServerMs,
                row.Playing,
                row.LastAliveMs,
                mediaSummary?.DurationMs,
                nowMs);

            var mediaEnded = (settings?.MediaEnded ?? false) ||
                             (string.Equals(sourceSpec.Source, SourceKinds.MediaFile, StringComparison.Ordinal) &&
                              mediaSummary?.DurationMs is { } dur &&
                              dur > 0 &&
                              restoredAnchor.PositionMs >= dur);

            var hostViewer = row.HostViewer
                             ?? (item.Viewers.Count > 0 ? item.Viewers[0] : null)
                             ?? new ViewerRow
                             {
                                 RoomId = row.Id,
                                 ViewerId = "v-host",
                                 TokenHash = RoomIdentity.HashViewerToken(row.Id),
                                 DisplayName = "Host",
                                 JoinedAtMs = row.CreatedAtMs,
                                 JoinSeq = 0,
                             };

            var syncPolicy = settings?.SyncPolicy is { Length: > 0 } sp && SyncPolicies.All.Contains(sp)
                ? sp
                : RoomSourcePolicy.DefaultSyncPolicy(sourceSpec.Source);
            var waitTimeoutMs = settings is not null && WaitForAllRules.IsValidTimeout(settings.WaitTimeoutMs)
                ? settings.WaitTimeoutMs
                : WaitForAllRules.DefaultTimeoutMs;
            var playbackControl = settings?.PlaybackControl is { Length: > 0 } pc && PlaybackControls.All.Contains(pc)
                ? pc
                : PlaybackControls.Everyone;

            coordinatorRooms.Add(new RestoredCoordinatorRoom(
                row.Id,
                row.InviteCode,
                row.Name,
                hostViewer.ViewerId,
                hostViewer.DisplayName,
                hostViewer.TokenHash,
                ceiling,
                row.CreatedAtMs,
                waitTimeoutMs,
                playbackControl,
                syncPolicy,
                sourceSpec));

            playbackRooms.Add(new RestoredPlaybackRoom(
                row.Id,
                hostViewer.TokenHash,
                restoredAnchor,
                settings?.Seq ?? 0,
                Math.Max(1, settings?.SourceSeq ?? 1),
                settings?.MemberJoinSeq ?? 0,
                syncPolicy,
                waitTimeoutMs,
                playbackControl,
                ceiling,
                sourceSpec,
                mediaEnded,
                row.CreatedAtMs,
                row.LastOccupiedAtMs > 0 ? row.LastOccupiedAtMs : row.CreatedAtMs,
                item.Viewers));

            if (row.Playing || !string.Equals(rawSpec.Target, sourceSpec.Target, StringComparison.Ordinal))
            {
                roomsToNormalize.Add(row.Id);
            }
        }

        var expiredInviteCodes = loaded.ExpiredTombstones.Select(t => t.InviteCode).ToList();
        rooms.RestorePersistedRooms(coordinatorRooms, expiredInviteCodes);
        playback.RestorePersistedRooms(playbackRooms);

        foreach (var roomId in roomsToNormalize)
        {
            await FlushRoomAsync(roomId, ct);
        }

        if (coordinatorRooms.Count > 0 || expiredInviteCodes.Count > 0)
        {
            LogRestoredFromSqlite(coordinatorRooms.Count, expiredInviteCodes.Count);
        }
    }

    [LoggerMessage(
        Level = LogLevel.Information,
        Message = "Khôi phục từ SQLite: {ActiveCount} Room hoạt động, {ExpiredCount} Room hết hạn.")]
    private partial void LogRestoredFromSqlite(int activeCount, int expiredCount);

    public async Task FlushRoomAsync(string roomId, CancellationToken ct)
    {
        EnsureCallbacksWired();
        lock (_dirtyLock)
        {
            _dirtyRooms.Remove(roomId);
        }

        var snapshot = playback.BuildPersistenceSnapshot(roomId);
        if (snapshot is null)
        {
            return;
        }

        await EnqueueWriteAsync(token => repository.SaveRoomSnapshotAsync(snapshot, token), ct);
    }

    public async Task FlushPendingAsync(CancellationToken ct)
    {
        EnsureCallbacksWired();
        string[] dirtyIds;
        lock (_dirtyLock)
        {
            if (_dirtyRooms.Count == 0)
            {
                return;
            }

            dirtyIds = _dirtyRooms.ToArray();
            _dirtyRooms.Clear();
        }

        await SaveRoomIdsAsync(dirtyIds, ct);
    }

    public async Task FlushOnShutdownAsync(CancellationToken ct)
    {
        EnsureCallbacksWired();
        string[] targetIds;
        lock (_dirtyLock)
        {
            var dirtySet = _dirtyRooms.ToHashSet(StringComparer.Ordinal);
            foreach (var playingId in playback.GetPlayingAliveTimestamps().Keys)
            {
                dirtySet.Add(playingId);
            }

            _dirtyRooms.Clear();
            targetIds = dirtySet.ToArray();
        }

        if (targetIds.Length == 0)
        {
            return;
        }

        try
        {
            await SaveRoomIdsAsync(targetIds, ct);
        }
        catch (ObjectDisposedException)
        {
            // WebApplicationFactory.Dispose có thể thu dọn TestServer ServiceProvider trước khi IHostedService kết thúc.
        }
    }

    public async Task SaveAliveCheckpointsAsync(CancellationToken ct)
    {
        EnsureCallbacksWired();
        var aliveMap = playback.GetPlayingAliveTimestamps();
        if (aliveMap.Count == 0)
        {
            return;
        }

        await EnqueueWriteAsync(token => repository.UpdateAliveTimestampsAsync(aliveMap, token), ct);
    }

    public async Task SweepExpiredRoomsAsync(CancellationToken ct)
    {
        EnsureCallbacksWired();
        var tombstones = playback.ExpireIdleRooms(rooms.RoomExpiryMs);
        if (tombstones.Count == 0)
        {
            return;
        }

        await EnqueueWriteAsync(async token =>
        {
            foreach (var tombstone in tombstones)
            {
                await repository.SaveRoomSnapshotAsync(tombstone, token);
            }
        }, ct);
    }

    private async Task SaveRoomIdsAsync(string[] roomIds, CancellationToken ct)
    {
        if (roomIds.Length == 0)
        {
            return;
        }

        var snapshots = new List<RoomPersistenceSnapshot>(roomIds.Length);
        foreach (var roomId in roomIds)
        {
            if (playback.BuildPersistenceSnapshot(roomId) is { } snap)
            {
                snapshots.Add(snap);
            }
        }

        if (snapshots.Count == 0)
        {
            return;
        }

        await EnqueueWriteAsync(async token =>
        {
            foreach (var snapshot in snapshots)
            {
                await repository.SaveRoomSnapshotAsync(snapshot, token);
            }
        }, ct);
    }

    private Task EnqueueWriteAsync(Func<CancellationToken, Task> action, CancellationToken ct)
    {
        lock (_writeQueueLock)
        {
            var next = ContinueWriteAsync(_writeTail, action, ct);
            _writeTail = next;
            return next;
        }
    }

    private static async Task ContinueWriteAsync(Task previous, Func<CancellationToken, Task> action, CancellationToken ct)
    {
        try
        {
            await previous.ConfigureAwait(false);
        }
        catch
        {
            // Lỗi của lần ghi trước không chặn các lần checkpoint hoặc shutdown flush tiếp theo.
        }

        await action(ct).ConfigureAwait(false);
    }

    private static PersistedRoomSettings? ParseSettings(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<PersistedRoomSettings>(json, Json);
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
