using Beko.Server.Clients;
using Beko.Server.Contracts;

namespace Beko.Server.Services;

// Response của media server chuyển nguyên cho trình duyệt; người gọi dispose. Error khác null: không có gì để chuyển.
public sealed record SegmentOutcome(HttpResponseMessage? Response, int StatusCode, ApiErrorResponse? Error = null);

// Đoạn fMP4 của Remux và Transcode đi qua coordinator (docs/adr/0003): kiểm ticket ở đây, byte lấy từ media server.
public sealed class PlaybackSegmentService(RoomPlaybackService rooms, MediaSegmentClient media)
{
    public Task<SegmentOutcome> AtAsync(string ticket, string kind, long atMs, long seq, CancellationToken ct) =>
        OpenAsync(ticket, kind, FormattableString.Invariant($"segment?atMs={atMs}&seq={seq}"), ct);

    public Task<SegmentOutcome> InitAsync(string ticket, string kind, string runId, CancellationToken ct) =>
        OpenAsync(ticket, kind, $"{Uri.EscapeDataString(runId)}/init", ct);

    public Task<SegmentOutcome> NextAsync(string ticket, string kind, string runId, int segment, CancellationToken ct) =>
        OpenAsync(ticket, kind, FormattableString.Invariant($"{Uri.EscapeDataString(runId)}/{segment}"), ct);

    private async Task<SegmentOutcome> OpenAsync(string ticket, string kind, string rest, CancellationToken ct)
    {
        if (rooms.FindTicket(ticket) is not { } access || TrackOf(access.File, kind) is not { } track)
        {
            return Failed(StatusCodes.Status404NotFound, "ticket_revoked", "Quyền phát đã hết hiệu lực; vào lại Room.");
        }

        if (!PlaybackAccessService.IsUnchanged(access.File))
        {
            return Failed(StatusCodes.Status409Conflict, "file_changed", "File trên server vừa thay đổi; Host chọn lại Source.");
        }

        try
        {
            var response = await media.GetAsync(access.RoomId, track.Id, rest, ct);
            return new SegmentOutcome(response, (int)response.StatusCode);
        }
        catch (HttpRequestException)
        {
            return Failed(
                StatusCodes.Status503ServiceUnavailable, "media_server_unavailable", "Media server không trả lời; đang thử lại.");
        }
    }

    private static MediaPlaybackTrack? TrackOf(PlaybackFile file, string kind) =>
        kind == MediaTrackKinds.Video ? file.Tracks?.Video : file.Tracks?.Audio;

    private static SegmentOutcome Failed(int status, string code, string message) =>
        new(null, status, new ApiErrorResponse(code, message));
}
