using Beko.Server.Contracts;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Server.Kestrel.Core.Features;
using Microsoft.Net.Http.Headers;

namespace Beko.Server.Controllers;

[ApiController]
[Route("api/playback")]
public sealed class PlaybackController(RoomPlaybackService playback) : ControllerBase
{
    // Direct Play qua HTTP Range: seek trong file lớn chỉ tải phần quanh điểm seek.
    [HttpGet("{ticket}/file")]
    [HttpHead("{ticket}/file")]
    public IActionResult GetFile(string ticket)
    {
        if (playback.FindTicket(ticket) is not { } file)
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

        Response.Headers.CacheControl = "private, no-store";
        return PhysicalFile(
            file.Path,
            file.ContentType,
            DateTimeOffset.FromUnixTimeMilliseconds(file.ModifiedAtMs),
            new EntityTagHeaderValue($"\"{MediaAnalysisService.FileKeyOf(file.Path, file.SizeBytes, file.ModifiedAtMs)}\""),
            enableRangeProcessing: true);
    }
}
