using System.Runtime.CompilerServices;
using Microsoft.EntityFrameworkCore;

namespace Beko.Server.Repositories;

public sealed class TelemetryRepository(IDbContextFactory<BekoDbContext> contexts)
{
    public async Task AppendAsync(IReadOnlyCollection<TelemetryRow> rows, CancellationToken ct)
    {
        if (rows.Count == 0)
        {
            return;
        }

        await using var db = await contexts.CreateDbContextAsync(ct);
        db.Telemetry.AddRange(rows);
        await db.SaveChangesAsync(ct);
    }

    public async IAsyncEnumerable<TelemetryRow> ReadRoomTimelineAsync(
        string roomId,
        [EnumeratorCancellation] CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        var rows = db.Telemetry.AsNoTracking()
            .Where(t => t.RoomId == roomId)
            .OrderBy(t => t.AtServerMs)
            .ThenBy(t => t.Id)
            .AsAsyncEnumerable();
        await foreach (var row in rows.WithCancellation(ct))
        {
            yield return row;
        }
    }

    public async Task MigrateAsync(CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        await db.Database.MigrateAsync(ct);
    }
}
