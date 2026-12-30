using Beko.Server.Services;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Services;

public sealed class ServerStreamTargetServiceTests
{
    [Fact]
    public void TargetChosesSlowestViewerWithinMaxAndIgnoresThrottled()
    {
        var time = new FakeTimeProvider(new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero));
        var sut = new ServerStreamTargetService(time);

        Assert.Equal(140, sut.ReportFloor("r", "lan", 100));
        Assert.Equal(480 + ServerStreamTargetService.MarginMs, sut.ReportFloor("r", "slow4g", 480));
        Assert.Null(sut.ReportFloor("r", "tight", 1500));
        Assert.Equal(480 + ServerStreamTargetService.MarginMs, sut.Target("r"));
    }

    [Fact]
    public void TargetRisesImmediatelyAndFallsOnlyAfterHold()
    {
        var time = new FakeTimeProvider(new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero));
        var sut = new ServerStreamTargetService(time);

        Assert.Equal(440, sut.ReportFloor("r", "slow", 400));
        time.Advance(TimeSpan.FromSeconds(1));
        Assert.Null(sut.ReportFloor("r", "slow", 100));
        Assert.Equal(440, sut.Target("r"));

        time.Advance(TimeSpan.FromSeconds(10));
        Assert.Equal(240, sut.ReportFloor("r", "slow", 100));
        time.Advance(TimeSpan.FromSeconds(5));
        Assert.Equal(140, sut.ReportFloor("r", "slow", 100));
    }
}
