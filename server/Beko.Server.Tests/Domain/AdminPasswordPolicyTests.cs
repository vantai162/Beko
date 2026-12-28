using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class AdminPasswordPolicyTests
{
    [Fact]
    public void LocksOutCallerAfterMaxFailedAttemptsAndRejectsEvenCorrectPasswordUntilExpiry()
    {
        var tracker = new AdminAttemptTracker(maxFailedAttempts: 3, failureWindowMs: 60_000, lockoutDurationMs: 120_000);
        const long startMs = 1_765_000_000_000;

        var firstFail = tracker.EvaluateAttempt("192.168.1.10", credentialValid: false, startMs);
        Assert.False(firstFail.Succeeded);
        Assert.Equal("invalid_admin_password", firstFail.Code);
        Assert.Equal(2, firstFail.RemainingAttempts);

        var secondFail = tracker.EvaluateAttempt("192.168.1.10", credentialValid: false, startMs + 1_000);
        Assert.Equal(1, secondFail.RemainingAttempts);

        var thirdFail = tracker.EvaluateAttempt("192.168.1.10", credentialValid: false, startMs + 2_000);
        Assert.False(thirdFail.Succeeded);
        Assert.Equal("admin_rate_limited", thirdFail.Code);
        Assert.Equal(0, thirdFail.RemainingAttempts);
        Assert.Equal(startMs + 2_000 + 120_000, thirdFail.LockedUntilMs);

        // Ngay cả mật khẩu đúng vẫn bị từ chối khi còn trong thời gian khoá.
        var validWhileLocked = tracker.EvaluateAttempt("192.168.1.10", credentialValid: true, startMs + 30_000);
        Assert.False(validWhileLocked.Succeeded);
        Assert.Equal("admin_rate_limited", validWhileLocked.Code);

        // Caller khác không bị ảnh hưởng bởi đợt khoá của caller đầu.
        var otherCaller = tracker.EvaluateAttempt("192.168.1.11", credentialValid: true, startMs + 30_000);
        Assert.True(otherCaller.Succeeded);

        // Sau khi hết lockout, mật khẩu đúng đi qua và xoá chuỗi lỗi.
        var afterExpiry = tracker.EvaluateAttempt("192.168.1.10", credentialValid: true, startMs + 2_000 + 120_000);
        Assert.True(afterExpiry.Succeeded);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void RefusesToStartWithoutAnAdminPasswordAndNamesTheVariable(string? configured)
    {
        Assert.Contains("BEKO_ADMIN_PASSWORD", AdminPasswordPolicy.StartupError(configured), StringComparison.Ordinal);
        Assert.Null(AdminPasswordPolicy.StartupError("test-admin-secret"));
    }

    [Fact]
    public void IssuedAdminTokenValidatesUntilExpiryAndInvalidatesWhenPasswordChanges()
    {
        const long nowMs = 1_765_000_000_000;
        var issued = AdminPasswordPolicy.IssueToken("secret-pass-1", nowMs, ttlMs: 10_000);

        Assert.DoesNotContain("secret-pass-1", issued.Token, StringComparison.Ordinal);
        Assert.True(AdminPasswordPolicy.TryVerifyToken(issued.Token, "secret-pass-1", nowMs + 5_000, out var exp));
        Assert.Equal(nowMs + 10_000, exp);

        // Quá TTL -> hết hạn.
        Assert.False(AdminPasswordPolicy.TryVerifyToken(issued.Token, "secret-pass-1", nowMs + 10_000, out _));

        // Đổi BEKO_ADMIN_PASSWORD trên server -> token đã nhớ bị vô hiệu ngay.
        Assert.False(AdminPasswordPolicy.TryVerifyToken(issued.Token, "secret-pass-2", nowMs + 1_000, out _));
    }
}
