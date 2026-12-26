using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class WaitForAllTests
{
    private const long TimeoutMs = 15_000;
    private readonly WaitForAll _wait = new();

    private WaitStep Report(string viewerId, string state, long atMs, bool roomPlaying = true) =>
        _wait.Report(viewerId, state, atMs, TimeoutMs, roomPlaying);

    [Fact]
    public void LaggingViewerStartsAWaitThatEndsWhenTheyAreBackInSync()
    {
        Assert.Equal(WaitStepKind.Started, Report("an", ViewerStates.Lagging, 1_000).Kind);
        Assert.Equal(16_000, _wait.DeadlineMs);
        Assert.Equal(WaitStepKind.None, Report("an", ViewerStates.Correcting, 3_000).Kind);

        var end = Report("an", ViewerStates.InSync, 4_000);

        Assert.Equal(new WaitStep(WaitStepKind.Ended, WaitEndReason.Ready, []), end);
        Assert.False(_wait.Active);
    }

    [Fact]
    public void StallingOnAndOffOrOthersJoiningNeverPushesTheDeadlineBack()
    {
        Report("an", ViewerStates.Lagging, 1_000);
        Report("an", ViewerStates.Correcting, 5_000);
        Report("an", ViewerStates.Lagging, 9_000);
        Assert.Equal(WaitStepKind.Updated, Report("binh", ViewerStates.Lagging, 12_000, roomPlaying: false).Kind);

        Assert.Equal(16_000, _wait.DeadlineMs);
        Assert.Equal(WaitStepKind.None, _wait.Expire(15_999).Kind);
        var end = _wait.Expire(16_000);

        Assert.Equal(WaitEndReason.Timeout, end.EndReason);
        Assert.Equal(["an", "binh"], end.FallenBack.Order());
    }

    // sync-policy.md mục 7: ổn định ở bản đã hạ chưa phải ổn định ở chất lượng đầy đủ.
    [Fact]
    public void TimeSpentAtALowerQualityDoesNotEarnTheRoomsPatienceBack()
    {
        const long restoredMs = 200_000;
        Report("an", ViewerStates.Lagging, 0);
        _wait.Expire(TimeoutMs);
        _wait.ReportQuality("an", degraded: true, TimeoutMs);
        Report("an", ViewerStates.InSync, 20_000);

        Assert.Equal(WaitStepKind.None, Report("an", ViewerStates.Lagging, restoredMs - 1_000).Kind);
        Report("an", ViewerStates.InSync, restoredMs - 500);
        _wait.ReportQuality("an", degraded: false, restoredMs);

        Assert.True(_wait.IsFallenBack("an"));
        Assert.Equal(
            WaitStepKind.Started,
            Report("an", ViewerStates.Lagging, restoredMs + WaitForAllRules.FallbackStableMs).Kind);
        Assert.False(_wait.IsFallenBack("an"));
    }

    [Fact]
    public void TimedOutViewerIsNotWaitedForAgainUntilStableForAMinute()
    {
        Report("an", ViewerStates.Lagging, 0);
        _wait.Expire(TimeoutMs);

        Report("an", ViewerStates.InSync, 20_000);
        Assert.Equal(WaitStepKind.None, Report("an", ViewerStates.Lagging, 50_000).Kind);
        Report("an", ViewerStates.InSync, 51_000);
        Assert.Equal(WaitStepKind.None, Report("an", ViewerStates.Lagging, 51_000 + WaitForAllRules.FallbackStableMs - 1).Kind);
        Report("an", ViewerStates.InSync, 120_000);

        Assert.Equal(
            WaitStepKind.Started,
            Report("an", ViewerStates.Lagging, 120_000 + WaitForAllRules.FallbackStableMs).Kind);
    }

    [Theory]
    [InlineData(ViewerStates.Away)]
    [InlineData(ViewerStates.Correcting)]
    [InlineData(ViewerStates.Joining)]
    public void FallbackStabilityClockDoesNotCountTimeSpentInAwayCorrectingOrJoining(string nonInSyncState)
    {
        Report("an", ViewerStates.Lagging, 0);
        _wait.Expire(TimeoutMs);

        Report("an", ViewerStates.InSync, 20_000);
        Report("an", nonInSyncState, 25_000);
        Report("an", ViewerStates.InSync, 75_000);

        Assert.Equal(WaitStepKind.None, Report("an", ViewerStates.Lagging, 80_000).Kind);
        Report("an", ViewerStates.InSync, 81_000);
        Assert.Equal(
            WaitStepKind.Started,
            Report("an", ViewerStates.Lagging, 81_000 + WaitForAllRules.FallbackStableMs).Kind);
    }

    [Fact]
    public void LaggingAgainRightAfterBeingWaitedForFallsBackInsteadOfPausingTheRoomAgain()
    {
        Report("an", ViewerStates.Lagging, 0);
        Report("an", ViewerStates.InSync, 4_000);

        var step = Report("an", ViewerStates.Lagging, 4_000 + WaitForAllRules.RewaitWindowMs - 1);

        Assert.Equal((WaitStepKind.Updated, null), (step.Kind, step.EndReason));
        Assert.Equal(["an"], step.FallenBack);
        Assert.False(_wait.Active);
    }

    [Fact]
    public void LaggingOnceTheRewaitWindowHasPassedIsANewWait()
    {
        Report("an", ViewerStates.Lagging, 0);
        Report("an", ViewerStates.InSync, 4_000);

        Assert.Equal(WaitStepKind.Started, Report("an", ViewerStates.Lagging, 4_000 + WaitForAllRules.RewaitWindowMs).Kind);
    }

    [Fact]
    public void WithdrawingLeavesTheWaitOnlyForThatViewer()
    {
        Report("an", ViewerStates.Lagging, 0);
        Report("binh", ViewerStates.Lagging, 500);

        Assert.Equal(WaitStepKind.Updated, _wait.Withdraw("an", 1_000).Kind);
        Assert.Equal(WaitStepKind.None, Report("an", ViewerStates.Lagging, 2_000).Kind);
        Assert.Equal(["binh"], _wait.Waiting);
        Assert.Equal(WaitEndReason.Withdrawn, _wait.Withdraw("binh", 3_000).EndReason);
    }

    [Fact]
    public void RoomNeverWaitsForAwayOrJoiningViewers()
    {
        Report("an", ViewerStates.Lagging, 0);

        Assert.Equal(WaitEndReason.Ready, Report("an", ViewerStates.Away, 1_000).EndReason);
        Assert.Equal(WaitStepKind.None, Report("binh", ViewerStates.Joining, 2_000).Kind);
    }

    [Fact]
    public void PausedRoomDoesNotStartAWait()
    {
        Assert.Equal(WaitStepKind.None, Report("an", ViewerStates.Lagging, 0, roomPlaying: false).Kind);
    }

    [Fact]
    public void HostChangingTheTimeoutMovesTheCurrentDeadlineFromTheStartOfTheWait()
    {
        Report("an", ViewerStates.Lagging, 1_000);

        _wait.SetTimeout(30_000);

        Assert.Equal(31_000, _wait.DeadlineMs);
    }

    [Theory]
    [InlineData(PlaybackControls.Everyone, false, true)]
    [InlineData(PlaybackControls.HostOnly, false, false)]
    [InlineData(PlaybackControls.HostOnly, true, true)]
    public void ForcingTheRoomOnFollowsPlaybackControl(string playbackControl, bool isHost, bool allowed)
    {
        Assert.Equal(allowed, WaitForAllRules.CanForceRun(playbackControl, isHost));
    }

    [Fact]
    public void ResetForPolicySwitchClearsPriorFallbackAndRewaitRecords()
    {
        Report("an", ViewerStates.Lagging, 0);
        _wait.Expire(TimeoutMs);
        Assert.Equal(WaitStepKind.None, Report("an", ViewerStates.Lagging, TimeoutMs + 5_000).Kind);

        _wait.ResetForPolicySwitch();

        Assert.Equal(WaitStepKind.Started, Report("an", ViewerStates.Lagging, TimeoutMs + 6_000).Kind);
    }
}
