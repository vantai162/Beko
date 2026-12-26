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

        var file = source.Spec.Media is { } known && analysis.ResolveInsideRoot(known.Path) is { } path
            ? Describe(path, PlaybackMethodPolicy.ContentType(known) ?? "video/mp4", null)
            : null;
        var decision = PlaybackMethodPolicy.Decide(source.Spec, source.Ceiling, request, file?.SizeBytes ?? 0);
        if (decision.Refusal is { } refusal)
        {
            rooms.RevokeTicket(connectionId);
            return Unavailable(request, refusal.Code, refusal.Reason);
        }

        if (file is null)
        {
            rooms.RevokeTicket(connectionId);
            return Unavailable(request, "file_not_found", "Không thấy file trong thư mục media của server.");
        }

        if (rooms.OpenTicket(
                connectionId, request.SourceSeq, file, decision.Wanted!, decision.Variants!, decision.MayKeepOriginal, request.Automatic)
            is not { } opened)
        {
            return Unavailable(request, "source_changed", "Source vừa đổi.");
        }

        var admission = opened.Admission;
        var grant = new PlaybackGrant(
            admission.Status,
            request.SourceSeq,
            Method: admission.Granted?.Method ?? decision.Method,
            Code: admission.Shortage,
            Reason: admission.Reason ?? decision.Why,
            VideoHeight: admission.Granted?.Variant?.Height,
            VideoMaxFps: admission.Granted?.Variant?.MaxFps,
            Options: admission.Options);
        if (opened.Ticket is null)
        {
            return grant;
        }

        var root = $"/api/playback/{opened.Ticket}";
        return admission.Granted!.Tracks is { } tracks
            ? grant with
            {
                Url = root,
                Segments = new PlaybackSegments(
                    source.Spec.Media!.DurationMs, -source.Spec.Media.StartTimeMs!.Value, tracks.Video is not null, tracks.Audio?.Codec),
            }
            : grant with { Url = $"{root}/file" };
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
