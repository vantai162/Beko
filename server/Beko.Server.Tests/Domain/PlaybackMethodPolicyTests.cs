using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class PlaybackMethodPolicyTests
{
    private const string Mp4 = "mov,mp4,m4a,3gp,3g2,mj2";
    private static readonly RoomQualityCeiling Ceiling = new(1080, 60, 0);
    private static readonly OpenPlaybackRequest DirectPlay = new(1, PlaybackMethods.DirectPlay);

    private static PlaybackDecision Decide(RoomSourceSpec source, RoomQualityCeiling ceiling, OpenPlaybackRequest request) =>
        PlaybackMethodPolicy.Decide(source, ceiling, request, sizeBytes: 60_000_000);

    private static RoomSourceSpec Source(
        string path = "/media/a.mp4", string format = Mp4, long? startTimeMs = 0, int height = 1080, double fps = 24,
        string video = "h264", string hdr = "sdr", params AudioTrackInfo[] audio) =>
        new(SourceKinds.MediaFile, DeliveryModes.ClientPlayback, Target: path, Media: new SourceMediaSummary(
            path, format, 60_000,
            new FpsVerdict(fps, fps, "cfr", "pts", "progressive", 100, 0),
            new VideoTrackInfo(video, 1920, height, "yuv420p", hdr, false, 0),
            audio, [], startTimeMs));

    [Fact]
    public void Mp4AndWebmInsideTheCeilingPlayDirectly()
    {
        Assert.Null(Decide(Source(), Ceiling, DirectPlay).Refusal);
        Assert.Null(Decide(Source("/media/a.webm", "matroska,webm"), Ceiling, DirectPlay).Refusal);
    }

    [Fact]
    public void AnythingElseIsRefusedWithItsReason()
    {
        string? Code(RoomSourceSpec source, OpenPlaybackRequest? request = null) =>
            Decide(source, Ceiling, request ?? DirectPlay).Refusal?.Code;

        Assert.Equal("needs_remux", Code(Source("/media/a.mkv", "matroska,webm")));
        Assert.Equal("needs_remux", Code(Source("/media/a.avi", "avi")));
        Assert.Equal("needs_remux", Code(Source(startTimeMs: 83)));
        Assert.Equal("needs_remux", Code(Source(), DirectPlay with { AudioTrackIndex = 1 }));
        Assert.Equal("not_analyzed", Code(Source(startTimeMs: null)));
        Assert.Equal("not_analyzed", Code(Source() with { Media = null }));
        Assert.Equal("hdr_needs_gpu", Code(Source(height: 2160, hdr: "hdr10")));
        Assert.Equal("hdr_needs_gpu", Code(Source(hdr: "dolbyVision"), DirectPlay with { Method = PlaybackMethods.TranscodeVideo }));
        Assert.Equal("no_audio", Code(Source(), DirectPlay with { Method = PlaybackMethods.AudioOnly }));
        Assert.Equal("method_not_available", Code(Source(), DirectPlay with { Method = "khác" }));
        Assert.Equal("source_not_supported", Code(Source() with { DeliveryMode = DeliveryModes.ServerStream }));
    }

    [Fact]
    public void RemuxCopiesThePictureAndTheChosenAudioTrack()
    {
        var source = Source("/media/a.mkv", "matroska,webm", 83, video: "hevc", audio: [new("ac3", 6, "eng"), new("aac", 2, "vie")]);

        var decision = Decide(source, Ceiling, new(1, PlaybackMethods.Remux, AudioTrackIndex: 1));

        Assert.Null(decision.Refusal);
        Assert.Equal(new MediaPlaybackTrack("video-copy", "video", "copy", "hevc"), decision.Wanted!.Tracks!.Video);
        Assert.Equal(new MediaPlaybackTrack("audio-1-copy", "audio", "copy", "aac", 1), decision.Wanted.Tracks.Audio);
        Assert.Null(Decide(Source("/media/a.mkv"), Ceiling, new(1, PlaybackMethods.Remux)).Wanted!.Tracks!.Audio);
    }

    [Theory]
    [InlineData(6, 640)]
    [InlineData(2, 256)]
    public void AacBitrateFollowsTheChannelCount(int channels, int bitrateKbps)
    {
        var source = Source("/media/a.mkv", "matroska,webm", audio: new AudioTrackInfo("dts", channels, "eng"));

        var aac = Decide(source, Ceiling, new(1, PlaybackMethods.TranscodeAudio, AudioCodec: "aac"));
        var flac = Decide(source, Ceiling, new(1, PlaybackMethods.TranscodeAudio, AudioCodec: "flac"));

        Assert.Equal(new MediaPlaybackTrack("audio-0-aac", "audio", "aac", "dts", 0, bitrateKbps), aac.Wanted!.Tracks!.Audio);
        Assert.Equal(new MediaPlaybackTrack("audio-0-flac", "audio", "flac", "dts"), flac.Wanted!.Tracks!.Audio);
    }

    [Fact]
    public void StreamThatCannotBeMadeIsRefusedWithItsReason()
    {
        static string? Code(RoomSourceSpec source, string audioCodec = "copy", int index = 0) =>
            Decide(source, Ceiling, new(1, PlaybackMethods.Remux, index, audioCodec)).Refusal?.Code;

        Assert.Equal("needs_video_transcode", Code(Source(video: "mpeg2video")));
        Assert.Equal("audio_not_copyable", Code(Source(audio: new AudioTrackInfo("dts", 6, "eng"))));
        Assert.Equal("audio_not_copyable", Code(Source(audio: new AudioTrackInfo("aac", 8, "eng"))));
        Assert.Equal("audio_not_copyable", Code(Source(audio: new AudioTrackInfo("dts", 6, "eng")), "mp3 -y /etc/passwd"));
        Assert.Equal("audio_track_not_found", Code(Source(audio: new AudioTrackInfo("aac", 2, "eng")), index: 1));
    }

    [Theory]
    [InlineData(2160, 24, "1080 720 480 360", 0, 8_000)]
    [InlineData(1080, 60, "1080 720 480 360 360", 0, 12_000)]
    // Phim 2,4:1 và file nhỏ: không có mức nào cao hơn Original; chiều cao lẻ phải thành chẵn.
    [InlineData(803, 24, "802 720 480 360", 0, 8_000)]
    [InlineData(300, 24, "300", 0, 1_000)]
    [InlineData(1080, 120, "1080 720 480 360 360", 60, 12_000)]
    [InlineData(1080, 60.002, "1080 720 480 360 360", 0, 12_000)]
    public void VariantsComeFromTheOriginalAndNeverExceedIt(int height, double fps, string heights, int maxFps, int topKbps)
    {
        var request = DirectPlay with { Method = PlaybackMethods.TranscodeVideo };

        var decision = Decide(Source(height: height, fps: fps), Ceiling with { MaxHeight = 2160 }, request);

        Assert.Equal(heights, string.Join(' ', decision.Variants!.Select(v => v.Variant!.Height)));
        Assert.Equal((maxFps, topKbps), (decision.Wanted!.Variant!.MaxFps, decision.Wanted.Variant.BitrateKbps));
        Assert.Equal(decision.Variants![0], decision.Wanted);
    }

    // quality.md mục 17: hết bậc độ phân giải mới hạ fps, và chỉ khi một nửa số frame còn đủ nhịp phim.
    [Theory]
    [InlineData(60, 30)]
    [InlineData(59.94, 30)]
    [InlineData(50, 25)]
    [InlineData(47.952, 24)]
    [InlineData(30, 0)]
    [InlineData(23.976, 0)]
    public void HalvingTheFrameRateIsTheLastStepAndSparesFilm(double fps, int expected)
    {
        var request = DirectPlay with { Method = PlaybackMethods.TranscodeVideo };

        var variants = Decide(Source(fps: fps), Ceiling, request).Variants!.Select(v => v.Variant!).ToList();

        Assert.Equal((360, expected), (variants[^1].Height, variants[^1].MaxFps));
        Assert.All(variants.Take(4), v => Assert.Equal(0, v.MaxFps));
    }

    [Fact]
    public void ReducedFrameRateIsOnlyGivenWhenAskedFor()
    {
        VideoVariant Asked(int height, int? maxFps) => Decide(
            Source(fps: 60),
            Ceiling,
            DirectPlay with { Method = PlaybackMethods.TranscodeVideo, VideoHeight = height, VideoMaxFps = maxFps }).Wanted!.Variant!;

        Assert.Equal((360, 0), (Asked(360, null).Height, Asked(360, null).MaxFps));
        Assert.Equal((720, 0), (Asked(720, 0).Height, Asked(720, 0).MaxFps));
        Assert.Equal((360, 30), (Asked(360, 30).Height, Asked(360, 30).MaxFps));
    }

    [Fact]
    public void ChosenHeightIsNeverExceeded()
    {
        int Height(int asked) => Decide(
            Source(), Ceiling, DirectPlay with { Method = PlaybackMethods.TranscodeVideo, VideoHeight = asked }).Wanted!.Variant!.Height;

        Assert.Equal(720, Height(720));
        Assert.Equal(480, Height(700));
        Assert.Equal(360, Height(1));
    }

    // File vượt trần không bị từ chối: hạ xuống trần. Viewer xin phát thẳng chưa dò tiếng theo MSE nên AC-3 đổi thành AAC.
    [Fact]
    public void FileAboveTheCeilingIsTranscodedDownToIt()
    {
        var decision = Decide(Source(height: 1080, audio: new AudioTrackInfo("ac3", 6, "eng")), Ceiling with { MaxHeight = 720 }, DirectPlay);

        Assert.Equal(PlaybackMethods.TranscodeVideo, decision.Method);
        Assert.Equal(
            new MediaPlaybackTrack("video-h264-720p0", "video", "h264", "h264", BitrateKbps: 5_000, Height: 720), decision.Wanted!.Tracks!.Video);
        Assert.Equal("aac", decision.Wanted.Tracks.Audio!.Codec);
        Assert.Equal(5.64, decision.Wanted.UploadMbps, 3);
        Assert.Contains("720p", decision.Why, StringComparison.Ordinal);
    }

    [Fact]
    public void OriginalUploadComesFromTheFileSizeAndAudioOnlyHasNoVideo()
    {
        Assert.Equal(8, Decide(Source(), Ceiling, DirectPlay).Wanted!.UploadMbps, 3);

        var dts = Source("/media/a.mkv", height: 2160, hdr: "hdr10", audio: new AudioTrackInfo("dts", 6, "eng"));
        var decision = Decide(dts, Ceiling, new(1, PlaybackMethods.AudioOnly, AudioCodec: "aac"));

        Assert.Null(decision.Wanted!.Tracks!.Video);
        Assert.Equal(0.64, decision.Wanted.UploadMbps, 3);
        Assert.Empty(decision.Variants!);

        // Từ Chỉ âm thanh quay thẳng về một mức hình được.
        var sdr = Decide(Source(audio: new AudioTrackInfo("aac", 2, "eng")), Ceiling, new(1, PlaybackMethods.AudioOnly));
        Assert.Equal([1080, 720, 480, 360], sdr.Variants!.Select(v => v.Variant!.Height));
    }

    [Fact]
    public void FileWithoutADurationOnlyPlaysDirectly()
    {
        var source = Source();
        source = source with { Media = source.Media! with { DurationMs = 0 } };

        Assert.Empty(Decide(source, Ceiling, DirectPlay).Variants!);
        Assert.Equal("no_duration", Decide(source, Ceiling, new(1, PlaybackMethods.Remux)).Refusal?.Code);
        Assert.Equal("no_duration", Decide(source, Ceiling with { MaxHeight = 720 }, DirectPlay).Refusal?.Code);
    }

    // Trình duyệt không giải mã được bản gốc thì hết slot cũng không được trả lại bản gốc.
    [Fact]
    public void TheOriginalIsKeptOnlyWhenTheViewerPickedAnotherLevelThemselves()
    {
        var transcode = DirectPlay with { Method = PlaybackMethods.TranscodeVideo };

        Assert.True(Decide(Source(), Ceiling, transcode with { VideoHeight = 720 }).MayKeepOriginal);
        Assert.False(Decide(Source(), Ceiling, transcode).MayKeepOriginal);
        Assert.False(Decide(Source(height: 2160), Ceiling, transcode with { VideoHeight = 720 }).MayKeepOriginal);
    }
}
