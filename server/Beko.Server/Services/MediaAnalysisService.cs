using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Beko.Server.Clients;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Repositories;

namespace Beko.Server.Services;

public sealed record AnalysisOperationResult(
    int HttpStatusCode,
    AnalyzeMediaFileResponse? Payload,
    ApiErrorResponse? Error);

// Media Analysis khi thêm file (#55, quality.md mục 13). Coordinator giữ kết quả trong beko.db, media server chạy
// ffprobe/ffmpeg. File không đổi (cùng đường dẫn, kích thước, mtime) thì trả kết quả đã lưu, không phân tích lại.
public sealed class MediaAnalysisService(
    MediaServerClient media,
    MediaAnalysisRepository repository,
    IConfiguration configuration,
    TimeProvider clock,
    ILogger<MediaAnalysisService> logger)
{
    private static readonly JsonSerializerOptions Json = JsonSerializerOptions.Web;

    // Lựa chọn UX: đủ cho library của một nhóm bạn mà danh sách vẫn mở nhanh.
    private const int MaxFolderFiles = 1000;

    private static readonly HashSet<string> MediaFileExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp4", ".m4v", ".mkv", ".webm", ".mov", ".avi", ".ts", ".m2ts",
    };

    // Đường dẫn Media File nằm trong thư mục mount của instance; không cho đọc file ngoài nó.
    private string MediaRoot => configuration["BEKO_MEDIA_ROOT"] ?? "/media";
    // Ngưỡng bitrate nặng là lựa chọn UX của instance (0 = không cảnh báo).
    private long BitrateHeavyBps => configuration.GetValue<long?>("BEKO_BITRATE_HEAVY_MBPS") is { } mbps
        ? mbps * 1_000_000
        : 40_000_000;
    private bool ForceIdetAlways => configuration.GetValue<bool>("BEKO_ANALYZE_FORCE_IDET");

    public async Task<AnalysisOperationResult> AnalyzeAsync(AnalyzeMediaFileRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Path))
        {
            return Failed(StatusCodes.Status400BadRequest, "invalid_request", "Thiếu đường dẫn Media File.");
        }

        var fullPath = ResolveInsideRoot(request.Path);
        if (fullPath is null)
        {
            return Failed(
                StatusCodes.Status400BadRequest,
                "path_outside_media_root",
                $"Chỉ phân tích file trong thư mục media của instance ({MediaRoot}).");
        }

        if (!File.Exists(fullPath))
        {
            return Failed(StatusCodes.Status404NotFound, "file_not_found", "Không thấy file ở đường dẫn đã cho.");
        }

        var info = new FileInfo(fullPath);
        var modifiedAtMs = ModifiedAtMsOf(info);
        var fileKey = FileKeyOf(fullPath, info.Length, modifiedAtMs);
        var forceIdet = request.ForceIdet || ForceIdetAlways;
        var bitrateHeavyBps = BitrateHeavyBps;

        var saved = await repository.FindAsync(fileKey, ct);
        if (saved is not null)
        {
            var cached = JsonSerializer.Deserialize<MediaAnalysis>(saved.ResultJson, Json);
            if (cached is { StartTimeMs: not null })
            {
                return new AnalysisOperationResult(
                    StatusCodes.Status200OK,
                    new AnalyzeMediaFileResponse(cached, FromCache: true),
                    null);
            }
        }

        MediaAnalyzeResponse analyzed;
        try
        {
            analyzed = await media.AnalyzeAsync(new MediaAnalyzeRequest(fullPath, forceIdet, bitrateHeavyBps), ct);
        }
        catch (MediaServerException ex)
        {
            LogAnalysisFailed(logger, fullPath, ex.Code, ex.Message, ex);
            var status = ex.Code == "file_not_found" ? StatusCodes.Status404NotFound : StatusCodes.Status502BadGateway;
            return Failed(status, ex.Code, ex.Message);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            LogMediaServerUnreachable(logger, fullPath, ex.Message, ex);
            return Failed(
                StatusCodes.Status502BadGateway,
                "media_server_unavailable",
                "Media server không trả lời; thử lại sau.");
        }

        var analysis = new MediaAnalysis(
            fileKey,
            fullPath,
            analyzed.FormatName,
            analyzed.DurationMs,
            analyzed.Fps,
            analyzed.Video,
            analyzed.Audio,
            analyzed.Subtitles,
            analyzed.Warnings,
            // media server không có đồng hồ chung với coordinator: đóng dấu lúc nhận bằng đồng hồ coordinator.
            clock.GetUtcNow().ToUnixTimeMilliseconds(),
            info.Length,
            modifiedAtMs,
            analyzed.StartTimeMs);

        await repository.SaveAsync(
            new MediaAnalysisRow
            {
                FileKey = fileKey,
                Path = fullPath,
                AnalyzedAtMs = analysis.AnalyzedAtMs,
                ResultJson = JsonSerializer.Serialize(analysis, Json),
            },
            ct);
        await repository.DeleteOtherVersionsAsync(fullPath, fileKey, ct);

        return new AnalysisOperationResult(
            StatusCodes.Status200OK,
            new AnalyzeMediaFileResponse(analysis, FromCache: false),
            null);
    }

    // Danh sách kết quả đã lưu của một file, mới nhất trước; dùng khi mở library.
    public async Task<IReadOnlyList<MediaAnalysis>> ListAsync(string path, CancellationToken ct)
    {
        var fullPath = ResolveInsideRoot(path);
        if (fullPath is null)
        {
            return [];
        }

        var rows = await repository.ListByPathAsync(fullPath, ct);
        var results = new List<MediaAnalysis>(rows.Count);
        foreach (var row in rows)
        {
            if (JsonSerializer.Deserialize<MediaAnalysis>(row.ResultJson, Json) is { } analysis)
            {
                results.Add(analysis);
            }
        }

        return results;
    }

    // Danh sách đường dẫn đã có Media Analysis, mỗi file một lần; dùng cho tạo trước theo library (#57).
    public async Task<IReadOnlyList<string>> ListLibraryPathsAsync(CancellationToken ct)
    {
        var rows = await repository.ListAllPathsAsync(ct);
        return rows
            .Select(row => row.Path)
            .Distinct(StringComparer.Ordinal)
            .Order(StringComparer.Ordinal)
            .ToArray();
    }

    // File video trong thư mục media, kể cả thư mục con, để Host chọn thay vì gõ đường dẫn.
    public LibraryFolder ListMediaFolder()
    {
        var root = new DirectoryInfo(Path.GetFullPath(MediaRoot));
        if (!root.Exists)
        {
            return new LibraryFolder([], Truncated: false);
        }

        var options = new EnumerationOptions
        {
            RecurseSubdirectories = true,
            IgnoreInaccessible = true,
            // Bỏ qua link để thư mục trỏ vòng không làm lượt quét chạy mãi.
            AttributesToSkip = FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint,
        };
        var found = root.EnumerateFiles("*", options)
            .Where(file => MediaFileExtensions.Contains(file.Extension))
            .Take(MaxFolderFiles + 1)
            .ToList();
        var files = found
            .Take(MaxFolderFiles)
            .Select(file => new LibraryFolderFile(
                file.FullName,
                Path.GetRelativePath(root.FullName, file.FullName).Replace('\\', '/'),
                file.Length,
                ModifiedAtMsOf(file)))
            .OrderBy(file => file.Name, StringComparer.OrdinalIgnoreCase)
            .ToArray();
        return new LibraryFolder(files, Truncated: found.Count > MaxFolderFiles);
    }

    private static long ModifiedAtMsOf(FileInfo file) =>
        new DateTimeOffset(file.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();

    // Mọi Media Analysis mới nhất đã lưu trong library để Host chọn làm Source khi tạo/đổi trong Room (#35).
    public async Task<IReadOnlyList<MediaAnalysis>> ListLibraryFilesAsync(CancellationToken ct)
    {
        var rows = await repository.ListAllPathsAsync(ct);
        var byPath = new Dictionary<string, MediaAnalysis>(StringComparer.Ordinal);
        foreach (var row in rows)
        {
            if (JsonSerializer.Deserialize<MediaAnalysis>(row.ResultJson, Json) is not { } item)
            {
                continue;
            }

            if (!byPath.TryGetValue(item.Path, out var existing) || item.AnalyzedAtMs > existing.AnalyzedAtMs)
            {
                byPath[item.Path] = item;
            }
        }

        return byPath.Values.OrderBy(a => a.Path, StringComparer.Ordinal).ToArray();
    }

    // Tra nhanh bản tóm tắt Media Analysis mới nhất từ beko.db khi Host chọn một Media File từ library (#35).
    public async Task<SourceMediaSummary?> FindLatestSummaryAsync(string? path, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(path))
        {
            return null;
        }

        var list = await ListAsync(path.Trim(), ct);
        return RoomSourcePolicy.SummaryFromAnalysis(list.Count > 0 ? list[0] : null);
    }

    // Khoá nhận ra "file không đổi": đường dẫn + kích thước + mtime, cùng ba thứ media server dùng.
    public static string FileKeyOf(string path, long sizeBytes, long modifiedAtMs)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes($"{path}|{sizeBytes}|{modifiedAtMs}"));
        return Convert.ToHexStringLower(hash)[..32];
    }

    // Chỉ nhận đường dẫn nằm trong thư mục media của instance (chặn ".." và đường dẫn tuyệt đối lạ).
    public string? ResolveInsideRoot(string path)
    {
        var root = Path.GetFullPath(MediaRoot);
        var candidate = Path.IsPathRooted(path) ? Path.GetFullPath(path) : Path.GetFullPath(Path.Combine(root, path));
        var relative = Path.GetRelativePath(root, candidate);
        if (relative.StartsWith("..", StringComparison.Ordinal) || Path.IsPathRooted(relative))
        {
            return null;
        }

        return candidate;
    }

    private static AnalysisOperationResult Failed(int status, string code, string message) =>
        new(status, null, new ApiErrorResponse(code, message));

    // LoggerMessage nguồn sinh: nhanh hơn và không cấp phát khi không bật log (CA1848).
    private static readonly Action<ILogger, string, string, string, Exception?> LogAnalysisFailed =
        LoggerMessage.Define<string, string, string>(
            LogLevel.Warning,
            new EventId(1, "MediaAnalysisFailed"),
            "Media Analysis thất bại cho {Path}: {Code} {Message}");

    private static readonly Action<ILogger, string, string, Exception?> LogMediaServerUnreachable =
        LoggerMessage.Define<string, string>(
            LogLevel.Warning,
            new EventId(2, "MediaServerUnreachable"),
            "Không gọi được media server để phân tích {Path}: {Message}");
}
