namespace Beko.Server.Contracts;

// Contract web ↔ coordinator cho phát Media File từ server (#47, docs/research/media-delivery.md); đổi cùng
// web/src/lib/contracts.ts.
public static class PlaybackMethods
{
    public const string DirectPlay = "directPlay";
    public const string Remux = "remux";
    public const string TranscodeAudio = "transcodeAudio";
    public const string TranscodeVideo = "transcodeVideo";
}

public sealed record OpenPlaybackRequest(int SourceSeq, string Method, int AudioTrackIndex = 0);

public static class PlaybackGrantStatuses
{
    public const string Ready = "ready";
    public const string Unavailable = "unavailable";
}

// Ready: Url là đường dẫn phát, có playback ticket trong đó. Unavailable: Code cho code, Reason cho người xem.
public sealed record PlaybackGrant(
    string Status,
    int SourceSeq,
    string? Url = null,
    string? Method = null,
    string? Code = null,
    string? Reason = null);
