using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class RoomSourcePolicyTests
{
    [Fact]
    public void KeepsOverviewPriorityOrderForSources()
    {
        Assert.Equal(
            [SourceKinds.MediaFile, SourceKinds.ExternalUrl, SourceKinds.VirtualBrowser, SourceKinds.HostScreen],
            RoomSourcePolicy_ExpectedOrder());
    }

    private static string[] RoomSourcePolicy_ExpectedOrder() => [.. SourceKinds.Ordered];

    [Fact]
    public void AllowsHostToChooseDeliveryModeOnlyForMediaFileAndFixesOtherSourcesWithReasons()
    {
        Assert.True(RoomSourcePolicy.CanChooseDeliveryMode(SourceKinds.MediaFile));
        Assert.Equal(DeliveryModes.ClientPlayback, RoomSourcePolicy.ResolveSelection(SourceKinds.MediaFile, null, null, null).Spec!.DeliveryMode);
        Assert.Equal(DeliveryModes.ServerStream, RoomSourcePolicy.ResolveSelection(SourceKinds.MediaFile, DeliveryModes.ServerStream, null, null).Spec!.DeliveryMode);

        var fixedCases = new (string Source, string ExpectedMode, string RejectedMode)[]
        {
            (SourceKinds.ExternalUrl, DeliveryModes.ClientPlayback, DeliveryModes.ServerStream),
            (SourceKinds.VirtualBrowser, DeliveryModes.ServerStream, DeliveryModes.ClientPlayback),
            (SourceKinds.HostScreen, DeliveryModes.ServerStream, DeliveryModes.ClientPlayback),
        };

        foreach (var (source, expectedMode, rejectedMode) in fixedCases)
        {
            Assert.False(RoomSourcePolicy.CanChooseDeliveryMode(source));
            var defaulted = RoomSourcePolicy.ResolveSelection(source, null, null, null);
            Assert.True(defaulted.Succeeded);
            Assert.Equal(expectedMode, defaulted.Spec!.DeliveryMode);

            var rejected = RoomSourcePolicy.ResolveSelection(source, rejectedMode, null, null);
            Assert.False(rejected.Succeeded);
            Assert.Equal("invalid_delivery_mode", rejected.ErrorCode);
            Assert.False(string.IsNullOrWhiteSpace(rejected.ErrorMessage));
            Assert.Equal(RoomSourcePolicy.FixedDeliveryModeReason(source), rejected.ErrorMessage);
        }
    }

    [Fact]
    public void SetsDefaultSyncPolicyAndLocksWaitForAllInInteractiveMode()
    {
        Assert.Equal(SyncPolicies.WaitForAll, RoomSourcePolicy.DefaultSyncPolicy(SourceKinds.MediaFile));
        Assert.Equal(SyncPolicies.WaitForAll, RoomSourcePolicy.DefaultSyncPolicy(SourceKinds.ExternalUrl));
        Assert.Equal(SyncPolicies.DegradeThenSkip, RoomSourcePolicy.DefaultSyncPolicy(SourceKinds.VirtualBrowser));
        Assert.Equal(SyncPolicies.DegradeThenSkip, RoomSourcePolicy.DefaultSyncPolicy(SourceKinds.HostScreen));

        Assert.True(RoomSourcePolicy.IsSyncPolicyAllowed(SourceKinds.VirtualBrowser, PlayoutPriorities.Synchronized, SyncPolicies.WaitForAll));
        Assert.False(RoomSourcePolicy.IsSyncPolicyAllowed(SourceKinds.VirtualBrowser, PlayoutPriorities.Interactive, SyncPolicies.WaitForAll));
        Assert.True(RoomSourcePolicy.IsSyncPolicyAllowed(SourceKinds.HostScreen, PlayoutPriorities.Interactive, SyncPolicies.DegradeThenSkip));
        Assert.False(RoomSourcePolicy.IsSyncPolicyAllowed(SourceKinds.HostScreen, PlayoutPriorities.Interactive, SyncPolicies.WaitForAll));
    }
}
