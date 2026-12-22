using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class UploadBudgetPolicyTests
{
    [Fact]
    public void AdminOverrideBeatsMeasuredWhichBeatsConfigured()
    {
        Assert.Equal(80, UploadBudgetPolicy.ResolveEffectiveUploadMbps(100, 80, 60));
        Assert.Equal(60, UploadBudgetPolicy.ResolveEffectiveUploadMbps(100, null, 60));
        Assert.Equal(100, UploadBudgetPolicy.ResolveEffectiveUploadMbps(100, null, null));
        Assert.Equal(100, UploadBudgetPolicy.ResolveEffectiveUploadMbps(100, double.NaN, -1));
    }

    [Fact]
    public void BudgetExhaustedUsesLighterVariantAndNeverWaits()
    {
        var decision = UploadBudgetPolicy.ResolveBudgetDegrade(100, 100, lighterVariantAvailable: true, degradeAllowed: true);

        Assert.True(decision.Degrade);
        Assert.Equal(UploadBudgetPolicy.ActionUseLighterVariant, decision.Action);
        Assert.Equal(BudgetDegradeReasons.ServerLoad, decision.Reason);
        Assert.Contains("không phải chờ", decision.Message);
    }

    [Fact]
    public void NoLighterVariantOrDegradeDisabledFallsBackToDegradeThenSkip()
    {
        var noVariant = UploadBudgetPolicy.ResolveBudgetDegrade(100, 120, false, true);
        Assert.Equal(UploadBudgetPolicy.ActionDegradeThenSkip, noVariant.Action);
        Assert.Equal(BudgetDegradeReasons.ServerLoad, noVariant.Reason);

        var optedOut = UploadBudgetPolicy.ResolveBudgetDegrade(100, 120, true, false);
        Assert.Equal(UploadBudgetPolicy.ActionDegradeThenSkip, optedOut.Action);
    }

    [Fact]
    public void WithinBudgetDoesNotDegrade()
    {
        var decision = UploadBudgetPolicy.ResolveBudgetDegrade(100, 99.9, false, false);
        Assert.False(decision.Degrade);
        Assert.Equal("none", decision.Action);
    }
}
