namespace Beko.Server.Domain;

// Mẫu thời điểm frame lên màn hình của một Viewer (docs/research/skew-measurement.md, phương án B).
public readonly record struct FrameTimingSample(double MediaTimeMs, double PresentedAtMs);

public sealed record SkewStats(int Count, double Mean, double P50, double P99, double MaxAbs);

public sealed record PairSkew(string ReferenceViewerId, string OtherViewerId, int Count, double MeanMs);

public sealed record SkewWindow(long StartMs, long LengthMs, IReadOnlyList<PairSkew> Pairs)
{
    public PairSkew? WorstPair => Pairs.Count == 0 ? null : Pairs.MaxBy(p => Math.Abs(p.MeanMs));
}

// Skew của other so với reference = lúc other hiện một frame − lúc reference hiện chính frame đó, cùng thuật toán với
// web/src/lib/skew/skew.ts (interpolatedSkewMs, summarize).
public static class Skew
{
    // skew.ts: không nội suy qua khoảng hở quá 250 ms trên timeline phim (seek, frame bị bỏ hàng loạt).
    public const double MaxInterpolationGapMs = 250;

    // Cửa sổ báo Skew: 500 ms, cùng cửa sổ mục tiêu Skew của (Client Playback, Media File) đặt ở #4
    // (client-playback-sync.md: p99 cặp xấu nhất ≤ 90 ms, cửa sổ 500 ms). Sai số theo độ dài cửa sổ đo ở #20
    // (skew-measurement.md, câu hỏi mở 1).
    public const long SkewWindowMs = 500;

    // Ít hơn chừng này mẫu nội suy được trong một cửa sổ thì không tính cặp đó (10 Hz × 500 ms = 5 mẫu; cho mất 2).
    public const int MinSamplesPerPairWindow = 3;

    public static List<double> InterpolatedSkewMs(
        IReadOnlyList<FrameTimingSample> reference,
        IEnumerable<FrameTimingSample> other,
        double maxGapMs = MaxInterpolationGapMs)
    {
        var sorted = reference.OrderBy(s => s.MediaTimeMs).ToArray();
        var skews = new List<double>();
        foreach (var sample in other)
        {
            var i = UpperBound(sorted, sample.MediaTimeMs);
            if (i == 0 || i == sorted.Length)
            {
                continue;
            }

            var before = sorted[i - 1];
            var after = sorted[i];
            var span = after.MediaTimeMs - before.MediaTimeMs;
            if (span > maxGapMs)
            {
                continue;
            }

            var fraction = span == 0 ? 0 : (sample.MediaTimeMs - before.MediaTimeMs) / span;
            var referenceAt = before.PresentedAtMs + (fraction * (after.PresentedAtMs - before.PresentedAtMs));
            skews.Add(sample.PresentedAtMs - referenceAt);
        }

        return skews;
    }

    // Mỗi cặp: trung bình Skew của các mẫu của other hiện trong cửa sổ, nội suy theo mọi mẫu của reference.
    public static SkewWindow Window(
        long startMs,
        long lengthMs,
        IReadOnlyDictionary<string, IReadOnlyList<FrameTimingSample>> samplesByViewer)
    {
        var viewers = samplesByViewer.Keys.Order(StringComparer.Ordinal).ToArray();
        var pairs = new List<PairSkew>();
        for (var a = 0; a < viewers.Length; a++)
        {
            for (var b = a + 1; b < viewers.Length; b++)
            {
                var inWindow = samplesByViewer[viewers[b]]
                    .Where(s => s.PresentedAtMs >= startMs && s.PresentedAtMs < startMs + lengthMs);
                var skews = InterpolatedSkewMs(samplesByViewer[viewers[a]], inWindow);
                if (skews.Count >= MinSamplesPerPairWindow)
                {
                    pairs.Add(new PairSkew(viewers[a], viewers[b], skews.Count, skews.Average()));
                }
            }
        }

        return new SkewWindow(startMs, lengthMs, pairs);
    }

    public static SkewStats Summarize(IReadOnlyCollection<double> values)
    {
        if (values.Count == 0)
        {
            return new SkewStats(0, double.NaN, double.NaN, double.NaN, double.NaN);
        }

        var sorted = values.Order().ToArray();
        double At(double p) => sorted[Math.Min(sorted.Length - 1, (int)Math.Round(p / 100 * (sorted.Length - 1), MidpointRounding.AwayFromZero))];
        return new SkewStats(
            sorted.Length,
            sorted.Average(),
            At(50),
            At(99),
            Math.Max(Math.Abs(sorted[0]), Math.Abs(sorted[^1])));
    }

    private static int UpperBound(FrameTimingSample[] sorted, double mediaTimeMs)
    {
        int lo = 0, hi = sorted.Length;
        while (lo < hi)
        {
            var mid = (lo + hi) >> 1;
            if (sorted[mid].MediaTimeMs <= mediaTimeMs)
            {
                lo = mid + 1;
            }
            else
            {
                hi = mid;
            }
        }

        return lo;
    }
}

// Giá trị hợp lệ của sự kiện Viewer báo lên timeline (CONTEXT.md; lý do đổi Variant theo quality.md mục 32).
public static class ViewerEvents
{
    public static readonly IReadOnlySet<string> States =
        new HashSet<string>(
            [
                Contracts.ViewerStates.InSync,
                Contracts.ViewerStates.Correcting,
                Contracts.ViewerStates.Lagging,
                Contracts.ViewerStates.Joining,
                Contracts.ViewerStates.Away,
            ],
            StringComparer.Ordinal);

    public static readonly IReadOnlySet<string> VariantReasons =
        new HashSet<string>(["viewer", "auto", "degrade"], StringComparer.Ordinal);

    public static bool IsValid(Contracts.ViewerEventReport report) =>
        report.Kind switch
        {
            Contracts.ViewerEventKinds.StateChanged => report.State is not null && States.Contains(report.State),
            Contracts.ViewerEventKinds.VariantChanged =>
                !string.IsNullOrWhiteSpace(report.VariantId) &&
                report.Reason is not null &&
                VariantReasons.Contains(report.Reason),
            _ => false,
        };
}
