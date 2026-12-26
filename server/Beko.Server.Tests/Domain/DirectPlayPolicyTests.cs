using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class DirectPlayPolicyTests
{
    private const string Mp4 = "mov,mp4,m4a,3gp,3g2,mj2";
    private static readonly RoomQualityCeiling Ceiling = new(1080, 60, 0);
    private static readonly OpenPlaybackRequest DirectPlay = new(1, PlaybackMethods.DirectPlay);

    private static RoomSourceSpec Source(
        string path = "/media/a.mp4", string format = Mp4, long? startTimeMs = 0, int height = 1080, double fps = 24) =>
        new(SourceKinds.MediaFile, DeliveryModes.ClientPlayback, Target: path, Media: new SourceMediaSummary(
            path, format, 60_000,
            new FpsVerdict(fps, fps, "cfr", "pts", "progressive", 100, 0),
            new VideoTrackInfo("h264", 1920, height, "yuv420p", "sdr", false, 0),
            [], [], startTimeMs));

    [Fact]
    public void Mp4AndWebmInsideTheCeilingPlayDirectly()
    {
        Assert.Null(DirectPlayPolicy.Refuse(Source(), Ceiling, DirectPlay));
        Assert.Null(DirectPlayPolicy.Refuse(Source("/media/a.webm", "matroska,webm"), Ceiling, DirectPlay));
    }

    [Fact]
    public void AnythingElseIsRefusedWithItsReason()
    {
        string? Code(RoomSourceSpec source, OpenPlaybackRequest? request = null) =>
            DirectPlayPolicy.Refuse(source, Ceiling, request ?? DirectPlay)?.Code;

        Assert.Equal("needs_remux", Code(Source("/media/a.mkv", "matroska,webm")));
        Assert.Equal("needs_remux", Code(Source("/media/a.avi", "avi")));
        Assert.Equal("needs_remux", Code(Source(startTimeMs: 83)));
        Assert.Equal("needs_remux", Code(Source(), DirectPlay with { AudioTrackIndex = 1 }));
        Assert.Equal("not_analyzed", Code(Source(startTimeMs: null)));
        Assert.Equal("not_analyzed", Code(Source() with { Media = null }));
        Assert.Equal("ceiling_exceeded", Code(Source(height: 2160)));
        Assert.Equal("ceiling_exceeded", Code(Source(fps: 120)));
        Assert.Equal("method_not_available", Code(Source(), DirectPlay with { Method = PlaybackMethods.Remux }));
        Assert.Equal("source_not_supported", Code(Source() with { DeliveryMode = DeliveryModes.ServerStream }));
    }
}
