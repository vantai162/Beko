using Microsoft.EntityFrameworkCore;

namespace Beko.Server.Repositories;

public sealed record PersistedViewerSnapshot(
    string ViewerId,
    string TokenHash,
    string DisplayName,
    long JoinedAtMs,
    long JoinSeq);

public sealed record RoomPersistenceSnapshot(
    string RoomId,
    string InviteCode,
    string Name,
    string? HostTokenHash,
    string SourceKind,
    string? SourceRef,
    long AnchorPositionMs,
    long AnchorAtServerMs,
    bool Playing,
    long LastAliveMs,
    string SettingsJson,
    long CreatedAtMs,
    long LastOccupiedAtMs,
    long? ExpiredAtMs,
    IReadOnlyList<PersistedViewerSnapshot> Viewers);

public sealed record RestoredRoomRecord(
    RoomRow Room,
    IReadOnlyList<ViewerRow> Viewers);

public sealed record ExpiredRoomTombstone(
    string RoomId,
    string InviteCode,
    long ExpiredAtMs);

public sealed record PersistedStateLoadResult(
    IReadOnlyList<RestoredRoomRecord> ActiveRooms,
    IReadOnlyList<ExpiredRoomTombstone> ExpiredTombstones);

// Repository riêng cho vòng đời Room và Viewer trong SQLite (ADR 0002, state-persistence.md).
public sealed class RoomStateRepository(IDbContextFactory<BekoDbContext> contexts)
{
    public async Task<PersistedStateLoadResult> LoadPersistedStateAsync(CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);

        var activeRows = await db.Rooms
            .AsNoTracking()
            .Include(r => r.HostViewer)
            .Where(r => r.ExpiredAtMs == null)
            .OrderBy(r => r.CreatedAtMs)
            .ToListAsync(ct);

        var activeIds = activeRows.Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
        var viewers = activeIds.Count == 0
            ? []
            : await db.Viewers
                .AsNoTracking()
                .Where(v => activeIds.Contains(v.RoomId))
                .OrderBy(v => v.JoinSeq)
                .ThenBy(v => v.Id)
                .ToListAsync(ct);

        var viewersByRoom = viewers
            .GroupBy(v => v.RoomId, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => (IReadOnlyList<ViewerRow>)g.ToList(), StringComparer.Ordinal);

        var activeRooms = activeRows
            .Select(r => new RestoredRoomRecord(
                r,
                viewersByRoom.GetValueOrDefault(r.Id, [])))
            .ToList();

        var tombstones = await db.Rooms
            .AsNoTracking()
            .Where(r => r.ExpiredAtMs != null)
            .Select(r => new ExpiredRoomTombstone(r.Id, r.InviteCode, r.ExpiredAtMs!.Value))
            .ToListAsync(ct);

