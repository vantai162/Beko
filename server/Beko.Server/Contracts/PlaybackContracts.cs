namespace Beko.Server.Contracts;

// Contract web ↔ coordinator cho phát Media File từ server (#47, docs/adr/0003); đổi cùng web/src/lib/contracts.ts.
public static class PlaybackMethods
{
    public const string DirectPlay = "directPlay";
    public const string Remux = "remux";
    public const string TranscodeAudio = "transcodeAudio";
    public const string TranscodeVideo = "transcodeVideo";
}

public static class PlaybackAudioCodecs
{
    public const string Copy = "copy";
    public const string Flac = "flac";
    public const string Aac = "aac";
}

public sealed record OpenPlaybackRequest(
    int SourceSeq,
    string Method,
    int AudioTrackIndex = 0,
    string AudioCodec = PlaybackAudioCodecs.Copy);

public static class PlaybackGrantStatuses
{
    public const string Ready = "ready";
    public const string Unavailable = "unavailable";
}

// Remux và Transcode phát qua MSE. TimestampOffsetMs đưa PTS của file về thời gian media (media-delivery.md mục 7).
public sealed record PlaybackSegments(long DurationMs, long TimestampOffsetMs, bool HasAudio);

// Ready: Url có playback ticket trong đó; là đường dẫn file khi Segments null, là gốc của các đoạn khi có Segments.
// Unavailable: Code cho code, Reason cho người xem.
public sealed record PlaybackGrant(
    string Status,
    int SourceSeq,
    string? Url = null,
    string? Method = null,
    string? Code = null,
    string? Reason = null,
    PlaybackSegments? Segments = null);
