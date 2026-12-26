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

        if (DirectPlayPolicy.Refuse(source.Spec, source.Ceiling, request) is { } refusal)
        {
            rooms.RevokeTicket(connectionId);
            return Unavailable(request, refusal.Code, refusal.Reason);
        }

        var media = source.Spec.Media!;
        if (analysis.ResolveInsideRoot(media.Path) is not { } path || Describe(path, DirectPlayPolicy.ContentType(media)!) is not { } file)
        {
            rooms.RevokeTicket(connectionId);
            return Unavailable(request, "file_not_found", "Không thấy file trong thư mục media của server.");
        }

        return rooms.IssueTicket(connectionId, request.SourceSeq, file) is { } ticket
            ? new PlaybackGrant(PlaybackGrantStatuses.Ready, request.SourceSeq, $"/api/playback/{ticket}/file", PlaybackMethods.DirectPlay)
            : Unavailable(request, "source_changed", "Source vừa đổi.");
    }

    public static bool IsUnchanged(PlaybackFile file) => Describe(file.Path, file.ContentType) == file;

    private static PlaybackFile? Describe(string path, string contentType)
    {
        var info = new FileInfo(path);
        return info.Exists
            ? new PlaybackFile(path, contentType, info.Length, new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds())
            : null;
    }

    private static PlaybackGrant Unavailable(OpenPlaybackRequest request, string code, string reason) =>
        new(PlaybackGrantStatuses.Unavailable, request.SourceSeq, Code: code, Reason: reason);
}
