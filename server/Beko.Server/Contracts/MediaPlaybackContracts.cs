namespace Beko.Server.Contracts;

// Contract coordinator → media server cho Remux và Transcode (#47, docs/adr/0003); đổi cùng
// media/internal/api/playback_contract.go.

// Body của PUT /v1/playback/{roomId}. Media server bỏ qua Revision cũ hơn bản nó đang giữ.
public sealed record MediaPlaybackState(
    long Revision,
    long Seq,
    MediaPlaybackSource Source,
    Anchor Anchor,
    IReadOnlyList<MediaPlaybackTrack> Tracks);

public sealed record MediaPlaybackSource(string Path, string FileKey, long StartTimeMs, long DurationMs);

public static class MediaTrackKinds
{
    public const string Video = "video";
    public const string Audio = "audio";
}

public sealed record MediaPlaybackTrack(
    string Id,
    string Kind,
    string Codec,
    string SourceCodec,
    int AudioTrackIndex = 0,
    int BitrateKbps = 0,
    // Chỉ dùng cho Transcode hình; MaxFps 0: giữ mọi frame.
    int Height = 0,
    int MaxFps = 0);
