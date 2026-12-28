using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Beko.Server.Domain;

public sealed record AdminAuthCheckResult(
    bool Succeeded,
    string Code,
    string Message,
    int RemainingAttempts,
    long? LockedUntilMs,
    long? RetryAfterMs);

public sealed record IssuedAdminToken(string Token, long ExpiresAtMs);

public static class AdminPasswordPolicy
{
    private const string TokenSigningContext = "beko-admin-session-v1:";

    // Thông báo in ra khi từ chối khởi động (#77); null là mật khẩu dùng được.
    public static string? StartupError(string? configuredPassword) => string.IsNullOrWhiteSpace(configuredPassword)
        ? "Coordinator không khởi động: chưa đặt admin password. Đặt biến môi trường BEKO_ADMIN_PASSWORD rồi chạy lại."
        : null;

    public static bool VerifyPassword(string? providedPassword, string configuredPassword)
    {
        if (string.IsNullOrEmpty(providedPassword) || string.IsNullOrEmpty(configuredPassword))
        {
            return false;
        }

        // Hash về cùng độ dài 32 byte trước khi so sánh thời gian hằng để không lộ độ dài mật khẩu.
        var providedHash = SHA256.HashData(Encoding.UTF8.GetBytes(providedPassword));
        var expectedHash = SHA256.HashData(Encoding.UTF8.GetBytes(configuredPassword));
        return CryptographicOperations.FixedTimeEquals(providedHash, expectedHash);
    }

    public static IssuedAdminToken IssueToken(string configuredPassword, long nowMs, long ttlMs = InstanceDefaults.AdminSessionTtlMs)
    {
        if (string.IsNullOrEmpty(configuredPassword))
        {
            throw new ArgumentException("Configured admin password must not be empty.", nameof(configuredPassword));
        }

        var expiresAtMs = nowMs + ttlMs;
        var nonce = Convert.ToBase64String(RandomNumberGenerator.GetBytes(16))
            .TrimEnd('=')
            .Replace('+', '-')
            .Replace('/', '_');
        var payload = $"{expiresAtMs.ToString(CultureInfo.InvariantCulture)}.{nonce}";
        var signature = ComputeTokenSignature(configuredPassword, payload);
        return new IssuedAdminToken($"{payload}.{signature}", expiresAtMs);
    }

    public static bool TryVerifyToken(string? token, string configuredPassword, long nowMs, out long expiresAtMs)
    {
        expiresAtMs = 0;
        if (string.IsNullOrWhiteSpace(token) || string.IsNullOrEmpty(configuredPassword))
        {
            return false;
        }

        var parts = token.Split('.');
        if (parts.Length != 3)
        {
            return false;
        }

        if (!long.TryParse(parts[0], NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedExpiry))
        {
            return false;
        }

        if (parsedExpiry <= nowMs)
        {
            return false;
        }

        var payload = $"{parts[0]}.{parts[1]}";
        var expectedSig = ComputeTokenSignature(configuredPassword, payload);
        var actualBytes = Encoding.UTF8.GetBytes(parts[2]);
        var expectedBytes = Encoding.UTF8.GetBytes(expectedSig);
        if (actualBytes.Length != expectedBytes.Length ||
            !CryptographicOperations.FixedTimeEquals(actualBytes, expectedBytes))
        {
            return false;
        }

        expiresAtMs = parsedExpiry;
        return true;
    }

    private static string ComputeTokenSignature(string configuredPassword, string payload)
    {
        var secretKey = SHA256.HashData(Encoding.UTF8.GetBytes($"{TokenSigningContext}{configuredPassword}"));
        var mac = HMACSHA256.HashData(secretKey, Encoding.UTF8.GetBytes(payload));
        return Convert.ToBase64String(mac)
            .TrimEnd('=')
            .Replace('+', '-')
            .Replace('/', '_');
    }
}

public sealed class AdminAttemptTracker(
    int maxFailedAttempts = InstanceDefaults.AdminMaxFailedAttempts,
    long failureWindowMs = InstanceDefaults.AdminFailureWindowMs,
    long lockoutDurationMs = InstanceDefaults.AdminLockoutDurationMs)
{
    private readonly Dictionary<string, CallerState> _callers = new(StringComparer.Ordinal);

    private sealed class CallerState
    {
        public Queue<long> FailureTimestampsMs { get; } = new();
        public long? LockedUntilMs { get; set; }
    }

    public AdminAuthCheckResult EvaluateAttempt(string callerKey, bool credentialValid, long nowMs)
    {
        if (!_callers.TryGetValue(callerKey, out var state))
        {
            state = new CallerState();
            _callers[callerKey] = state;
        }

        if (state.LockedUntilMs is long lockedUntil && nowMs < lockedUntil)
        {
            var retryAfterMs = lockedUntil - nowMs;
            return new AdminAuthCheckResult(
                false,
                "admin_rate_limited",
                $"Nhập sai quá {maxFailedAttempts} lần. Vui lòng thử lại sau {Math.Ceiling(retryAfterMs / 1000.0)} giây.",
                0,
                lockedUntil,
                retryAfterMs);
        }

        if (state.LockedUntilMs is long expiredLock && nowMs >= expiredLock)
        {
            state.LockedUntilMs = null;
            state.FailureTimestampsMs.Clear();
        }

        if (credentialValid)
        {
            state.FailureTimestampsMs.Clear();
            state.LockedUntilMs = null;
            return new AdminAuthCheckResult(true, "ok", string.Empty, maxFailedAttempts, null, null);
        }

        while (state.FailureTimestampsMs.Count > 0 &&
               nowMs - state.FailureTimestampsMs.Peek() >= failureWindowMs)
        {
            state.FailureTimestampsMs.Dequeue();
        }

        state.FailureTimestampsMs.Enqueue(nowMs);
        var remaining = Math.Max(0, maxFailedAttempts - state.FailureTimestampsMs.Count);
        if (remaining == 0)
        {
            var newLockedUntil = nowMs + lockoutDurationMs;
            state.LockedUntilMs = newLockedUntil;
            return new AdminAuthCheckResult(
                false,
                "admin_rate_limited",
                $"Sai admin password quá {maxFailedAttempts} lần. Tạm khoá thử lại trong {lockoutDurationMs / 60_000} phút.",
                0,
                newLockedUntil,
                lockoutDurationMs);
        }

        return new AdminAuthCheckResult(
            false,
            "invalid_admin_password",
            $"Sai admin password. Còn {remaining} lần thử trước khi bị tạm khoá.",
            remaining,
            null,
            null);
    }
}
