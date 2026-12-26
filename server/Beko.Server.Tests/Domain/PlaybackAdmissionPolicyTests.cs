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

    // Xin mức khác không được thì giữ nguyên thứ đang xem (docs/adr/0004 điểm 2), kể cả khi nó cao hơn mức vừa xin.
    [Fact]
    public void ARefusedChangeKeepsWhatTheViewerIsWatching()
    {
        var original = new PlaybackOffer(null, 20);
        var audio = new PlaybackOffer(new StreamTracks(null, new MediaPlaybackTrack("audio-0-aac", "audio", "aac", "dts")), 0.6);
        PlaybackOffer? Granted(PlaybackOffer held, params int[] running) =>
            PlaybackAdmissionPolicy.Decide(Ladder[1], Ladder, Capacity(0, 50, running) with { Held = held }).Granted;

        Assert.Equal(original, Granted(original, 480));
        Assert.Equal(Ladder[0], Granted(Ladder[0], 480));
        Assert.Equal(audio, Granted(audio));
        Assert.Equal(480, Granted(audio, 480)!.Variant!.Height);
    }

    // Host vừa hạ trần: mức đang xem không còn trong danh sách thì không được giữ.
    [Fact]
    public void AHeldVariantAboveTheNewCeilingIsNotKept() =>
        Assert.Null(PlaybackAdmissionPolicy.Decide(
            Ladder[1], Ladder[1..], Capacity(0, 50) with { Held = Ladder[0] }).Granted);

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

    // Degrade then Skip tự xin (quality.md mục 24): dùng chung mức đang chạy bên dưới, không có thì giữ thứ đang phát.
    [Fact]
    public void AutomaticRequestTakesALowerVariantOrKeepsWhatIsPlaying()
    {
        var original = new PlaybackOffer(null, 20);
        PlaybackAdmission Ask(PlaybackCapacity capacity) =>
            PlaybackAdmissionPolicy.Decide(Ladder[1], Ladder, capacity with { Held = original }, automatic: true);

        var shared = Ask(Capacity(0, 50, 1080, 480));
        var kept = Ask(Capacity(0, 50, 1080));

        Assert.Equal((PlaybackGrantStatuses.Ready, 480), (shared.Status, shared.Granted!.Variant!.Height));
        Assert.Equal((PlaybackGrantStatuses.Ready, original), (kept.Status, kept.Granted));
        Assert.Equal(PlaybackGrantStatuses.SlotExhausted, kept.Shortage);
    }

    [Fact]
    public void AutomaticRequestDoesNotKeepAVariantAboveTheNewCeiling()
    {
        var admission = PlaybackAdmissionPolicy.Decide(
            Ladder[1], Ladder.Skip(1).ToArray(), Capacity(0, 50) with { Held = Ladder[0] }, automatic: true);

        Assert.Null(admission.Granted);
        Assert.Equal(PlaybackGrantStatuses.SlotExhausted, admission.Status);
    }

    [Fact]
    public void AutomaticReturnToTheOriginalKeepsTheLowerVariantWhenUploadIsShort()
    {
        var admission = PlaybackAdmissionPolicy.Decide(
            new PlaybackOffer(null, 20), Ladder, Capacity(0, 3) with { Held = Ladder[2] }, automatic: true);

        Assert.Equal((PlaybackGrantStatuses.Ready, Ladder[2]), (admission.Status, admission.Granted));
    }
}
