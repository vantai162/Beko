using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class PlaybackAdmissionPolicyTests
{
    private static readonly PlaybackOffer[] Ladder = [Offer(1080, 8), Offer(720, 5), Offer(480, 2.5)];

    private static PlaybackOffer Offer(int height, double mbps)
    {
        var variant = new VideoVariant(height, 0, (int)(mbps * 1_000), $"{height}p");
        return new PlaybackOffer(new StreamTracks(variant.Track("hevc"), null), mbps, variant);
    }

    private static PlaybackCapacity Capacity(int freeSlots, double freeMbps, params int[] running) => new(
        freeSlots, 2, freeMbps, 100, running.Select(h => Offer(h, 1).EncodeTrackId!).ToHashSet());

    [Fact]
    public void FullSlotsShowTheBestRunningVariantAndLockTheRest()
    {
        var admission = PlaybackAdmissionPolicy.Decide(Ladder[0], Ladder, Capacity(0, 50, 720, 480));

        Assert.Equal(PlaybackGrantStatuses.SlotExhausted, admission.Status);
        Assert.Equal(720, admission.Granted!.Variant!.Height);
        Assert.Contains("quá tải", admission.Reason, StringComparison.Ordinal);
        Assert.Equal([(1080, false, false), (720, true, true), (480, true, true)],
            admission.Options.Select(o => (o.Height, o.Available, o.Running)));
        Assert.All(admission.Options, o => Assert.Equal(o.Available, o.LockedReason is null));
    }

    [Fact]
    public void NothingRunningMeansNothingToPreview()
    {
        var admission = PlaybackAdmissionPolicy.Decide(Ladder[0], Ladder, Capacity(0, 50));

        Assert.Equal(PlaybackGrantStatuses.SlotExhausted, admission.Status);
        Assert.Null(admission.Granted);
    }

    [Fact]
    public void PreviewIsNeverAboveWhatWasAskedFor()
    {
        Assert.Null(PlaybackAdmissionPolicy.Decide(Ladder[2], Ladder, Capacity(0, 50, 1080)).Granted);
        Assert.Equal(480, PlaybackAdmissionPolicy.Decide(Ladder[1], Ladder, Capacity(0, 50, 1080, 480)).Granted!.Variant!.Height);
    }

    [Fact]
    public void AudioOnlyIsAlwaysAdmitted()
    {
        var audio = new PlaybackOffer(new StreamTracks(null, new MediaPlaybackTrack("audio-0-aac", "audio", "aac", "dts")), 0.6);

        Assert.Equal(PlaybackGrantStatuses.Ready, PlaybackAdmissionPolicy.Decide(audio, Ladder, Capacity(0, 0)).Status);
    }

    // Bản gốc quá nặng cho upload còn lại, nhưng mức nhẹ hơn thì vừa.
    [Fact]
    public void FullUploadOffersOnlyVariantsThatFit()
    {
        var admission = PlaybackAdmissionPolicy.Decide(new PlaybackOffer(null, 80), Ladder, Capacity(1, 6, 1080));

        Assert.Equal(PlaybackGrantStatuses.UploadExhausted, admission.Status);
        Assert.Null(admission.Granted);
        Assert.Equal([false, true, true], admission.Options.Select(o => o.Available));
    }
}
