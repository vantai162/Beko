using Microsoft.EntityFrameworkCore;

namespace Beko.Server.Repositories;

// Kết quả Media Analysis (#55). Mỗi phiên bản nội dung file một dòng, khoá là file_key, nên file không đổi thì
// không phân tích lại (quality.md mục 13). Repository cụ thể theo việc, không generic (AGENTS.md).
public sealed class MediaAnalysisRepository(IDbContextFactory<BekoDbContext> contexts)
{
    public async Task<MediaAnalysisRow?> FindAsync(string fileKey, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        return await db.MediaAnalyses.AsNoTracking().SingleOrDefaultAsync(a => a.FileKey == fileKey, ct);
    }

    public async Task<IReadOnlyList<MediaAnalysisRow>> ListByPathAsync(string path, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        return await db.MediaAnalyses.AsNoTracking()
            .Where(a => a.Path == path)
            .OrderByDescending(a => a.AnalyzedAtMs)
            .ToListAsync(ct);
    }

    // Ghi đè theo file_key: cùng nội dung file thì cùng khoá, gọi lại bao nhiêu lần cũng ra một dòng.
    public async Task SaveAsync(MediaAnalysisRow row, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        var existing = await db.MediaAnalyses.SingleOrDefaultAsync(a => a.FileKey == row.FileKey, ct);
        if (existing is null)
        {
            db.MediaAnalyses.Add(row);
        }
        else
        {
            existing.Path = row.Path;
            existing.AnalyzedAtMs = row.AnalyzedAtMs;
            existing.ResultJson = row.ResultJson;
        }

        await db.SaveChangesAsync(ct);
    }

    // Xoá kết quả của các phiên bản cũ của cùng một file để beko.db không phình theo mỗi lần sửa file.
    public async Task DeleteOtherVersionsAsync(string path, string keepFileKey, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        await db.MediaAnalyses.Where(a => a.Path == path && a.FileKey != keepFileKey).ExecuteDeleteAsync(ct);
    }

    // Mọi đường dẫn đã có kết quả phân tích, cho tạo trước theo library (#57).
    public async Task<IReadOnlyList<MediaAnalysisRow>> ListAllPathsAsync(CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        return await db.MediaAnalyses.AsNoTracking()
            .OrderBy(a => a.Path)
            .ToListAsync(ct);
    }
}
