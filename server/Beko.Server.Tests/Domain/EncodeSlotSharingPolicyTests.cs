using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class EncodeSlotSharingPolicyTests
{
    [Fact]
    public void FreeSlotMeansNoSharing()
    {
        var decision = EncodeSlotSharingPolicy.Resolve(1, roomHasRunningVariant: true, viewerCanUseRunningVariant: true, degradeAllowed: true);

        Assert.Equal(EncodeSharingActions.None, decision.Action);
        Assert.False(decision.SharesExisting);
    }

    [Fact]
    public void FullSlotsShareARunningVariantInsteadOfMakingTheViewerWait()
    {
        var decision = EncodeSlotSharingPolicy.Resolve(0, roomHasRunningVariant: true, viewerCanUseRunningVariant: true, degradeAllowed: true);

        Assert.Equal(EncodeSharingActions.ShareRunningVariant, decision.Action);
        Assert.True(decision.SharesExisting);
        Assert.Equal(EncodeSlotSharingPolicy.ReasonServerLoad, decision.Reason);
    }

    [Fact]
    public void SharesWhenCapabilityIsStillUnknownBecauseTheMediaServerChecksItLast()
    {
        var decision = EncodeSlotSharingPolicy.Resolve(0, roomHasRunningVariant: true, viewerCanUseRunningVariant: null, degradeAllowed: true);

        Assert.Equal(EncodeSharingActions.ShareRunningVariant, decision.Action);
    }

    [Fact]
    public void CannotShareWhenTheViewerCannotDecodeTheRunningVariant()
    {
        var decision = EncodeSlotSharingPolicy.Resolve(0, roomHasRunningVariant: true, viewerCanUseRunningVariant: false, degradeAllowed: true);

        Assert.Equal(EncodeSharingActions.DegradeThenSkip, decision.Action);
        Assert.Equal(EncodeSlotSharingPolicy.ReasonServerLoad, decision.Reason);
    }

    [Fact]
    public void ViewerWhoRefusedDegradeIsSkippedRatherThanDowngraded()
    {
        var decision = EncodeSlotSharingPolicy.Resolve(0, roomHasRunningVariant: false, viewerCanUseRunningVariant: false, degradeAllowed: false);

        Assert.Equal(EncodeSharingActions.Skip, decision.Action);
        Assert.Contains("tắt cho tạm hạ", decision.Message);
    }

    [Fact]
    public void DescribesVariantByItsRealSpecs()
    {
        Assert.Equal("1080p23.976 h265", EncodeSlotSharingPolicy.DescribeVariant(1080, 23.976, "h265"));
    }
}
