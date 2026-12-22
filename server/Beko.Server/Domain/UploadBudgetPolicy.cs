using System.Globalization;

namespace Beko.Server.Domain;

// Upload mà coordinator dùng để cấp ngân sách: do admin khai, hoặc đo on-demand bằng scripts/upload-probe.mjs.
public static class UploadSources
{
    public const string Declared = "declared";
    public const string Measured = "measured";

    public static readonly string[] All = [Declared, Measured];
}

// Lý do hết ngân sách, gửi kèm khi hạ Variant hoặc Degrade then Skip. Không gây Wait (quality.md §24).
public static class BudgetDegradeReasons
{
    public const string ServerLoad = "serverLoad";
}

public sealed record BudgetDegradeDecision(
    bool Degrade,
    string Action,
    string Reason,
    string Message);

// Khi upload đã hết: không bắt Viewer chờ; dùng Variant đang chạy nhẹ hơn hoặc Degrade then Skip, kèm lý do.
public static class UploadBudgetPolicy
{
    public const string ActionUseLighterVariant = "useLighterVariant";
    public const string ActionDegradeThenSkip = "degradeThenSkip";

    public static BudgetDegradeDecision ResolveBudgetDegrade(
        double totalUploadMbps,
        double usedUploadMbps,
        bool lighterVariantAvailable,
        bool degradeAllowed)
    {
        if (usedUploadMbps < totalUploadMbps - 1e-9)
        {
            return new BudgetDegradeDecision(false, "none", "", "");
        }

        var action = lighterVariantAvailable && degradeAllowed
            ? ActionUseLighterVariant
            : ActionDegradeThenSkip;
        var message = action == ActionUseLighterVariant
            ? string.Create(
                CultureInfo.InvariantCulture,
                $"Server đang dùng {usedUploadMbps:0.##}/{totalUploadMbps:0.##} Mbit/s upload: bạn sẽ dùng Variant nhẹ hơn đang chạy, không phải chờ.")
            : string.Create(
                CultureInfo.InvariantCulture,
                $"Server đang dùng {usedUploadMbps:0.##}/{totalUploadMbps:0.##} Mbit/s upload: không có Variant nhẹ hơn, Degrade then Skip sẽ lo (không chờ).");

        return new BudgetDegradeDecision(true, action, BudgetDegradeReasons.ServerLoad, message);
    }

    // Admin override luôn thắng; nếu không có thì dùng kết quả đo gần nhất; cuối cùng là giá trị khai/env ban đầu.
    public static double ResolveEffectiveUploadMbps(
        double configuredMbps,
        double? adminOverrideMbps,
        double? measuredMbps)
    {
        if (adminOverrideMbps is { } overridden && IsValid(overridden))
        {
            return overridden;
        }
        if (measuredMbps is { } measured && IsValid(measured))
        {
            return measured;
        }
        return IsValid(configuredMbps) ? configuredMbps : InstanceDefaults.DefaultTotalUploadMbps;
    }

    private static bool IsValid(double mbps) =>
        double.IsFinite(mbps) && mbps > 0;
}
