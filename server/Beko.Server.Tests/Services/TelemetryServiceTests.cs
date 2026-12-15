using System.Text.Json;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;

namespace Beko.Server.Tests.Services;

public sealed class TelemetryServiceTests
{
    private const long StartMs = 1_765_000_000_000;
    private readonly TelemetryService _telemetry = new();

    // 10 Hz như web gửi; mediaTime chạy cùng nhịp đồng hồ, Viewer chậm lagMs.
    private static FrameTiming[] Batch(double fromMs, double lagMs) =>
        Enumerable.Range(0, 10)
            .Select(i => new FrameTiming(fromMs - StartMs + (i * 100) + 7, fromMs + (i * 100) + 7 + lagMs))
            .ToArray();

    private void PlayTwoSeconds(double lagOfB)
    {
        for (var t = StartMs; t < StartMs + 2_000; t += 1_000)
        {
            _telemetry.AddFrameTimings("room", "a", Batch(t, 0));
            _telemetry.AddFrameTimings("room", "b", Batch(t, lagOfB));
        }
    }

    [Fact]
    public void WorstPairSkewIsComputedPerWindowOnceLateEnough()
    {
        PlayTwoSeconds(lagOfB: 40);

        var early = _telemetry.Drain(StartMs + 2_000);
        var late = _telemetry.Drain(StartMs + 2_000 + TelemetryService.SkewWindowLatenessMs);

        Assert.DoesNotContain(early, r => r.Kind == TelemetryKinds.SkewWindow);
        var windows = late.Where(r => r.Kind == TelemetryKinds.SkewWindow).ToList();
        Assert.NotEmpty(windows);
        using var payload = JsonDocument.Parse(windows[0].PayloadJson);
        Assert.Equal(40, payload.RootElement.GetProperty("worstPair").GetProperty("meanMs").GetDouble(), precision: 6);

        var summary = _telemetry.Summary("room");
        Assert.Equal(Skew.SkewWindowMs, summary.WindowMs);
        Assert.Equal(windows.Count, summary.Windows);
        Assert.Equal(40, summary.WorstPairP99Ms!.Value, precision: 6);
        Assert.Equal("a-b", summary.LastWorstPair);
    }

    [Fact]
    public void RawFrameTimingsAreKeptForTheTimeline()
    {
        PlayTwoSeconds(lagOfB: 0);

        var rows = _telemetry.Drain(StartMs);

        Assert.Equal(4, rows.Count(r => r.Kind == TelemetryKinds.FrameTiming));
        Assert.Empty(_telemetry.Drain(StartMs));
    }

    [Fact]
    public void WindowsAreNotComputedTwice()
    {
        PlayTwoSeconds(lagOfB: 10);
        var first = _telemetry.Drain(StartMs + 10_000).Count(r => r.Kind == TelemetryKinds.SkewWindow);

        var again = _telemetry.Drain(StartMs + 20_000).Count(r => r.Kind == TelemetryKinds.SkewWindow);

        Assert.True(first > 0);
        Assert.Equal(0, again);
    }

    [Fact]
    public void RoomWithoutSamplesHasEmptySummary()
    {
        Assert.Equal(0, _telemetry.Summary("none").Windows);
        Assert.Null(_telemetry.Summary("none").WorstPairP99Ms);
    }
}