        return new PersistedStateLoadResult(activeRooms, tombstones);
    }

    public async Task SaveRoomSnapshotAsync(RoomPersistenceSnapshot snapshot, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(snapshot);

        await using var db = await contexts.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);

        var room = await db.Rooms.FirstOrDefaultAsync(r => r.Id == snapshot.RoomId, ct);
        if (snapshot.ExpiredAtMs is { } expiredAtMs)
        {
            if (room is null)
            {
                db.Rooms.Add(new RoomRow
                {
                    Id = snapshot.RoomId,
                    InviteCode = snapshot.InviteCode,
                    Name = string.Empty,
                    HostViewerRowId = null,
                    SourceKind = string.Empty,
                    SourceRef = null,
                    AnchorPositionMs = 0,
                    AnchorAtServerMs = 0,
                    Playing = false,
                    LastAliveMs = 0,
                    SettingsJson = "{}",
                    CreatedAtMs = snapshot.CreatedAtMs,
                    LastOccupiedAtMs = snapshot.LastOccupiedAtMs,
                    ExpiredAtMs = expiredAtMs,
                });
            }
            else
            {
                room.InviteCode = snapshot.InviteCode;
                room.Name = string.Empty;
                room.HostViewerRowId = null;
                room.HostViewer = null;
                room.SourceKind = string.Empty;
                room.SourceRef = null;
                room.AnchorPositionMs = 0;
                room.AnchorAtServerMs = 0;
                room.Playing = false;
                room.LastAliveMs = 0;
                room.SettingsJson = "{}";
                room.ExpiredAtMs = expiredAtMs;
            }

            await db.SaveChangesAsync(ct);
            await db.Viewers.Where(v => v.RoomId == snapshot.RoomId).ExecuteDeleteAsync(ct);
            await tx.CommitAsync(ct);
            return;
        }

        var existingViewers = await db.Viewers
            .Where(v => v.RoomId == snapshot.RoomId)
            .ToListAsync(ct);
        var byTokenHash = existingViewers.ToDictionary(v => v.TokenHash, StringComparer.Ordinal);
        var desiredTokenHashes = snapshot.Viewers.Select(v => v.TokenHash).ToHashSet(StringComparer.Ordinal);

        var removedViewers = existingViewers
            .Where(v => !desiredTokenHashes.Contains(v.TokenHash))
            .ToList();
        if (removedViewers.Count > 0)
        {
            var removedIds = removedViewers.Select(v => v.Id).ToHashSet();
            if (room?.HostViewerRowId is { } currentHostId && removedIds.Contains(currentHostId))
            {
                room.HostViewerRowId = null;
                room.HostViewer = null;
                await db.SaveChangesAsync(ct);
            }

            db.Viewers.RemoveRange(removedViewers);
        }

        var activeViewerMap = new Dictionary<string, ViewerRow>(StringComparer.Ordinal);
        foreach (var viewer in snapshot.Viewers)
        {
            if (byTokenHash.TryGetValue(viewer.TokenHash, out var row))
            {
                row.ViewerId = viewer.ViewerId;
                row.DisplayName = viewer.DisplayName;
                row.JoinedAtMs = viewer.JoinedAtMs;
                row.JoinSeq = viewer.JoinSeq;
                activeViewerMap[viewer.TokenHash] = row;
            }
            else
            {
                var created = new ViewerRow
                {
                    RoomId = snapshot.RoomId,
                    ViewerId = viewer.ViewerId,
                    TokenHash = viewer.TokenHash,
                    DisplayName = viewer.DisplayName,
                    JoinedAtMs = viewer.JoinedAtMs,
                    JoinSeq = viewer.JoinSeq,
                };
                db.Viewers.Add(created);
                activeViewerMap[viewer.TokenHash] = created;
            }
        }

        var hostRow = snapshot.HostTokenHash is { } hostHash
            ? activeViewerMap.GetValueOrDefault(hostHash)
            : null;

        if (room is null)
        {
            room = new RoomRow
            {
                Id = snapshot.RoomId,
                InviteCode = snapshot.InviteCode,
                Name = snapshot.Name,
                HostViewer = hostRow,
                SourceKind = snapshot.SourceKind,
                SourceRef = snapshot.SourceRef,
                AnchorPositionMs = snapshot.AnchorPositionMs,
                AnchorAtServerMs = snapshot.AnchorAtServerMs,
                Playing = snapshot.Playing,
                LastAliveMs = snapshot.LastAliveMs,
                SettingsJson = snapshot.SettingsJson,
                CreatedAtMs = snapshot.CreatedAtMs,
                LastOccupiedAtMs = snapshot.LastOccupiedAtMs,
                ExpiredAtMs = null,
            };
            db.Rooms.Add(room);
        }
        else
        {
            room.InviteCode = snapshot.InviteCode;
            room.Name = snapshot.Name;
            room.HostViewer = hostRow;
            room.SourceKind = snapshot.SourceKind;
            room.SourceRef = snapshot.SourceRef;
            room.AnchorPositionMs = snapshot.AnchorPositionMs;
            room.AnchorAtServerMs = snapshot.AnchorAtServerMs;
            room.Playing = snapshot.Playing;
            room.LastAliveMs = snapshot.LastAliveMs;
            room.SettingsJson = snapshot.SettingsJson;
            room.LastOccupiedAtMs = snapshot.LastOccupiedAtMs;
            room.ExpiredAtMs = null;
        }

        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
    }

    public async Task UpdateAliveTimestampsAsync(IReadOnlyDictionary<string, long> aliveByRoomId, CancellationToken ct)
    {
        if (aliveByRoomId.Count == 0)
        {
            return;
        }

        await using var db = await contexts.CreateDbContextAsync(ct);
        foreach (var (roomId, aliveMs) in aliveByRoomId)
        {
            await db.Rooms
                .Where(r => r.Id == roomId && r.ExpiredAtMs == null && r.Playing)
                .ExecuteUpdateAsync(s => s.SetProperty(r => r.LastAliveMs, aliveMs), ct);
        }
    }
}
