using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Services;

// Cấp quyền phát Media File cho từng Viewer (#47). Đường dẫn luôn lấy từ Source của Room, không nhận từ trình duyệt.
public sealed class PlaybackAccessService(RoomPlaybackService rooms, MediaAnalysisService analysis)
{
    public PlaybackGrant Open(string connectionId, OpenPlaybackRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (rooms.CurrentSource(connectionId) is not { } source || source.SourceSeq != request.SourceSeq)
        {
            return Unavailable(request, "source_changed", "Source vừa đổi.");
        }

        var decision = PlaybackMethodPolicy.Decide(source.Spec, source.Ceiling, request);
        if (decision.Refusal is { } refusal)
        {
            rooms.RevokeTicket(connectionId);
            return Unavailable(request, refusal.Code, refusal.Reason);
        }

        var media = source.Spec.Media!;
        var contentType = PlaybackMethodPolicy.ContentType(media) ?? "video/mp4";
        if (analysis.ResolveInsideRoot(media.Path) is not { } path || Describe(path, contentType, decision.Tracks) is not { } file)
        {
            rooms.RevokeTicket(connectionId);
            return Unavailable(request, "file_not_found", "Không thấy file trong thư mục media của server.");
        }

        if (rooms.IssueTicket(connectionId, request.SourceSeq, file) is not { } ticket)
        {
            return Unavailable(request, "source_changed", "Source vừa đổi.");
        }

        var root = $"/api/playback/{ticket}";
        return decision.Tracks is { } tracks
            ? new PlaybackGrant(
                PlaybackGrantStatuses.Ready,
                request.SourceSeq,
                root,
                request.Method,
                Segments: new PlaybackSegments(media.DurationMs, -media.StartTimeMs!.Value, tracks.Audio is not null))
            : new PlaybackGrant(PlaybackGrantStatuses.Ready, request.SourceSeq, $"{root}/file", request.Method);
    }

    public static bool IsUnchanged(PlaybackFile file) => Describe(file.Path, file.ContentType, file.Tracks) == file;

    private static PlaybackFile? Describe(string path, string contentType, StreamTracks? tracks)
    {
        var info = new FileInfo(path);
        return info.Exists
            ? new PlaybackFile(
                path, contentType, info.Length, new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds(), tracks)
            : null;
    }

    private static PlaybackGrant Unavailable(OpenPlaybackRequest request, string code, string reason) =>
        new(PlaybackGrantStatuses.Unavailable, request.SourceSeq, Code: code, Reason: reason);
}
