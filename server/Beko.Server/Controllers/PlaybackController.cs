using Beko.Server.Contracts;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Server.Kestrel.Core.Features;
using Microsoft.Net.Http.Headers;

namespace Beko.Server.Controllers;

[ApiController]
[Route("api/playback")]
public sealed class PlaybackController(
    RoomPlaybackService playback,
    PlaybackSegmentService segments,
    IHostApplicationLifetime lifetime) : ControllerBase
{
    private const string TrackKind = "{kind:regex(^(video|audio)$)}";

    // Direct Play qua HTTP Range: seek trong file lớn chỉ tải phần quanh điểm seek.
    [HttpGet("{ticket}/file")]
    [HttpHead("{ticket}/file")]
    public IActionResult GetFile(string ticket)
    {
        if (playback.FindTicket(ticket)?.File is not { Tracks: null } file)
        {
            return NotFound(new ApiErrorResponse("ticket_revoked", "Quyền phát đã hết hiệu lực; vào lại Room."));
        }

        if (!PlaybackAccessService.IsUnchanged(file))
        {
            return Conflict(new ApiErrorResponse("file_changed", "File trên server vừa thay đổi; Host chọn lại Source."));
        }

        // Video đang pause với buffer đầy ngừng đọc; mặc định Kestrel ngắt kết nối chậm hơn 240 byte/s quá 5 s.
        if (HttpContext.Features.Get<IHttpMinResponseDataRateFeature>() is { } rate)
        {
            rate.MinDataRate = null;
        }

        // Lúc tắt, Kestrel chờ mọi yêu cầu xong, mà file đang phát thì tải dở cho tới hết phim. Trình duyệt tự xin tiếp.
        Response.RegisterForDispose(lifetime.ApplicationStopping.Register(HttpContext.Abort));

        Response.Headers.CacheControl = "private, no-store";
        return PhysicalFile(
            file.Path,
            file.ContentType,
            DateTimeOffset.FromUnixTimeMilliseconds(file.ModifiedAtMs),
            new EntityTagHeaderValue($"\"{MediaAnalysisService.FileKeyOf(file.Path, file.SizeBytes, file.ModifiedAtMs)}\""),
            enableRangeProcessing: true);
    }

    // Remux và Transcode (docs/adr/0003): vào hoặc seek thì xin theo thời gian, phát tiếp thì theo số thứ tự.
    [HttpGet("{ticket}/" + TrackKind + "/segment")]
    public async Task GetSegmentAt(string ticket, string kind, long atMs, long seq) =>
        await ForwardAsync(await segments.AtAsync(ticket, kind, atMs, seq, HttpContext.RequestAborted));

    [HttpGet("{ticket}/" + TrackKind + "/{runId}/init")]
    public async Task GetInit(string ticket, string kind, string runId) =>
        await ForwardAsync(await segments.InitAsync(ticket, kind, runId, HttpContext.RequestAborted));

    [HttpGet("{ticket}/" + TrackKind + "/{runId}/{segment:int:min(0)}")]
    public async Task GetSegment(string ticket, string kind, string runId, int segment) =>
        await ForwardAsync(await segments.NextAsync(ticket, kind, runId, segment, HttpContext.RequestAborted));

    private async Task ForwardAsync(SegmentOutcome outcome)
    {
        Response.StatusCode = outcome.StatusCode;
        Response.Headers.CacheControl = "private, no-store";
        if (outcome.Response is not { } media)
        {
            await Response.WriteAsJsonAsync(outcome.Error, HttpContext.RequestAborted);
            return;
        }

        using (media)
        {
            Response.ContentType = media.Content.Headers.ContentType?.ToString();
            Response.ContentLength = media.Content.Headers.ContentLength;
            foreach (var header in media.Headers.Where(h => h.Key.StartsWith("Beko-", StringComparison.OrdinalIgnoreCase)))
            {
                Response.Headers[header.Key] = header.Value.ToArray();
            }

            try
            {
                await media.Content.CopyToAsync(Response.Body, HttpContext.RequestAborted);
            }
            catch (Exception ex) when (ex is IOException or HttpRequestException or OperationCanceledException)
            {
                // Trình duyệt bỏ đoạn (seek) hoặc media server chết giữa chừng: cắt kết nối để không ai nhận đoạn cụt.
                HttpContext.Abort();
            }
        }
    }
}
