using System.Security.Cryptography;
using System.Text;

namespace Beko.Server.Domain;

// Quy ước danh tính Viewer và mã mời không đoán được (user-journey.md mục 9, 10; sync-policy.md mục 16).
public static class RoomIdentity
{
    // 128-bit token ngẫu nhiên mật mã làm bí mật duy nhất trong link mời (user-journey.md mục 9).
    public const int InviteCodeRandomBytes = 16;

    // 192-bit token ngẫu nhiên giữ danh tính trình duyệt của Viewer khi vào lại (sync-policy.md mục 16).
    public const int ViewerTokenRandomBytes = 24;

    // Lựa chọn UX: giới hạn độ dài tên hiển thị để thẻ Viewer gọn trong giao diện nhóm 4-5 người.
    public const int MaxDisplayNameLength = 40;

    public const string DefaultGuestDisplayName = "Viewer";

    // ADR 0002 / state-persistence.md: chỉ lưu SHA-256 hex thường của token Viewer xuống SQLite, không lưu raw token.
    public static string HashViewerToken(string token)
    {
        ArgumentException.ThrowIfNullOrEmpty(token);
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(token));
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    public static bool FixedTimeHashEquals(string expectedHash, string candidateHash)
    {
        if (string.IsNullOrEmpty(expectedHash) || string.IsNullOrEmpty(candidateHash))
        {
            return false;
        }

        return CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(expectedHash),
            Encoding.UTF8.GetBytes(candidateHash));
    }

    // Gợi ý user-journey.md: tên trùng trong cùng Room được thêm hậu tố "Lan (2)", "Lan (3)"...
    public static string ResolveUniqueDisplayName(string? requestedDisplayName, IEnumerable<string> existingNames)
    {
        ArgumentNullException.ThrowIfNull(existingNames);

        var trimmed = string.IsNullOrWhiteSpace(requestedDisplayName)
            ? DefaultGuestDisplayName
            : string.Join(' ', requestedDisplayName.Trim().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        var baseName = trimmed.Length <= MaxDisplayNameLength ? trimmed : trimmed[..MaxDisplayNameLength].TrimEnd();
        if (string.IsNullOrEmpty(baseName))
        {
            baseName = DefaultGuestDisplayName;
        }

        var taken = new HashSet<string>(existingNames, StringComparer.OrdinalIgnoreCase);
        if (!taken.Contains(baseName))
        {
            return baseName;
        }

        for (var suffix = 2; ; suffix++)
        {
            var tag = $" ({suffix})";
            var maxPrefixLength = Math.Max(1, MaxDisplayNameLength - tag.Length);
            var prefix = baseName.Length <= maxPrefixLength ? baseName : baseName[..maxPrefixLength].TrimEnd();
            var candidate = $"{prefix}{tag}";
            if (!taken.Contains(candidate))
            {
                return candidate;
            }
        }
    }
}
