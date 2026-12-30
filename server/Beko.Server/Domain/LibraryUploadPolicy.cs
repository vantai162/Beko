using System.Text;

namespace Beko.Server.Domain;

// Luật cho Media File tải lên từ trình duyệt (#58).
public static class LibraryUploadPolicy
{
    // Chừa chỗ cho beko.db và cache fMP4 (khoảng 900 MB mỗi Room, ADR 0003) khi chúng cùng ổ với phim.
    public const long ReservedFreeBytes = 2_000_000_000;

    // Giới hạn tên file của ext4 và APFS, tính theo byte UTF-8.
    private const int MaxNameBytes = 255;

    // Windows cấm các ký tự này, mà thư mục media có thể mount từ Windows vào container Linux.
    private const string ForbiddenNameChars = "/\\:*?\"<>|";

    // Đổi cùng MEDIA_FILE_EXTENSIONS ở web/src/lib/libraryUpload.ts.
    private static readonly HashSet<string> MediaFileExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp4", ".m4v", ".mkv", ".webm", ".mov", ".avi", ".ts", ".m2ts",
    };

    public static bool IsMediaFile(string name) => MediaFileExtensions.Contains(Path.GetExtension(name));

    // null là tên dùng được. Tên đi thẳng vào đường dẫn trên server nên không được chứa thư mục.
    public static string? NameError(string? name)
    {
        if (string.IsNullOrWhiteSpace(name) || name.StartsWith('.') || name != name.Trim())
        {
            return "Tên file trống, bắt đầu bằng dấu chấm, hoặc có khoảng trắng ở đầu hay cuối.";
        }

        if (name.Any(c => char.IsControl(c) || ForbiddenNameChars.Contains(c, StringComparison.Ordinal)))
        {
            return $"Tên file không được chứa các ký tự {ForbiddenNameChars}";
        }

        if (Encoding.UTF8.GetByteCount(name) > MaxNameBytes)
        {
            return "Tên file quá dài.";
        }

        return IsMediaFile(name) ? null : "Chỉ nhận file video: " + string.Join(", ", MediaFileExtensions.Order());
    }

    public static long MaxUploadBytes(long freeBytes) => Math.Max(0, freeBytes - ReservedFreeBytes);
}
