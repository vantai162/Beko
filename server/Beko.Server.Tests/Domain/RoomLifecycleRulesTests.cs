using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class RoomLifecycleRulesTests
{
    [Fact]
    public void RestoresPausedAnchorDirectly()
    {
        var restored = RoomLifecycleRules.RestoreAnchorOnStartup(
            anchorPositionMs: 42_500,
            anchorAtServerMs: 1_000_000,
            playing: false,
            lastAliveMs: 1_020_000,
            durationMs: 120_000,
            nowMs: 2_000_000);

        Assert.Equal(new Anchor(42_500, 2_000_000, Playing: false), restored);
    }

    [Fact]
    public void ExtrapolatesPlayingAnchorUsingLastAliveMsAndClampsToDuration()
    {
        var inBounds = RoomLifecycleRules.RestoreAnchorOnStartup(
            anchorPositionMs: 10_000,
            anchorAtServerMs: 1_000_000,
            playing: true,
            lastAliveMs: 1_007_500,
            durationMs: 60_000,
            nowMs: 2_000_000);
        Assert.Equal(new Anchor(17_500, 2_000_000, Playing: false), inBounds);

        var clamped = RoomLifecycleRules.RestoreAnchorOnStartup(
            anchorPositionMs: 55_000,
            anchorAtServerMs: 1_000_000,
            playing: true,
            lastAliveMs: 1_020_000,
            durationMs: 60_000,
            nowMs: 2_000_000);
        Assert.Equal(new Anchor(60_000, 2_000_000, Playing: false), clamped);

        var scheduledFutureCommand = RoomLifecycleRules.RestoreAnchorOnStartup(
            anchorPositionMs: 12_000,
            anchorAtServerMs: 1_005_000,
            playing: true,
            lastAliveMs: 1_002_000,
            durationMs: 60_000,
            nowMs: 2_000_000);
        Assert.Equal(new Anchor(12_000, 2_000_000, Playing: false), scheduledFutureCommand);
    }

    [Fact]
    public void PausesEmptyRoomAtCurrentPositionWithoutGoingBackwardsBeforeScheduledStart()
    {
        var playing = new Anchor(10_000, 1_000, Playing: true);
        Assert.Equal(new Anchor(14_000, 5_000, Playing: false), RoomLifecycleRules.PauseEmptyRoomAnchor(playing, 60_000, 5_000));
        Assert.Equal(new Anchor(10_000, 800, Playing: false), RoomLifecycleRules.PauseEmptyRoomAnchor(playing, 60_000, 800));
        Assert.Equal(new Anchor(60_000, 90_000, Playing: false), RoomLifecycleRules.PauseEmptyRoomAnchor(playing, 60_000, 90_000));
        Assert.Null(RoomLifecycleRules.PauseEmptyRoomAnchor(new Anchor(10_000, 1_000, Playing: false), 60_000, 5_000));
    }

    [Fact]
    public void ExpiresOnlyEmptyRoomsPastConfiguredDeadline()
    {
        Assert.False(RoomLifecycleRules.ShouldExpireRoom(1_000, onlineViewerCount: 1, expiryMs: 5_000, nowMs: 10_000));
        Assert.False(RoomLifecycleRules.ShouldExpireRoom(1_000, onlineViewerCount: 0, expiryMs: 5_000, nowMs: 5_999));
        Assert.True(RoomLifecycleRules.ShouldExpireRoom(1_000, onlineViewerCount: 0, expiryMs: 5_000, nowMs: 6_000));
        Assert.False(RoomLifecycleRules.ShouldExpireRoom(1_000, onlineViewerCount: 0, expiryMs: 0, nowMs: 99_999));
    }

    [Fact]
    public void DetectsEndOfMediaWithinToleranceOrPastDuration()
    {
        var playing = new Anchor(58_500, 1_000, Playing: true);
        Assert.False(RoomLifecycleRules.ShouldEndMediaAt(playing, SourceKinds.MediaFile, 60_000, nowMs: 2_499));
        Assert.True(RoomLifecycleRules.ShouldEndMediaAt(playing, SourceKinds.MediaFile, 60_000, nowMs: 2_500));
        Assert.False(RoomLifecycleRules.ShouldEndMediaAt(playing, SourceKinds.VirtualBrowser, 60_000, nowMs: 3_000));

        Assert.True(RoomLifecycleRules.CanAcceptMediaEndedReport(playing, SourceKinds.MediaFile, 60_000, nowMs: 1_000));
        Assert.False(RoomLifecycleRules.CanAcceptMediaEndedReport(new Anchor(10_000, 1_000, true), SourceKinds.MediaFile, 60_000, nowMs: 1_000));
        Assert.True(RoomLifecycleRules.CanAcceptMediaEndedReport(playing, SourceKinds.ExternalUrl, null, nowMs: 1_000));
        Assert.False(RoomLifecycleRules.CanAcceptMediaEndedReport(new Anchor(10_000, 1_000, false), SourceKinds.ExternalUrl, null, nowMs: 1_000));
        Assert.False(RoomLifecycleRules.CanAcceptMediaEndedReport(playing, SourceKinds.HostScreen, 60_000, nowMs: 2_600));
    }

    [Fact]
    public void SanitizesLiveSourcesAcrossRestartWhilePreservingMediaFileAndExternalUrl()
    {
        var media = new RoomSourceSpec(SourceKinds.MediaFile, DeliveryModes.ServerStream, Target: "movie.mp4");
        var external = new RoomSourceSpec(
            SourceKinds.ExternalUrl,
            DeliveryModes.ClientPlayback,
            Target: "https://www.youtube.com/watch?v=M7lc1UVf-VE");
        var browser = new RoomSourceSpec(
            SourceKinds.VirtualBrowser,
            DeliveryModes.ServerStream,
            PlayoutPriorities.Interactive,
            Target: "https://example.com");

        Assert.Same(media, RoomLifecycleRules.SanitizeSourceForRestart(media));
        Assert.Same(external, RoomLifecycleRules.SanitizeSourceForRestart(external));
        var restoredBrowser = RoomLifecycleRules.SanitizeSourceForRestart(browser);
        Assert.Null(restoredBrowser.Target);
        Assert.Null(restoredBrowser.Media);
        Assert.Equal(SourceKinds.VirtualBrowser, restoredBrowser.Source);
        Assert.Equal(DeliveryModes.ServerStream, restoredBrowser.DeliveryMode);
        Assert.Equal(PlayoutPriorities.Interactive, restoredBrowser.PlayoutPriority);
    }
}
