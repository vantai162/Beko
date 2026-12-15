using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class PlayheadTests
{
    [Fact]
    public void PositionAdvancesWithServerTimeOnlyWhilePlaying()
    {
        Assert.Equal(12_500, Playhead.PositionAt(new Anchor(10_000, 1_000, Playing: true), 3_500));
        Assert.Equal(10_000, Playhead.PositionAt(new Anchor(10_000, 1_000, Playing: false), 3_500));
    }

    [Fact]
    public void PauseFreezesAtThePositionReachedAtTheScheduledMoment()
    {
        var pause = Playhead.Pause(new Anchor(10_000, 1_000, Playing: true), atServerMs: 4_000);

        Assert.Equal(new Anchor(13_000, 4_000, Playing: false), pause);
    }

    [Fact]
    public void PlayResumesFromThePausedPosition()
    {
        var play = Playhead.Play(new Anchor(13_000, 4_000, Playing: false), atServerMs: 9_000);

        Assert.Equal(new Anchor(13_000, 9_000, Playing: true), play);
    }

    [Fact]
    public void PlayWhilePlayingAndPauseWhilePausedChangeNothing()
    {
        Assert.Null(Playhead.Play(new Anchor(0, 0, Playing: true), 500));
        Assert.Null(Playhead.Pause(new Anchor(0, 0, Playing: false), 500));
    }

    [Fact]
    public void SeekKeepsPlayingStateAndClampsToStart()
    {
        Assert.Equal(new Anchor(40_000, 2_000, Playing: true), Playhead.Seek(new Anchor(0, 0, true), 2_000, 40_000));
        Assert.Equal(new Anchor(0, 2_000, Playing: false), Playhead.Seek(new Anchor(5_000, 0, false), 2_000, -300));
    }

    [Theory]
    [InlineData(new double[0], 500)]
    [InlineData(new[] { 5.0, 12.5 }, 500)]
    [InlineData(new[] { 40.0, 395.2 }, 791)]
    [InlineData(new[] { 2_500.0 }, 3_000)]
    public void CommandLeadIsTwiceTheWorstRttBetweenFloorAndCeiling(double[] rttsMs, long expectedLeadMs)
    {
        Assert.Equal(expectedLeadMs, CommandLead.LeadMs(rttsMs));
    }

    [Fact]
    public void ClockErrorBoundIsHalfTheRttOfTheChosenSample()
    {
        Assert.Equal(75, ClockQuality.ErrorBoundMs(150));
        Assert.True(ClockQuality.IsWithinBudget(90));
        Assert.False(ClockQuality.IsWithinBudget(91));
    }

    [Fact]
    public void EpochMsKeepsSubMillisecondPrecision()
    {
        var time = DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000).AddTicks(7_500);

        Assert.Equal(1_765_000_000_000.75, EpochMs.Precise(time), precision: 6);
    }
}
