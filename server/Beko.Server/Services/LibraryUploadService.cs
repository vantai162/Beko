using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Services;

public sealed record LibraryUploadResult(int HttpStatusCode, LibraryFolderFile? Payload, ApiErrorResponse? Error);

// Nhận Media File từ trình duyệt vào thư mục media (#58). Ghi vào file tạm ẩn rồi đổi tên khi đủ, nên library không bao giờ
// thấy file dở; không ghi đè file đã có vì có thể đang phát trong một Room.
public sealed class LibraryUploadService(MediaAnalysisService library)
{
    private const string TempPrefix = ".beko-upload-";

    // FileStream mặc định 4 KB: file vài GB thành hàng triệu lần ghi.
    private const int CopyBufferBytes = 1024 * 1024;

    private string? LockedReason()
    {
        if (!Directory.Exists(library.MediaRoot))
        {
            return $"Không thấy thư mục media của instance ({library.MediaRoot}).";
        }

        try
        {
            using var probe = CreateTemp(FileOptions.DeleteOnClose, out _);
            return null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return $"Beko không có quyền ghi vào thư mục media ({library.MediaRoot}). Chép file thẳng vào thư mục đó, " +
                   "hoặc cho phép ghi (xem README).";
        }
    }

    public LibraryUploadLimits Limits() => LockedReason() is { } locked
        ? new LibraryUploadLimits(locked, 0)
        : new LibraryUploadLimits(null, MaxUploadBytes());

    private long MaxUploadBytes() =>
        LibraryUploadPolicy.MaxUploadBytes(DiskSpace.AvailableBytes(library.MediaRoot));

    public async Task<LibraryUploadResult> SaveAsync(string? name, long? sizeBytes, Stream body, CancellationToken ct)
    {
        if (LibraryUploadPolicy.NameError(name) is { } nameError)
        {
            return Failed(StatusCodes.Status400BadRequest, "invalid_file_name", nameError);
        }

        if (sizeBytes is not > 0)
        {
            return Failed(StatusCodes.Status400BadRequest, "empty_file", "File trống hoặc không rõ dung lượng.");
        }

        if (LockedReason() is { } locked)
        {
            return Failed(StatusCodes.Status403Forbidden, "media_root_read_only", locked);
        }

        var target = Path.Combine(Path.GetFullPath(library.MediaRoot), name!);
        if (Path.Exists(target))
        {
            return NameTaken();
        }

        if (sizeBytes > MaxUploadBytes())
        {
            return Failed(StatusCodes.Status507InsufficientStorage, "disk_full", "Ổ đĩa của server không đủ chỗ cho file này.");
        }

        string? temp = null;
        try
        {
            await using (var file = CreateTemp(FileOptions.Asynchronous, out temp))
            {
                await body.CopyToAsync(file, CopyBufferBytes, ct);
            }

            File.Move(temp, target, overwrite: false);
            return new LibraryUploadResult(StatusCodes.Status201Created, library.DescribeFile(new FileInfo(target)), null);
        }
        catch (IOException) when (!ct.IsCancellationRequested)
        {
            return File.Exists(target)
                ? NameTaken()
                : Failed(
                    StatusCodes.Status500InternalServerError,
                    "upload_failed",
                    "Tải lên bị ngắt hoặc server không ghi được file. Thử lại.");
        }
        finally
        {
            if (temp is not null)
            {
                File.Delete(temp);
            }
        }
    }

    // Coordinator bị tắt đột ngột giữa lúc nhận file thì file tạm còn lại; gọi lúc khởi động, khi chưa có lượt tải nào.
    public void DeleteLeftovers()
    {
        if (!Directory.Exists(library.MediaRoot))
        {
            return;
        }

        try
        {
            foreach (var path in Directory.EnumerateFiles(library.MediaRoot, TempPrefix + "*").ToArray())
            {
                File.Delete(path);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Thư mục chỉ đọc thì cũng không có file tạm của Beko.
        }
    }

    private FileStream CreateTemp(FileOptions options, out string path)
    {
        path = Path.Combine(library.MediaRoot, TempPrefix + Guid.NewGuid().ToString("N"));
        return new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, CopyBufferBytes, options);
    }

    private static LibraryUploadResult NameTaken() => Failed(
        StatusCodes.Status409Conflict,
        "file_exists",
        "Thư mục media đã có file trùng tên. Đổi tên file rồi tải lại.");

    private static LibraryUploadResult Failed(int status, string code, string message) =>
        new(status, null, new ApiErrorResponse(code, message));
}
