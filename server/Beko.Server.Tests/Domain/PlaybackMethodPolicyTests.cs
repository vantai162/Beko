using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class PlaybackMethodPolicyTests
{
    private const string Mp4 = "mov,mp4,m4a,3gp,3g2,mj2";
    private static readonly RoomQualityCeiling Ceiling = new(1080, 60, 0);
    private static readonly OpenPlaybackRequest DirectPlay = new(1, PlaybackMethods.DirectPlay);

    private static RoomSourceSpec Source(
        string path = "/media/a.mp4", string format = Mp4, long? startTimeMs = 0, int height = 1080, double fps = 24,
        string video = "h264", params AudioTrackInfo[] audio) =>
        new(SourceKinds.MediaFile, DeliveryModes.ClientPlayback, Target: path, Media: new SourceMediaSummary(
            path, format, 60_000,
            new FpsVerdict(fps, fps, "cfr", "pts", "progressive", 100, 0),
            new VideoTrackInfo(video, 1920, height, "yuv420p", "sdr", false, 0),
            audio, [], startTimeMs));

    [Fact]
    public void Mp4AndWebmInsideTheCeilingPlayDirectly()
    {
        Assert.Null(PlaybackMethodPolicy.Decide(Source(), Ceiling, DirectPlay).Refusal);
        Assert.Null(PlaybackMethodPolicy.Decide(Source("/media/a.webm", "matroska,webm"), Ceiling, DirectPlay).Refusal);
    }

    [Fact]
    public void AnythingElseIsRefusedWithItsReason()
    {
        string? Code(RoomSourceSpec source, OpenPlaybackRequest? request = null) =>
            PlaybackMethodPolicy.Decide(source, Ceiling, request ?? DirectPlay).Refusal?.Code;

        Assert.Equal("needs_remux", Code(Source("/media/a.mkv", "matroska,webm")));
        Assert.Equal("needs_remux", Code(Source("/media/a.avi", "avi")));
        Assert.Equal("needs_remux", Code(Source(startTimeMs: 83)));
        Assert.Equal("needs_remux", Code(Source(), DirectPlay with { AudioTrackIndex = 1 }));
        Assert.Equal("not_analyzed", Code(Source(startTimeMs: null)));
        Assert.Equal("not_analyzed", Code(Source() with { Media = null }));
        Assert.Equal("ceiling_exceeded", Code(Source(height: 2160)));
        Assert.Equal("ceiling_exceeded", Code(Source(fps: 120)));
        Assert.Equal("method_not_available", Code(Source(), DirectPlay with { Method = PlaybackMethods.TranscodeVideo }));
        Assert.Equal("source_not_supported", Code(Source() with { DeliveryMode = DeliveryModes.ServerStream }));
    }

    [Fact]
    public void RemuxCopiesThePictureAndTheChosenAudioTrack()
    {
        var source = Source("/media/a.mkv", "matroska,webm", 83, video: "hevc", audio: [new("ac3", 6, "eng"), new("aac", 2, "vie")]);

        var decision = PlaybackMethodPolicy.Decide(source, Ceiling, new(1, PlaybackMethods.Remux, AudioTrackIndex: 1));

        Assert.Null(decision.Refusal);
        Assert.Equal(new MediaPlaybackTrack("video-copy", "video", "copy", "hevc"), decision.Tracks!.Video);
        Assert.Equal(new MediaPlaybackTrack("audio-1-copy", "audio", "copy", "aac", 1), decision.Tracks.Audio);
        Assert.Null(PlaybackMethodPolicy.Decide(Source("/media/a.mkv"), Ceiling, new(1, PlaybackMethods.Remux)).Tracks!.Audio);
    }

    [Theory]
    [InlineData(6, 640)]
    [InlineData(2, 256)]
    public void AacBitrateFollowsTheChannelCount(int channels, int bitrateKbps)
    {
        var source = Source("/media/a.mkv", "matroska,webm", audio: new AudioTrackInfo("dts", channels, "eng"));

        var aac = PlaybackMethodPolicy.Decide(source, Ceiling, new(1, PlaybackMethods.TranscodeAudio, AudioCodec: "aac"));
        var flac = PlaybackMethodPolicy.Decide(source, Ceiling, new(1, PlaybackMethods.TranscodeAudio, AudioCodec: "flac"));

        Assert.Equal(new MediaPlaybackTrack("audio-0-aac", "audio", "aac", "dts", 0, bitrateKbps), aac.Tracks!.Audio);
        Assert.Equal(new MediaPlaybackTrack("audio-0-flac", "audio", "flac", "dts"), flac.Tracks!.Audio);
    }

    [Fact]
    public void StreamThatCannotBeMadeIsRefusedWithItsReason()
    {
        static string? Code(RoomSourceSpec source, string audioCodec = "copy", int index = 0) =>
            PlaybackMethodPolicy.Decide(source, Ceiling, new(1, PlaybackMethods.Remux, index, audioCodec)).Refusal?.Code;

        Assert.Equal("method_not_available", Code(Source(video: "mpeg2video")));
        Assert.Equal("audio_not_copyable", Code(Source(audio: new AudioTrackInfo("dts", 6, "eng"))));
        Assert.Equal("audio_not_copyable", Code(Source(audio: new AudioTrackInfo("aac", 8, "eng"))));
        Assert.Equal("audio_not_copyable", Code(Source(audio: new AudioTrackInfo("dts", 6, "eng")), "mp3 -y /etc/passwd"));
        Assert.Equal("audio_track_not_found", Code(Source(audio: new AudioTrackInfo("aac", 2, "eng")), index: 1));
    }
}
