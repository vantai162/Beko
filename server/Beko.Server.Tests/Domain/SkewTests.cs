using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class SkewTests
{
    // 24 fps, frame 41,67 ms; mỗi Viewer báo mỗi frame thứ hai (thưa) và lệch đúng lagMs so với reference.
    private static List<FrameTimingSample> Viewer(double startAtMs, double lagMs, int frames = 48, int every = 1) =>
        Enumerable.Range(0, frames)
            .Where(i => i % every == 0)
            .Select(i => new FrameTimingSample(i * 1000.0 / 24, startAtMs + (i * 1000.0 / 24) + lagMs))
            .ToList();

    [Fact]
    public void InterpolatedSkewRecoversAConstantLagFromSparseSamples()
    {
        var skews = Skew.InterpolatedSkewMs(Viewer(10_000, 0, every: 3), Viewer(10_000, 40, every: 2));

        Assert.All(skews, s => Assert.Equal(40, s, precision: 6));
    }

    [Fact]
    public void InterpolationSkipsGapsWiderThanTheLimit()
    {
        var reference = new List<FrameTimingSample> { new(0, 1_000), new(1_000, 2_000) };

        Assert.Empty(Skew.InterpolatedSkewMs(reference, [new FrameTimingSample(500, 1_520)]));
    }

    [Fact]
    public void WindowReportsEveryPairAndTheWorstOne()
    {
        var samples = new Dictionary<string, IReadOnlyList<FrameTimingSample>>
        {
            ["a"] = Viewer(10_000, 0),
            ["b"] = Viewer(10_000, 15),
            ["c"] = Viewer(10_000, -60),
        };

        var window = Skew.Window(10_500, Skew.SkewWindowMs, samples);

        Assert.Equal(3, window.Pairs.Count);
        Assert.Equal(("b", "c"), (window.WorstPair!.ReferenceViewerId, window.WorstPair.OtherViewerId));
        Assert.Equal(-75, window.WorstPair.MeanMs, precision: 6);
    }

    [Fact]
    public void PairWithTooFewSamplesInTheWindowIsLeftOut()
    {
        var samples = new Dictionary<string, IReadOnlyList<FrameTimingSample>>
        {
            ["a"] = Viewer(10_000, 0),
            ["b"] = Viewer(10_000, 5, every: 12),
        };

        Assert.Empty(Skew.Window(10_500, Skew.SkewWindowMs, samples).Pairs);
    }

    [Fact]
    public void SummarizeMatchesTheWebImplementation()
    {
        // Cùng kết quả với summarize() trong web/src/lib/skew/skew.ts: chỉ số percentile làm tròn .5 lên như Math.round.
        Assert.Equal(new SkewStats(4, -1.25, 5, 10, 20), Skew.Summarize([5, -20, 10, 0]));
        Assert.Equal(new SkewStats(6, 3.5, 4, 6, 6), Skew.Summarize([1, 2, 3, 4, 5, 6]));
    }

    [Theory]
    [InlineData("stateChanged", "away", null, null, true)]
    [InlineData("stateChanged", "sleeping", null, null, false)]
    [InlineData("variantChanged", null, "1080p", "degrade", true)]
    [InlineData("variantChanged", null, "1080p", "server", false)]
    [InlineData("syncPolicy", null, null, null, false)]
    public void OnlyKnownViewerEventsAreAccepted(string kind, string? state, string? variant, string? reason, bool valid)
    {
        Assert.Equal(valid, ViewerEvents.IsValid(new ViewerEventReport(kind, 0, state, variant, reason)));
    }
}
