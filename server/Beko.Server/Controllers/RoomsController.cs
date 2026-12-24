using System.Globalization;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc;

namespace Beko.Server.Controllers;

[ApiController]
[Route("api/rooms")]
public sealed class RoomsController(InstanceCoordinatorService coordinator, MediaAnalysisService analysis) : ControllerBase
{
    [HttpPost]
    public async Task<ActionResult<CreateRoomResponse>> Create([FromBody] CreateRoomRequest request, CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var callerIp = HttpContext.Connection.RemoteIpAddress;
        var callerKey = callerIp is null
            ? "local"
            : (callerIp.IsIPv4MappedToIPv6 ? callerIp.MapToIPv4() : callerIp).ToString();

        var isMediaFile = string.IsNullOrWhiteSpace(request.Source) ||
                          string.Equals(request.Source.Trim(), SourceKinds.MediaFile, StringComparison.Ordinal);
        var mediaSummary = isMediaFile && !string.IsNullOrWhiteSpace(request.SourceTarget)
            ? await analysis.FindLatestSummaryAsync(request.SourceTarget, ct)
            : null;

        var result = coordinator.CreateRoom(callerKey, request, adminToken, mediaSummary);
        if (result.Payload is not null)
        {
            return Created($"/api/rooms/{result.Payload.Room.InviteCode}", result.Payload);
        }

        if (result.HttpStatusCode == StatusCodes.Status429TooManyRequests && result.Error?.RetryAfterMs is long retryMs)
        {
            var retrySeconds = Math.Max(1, (long)Math.Ceiling(retryMs / 1000.0));
            Response.Headers.RetryAfter = retrySeconds.ToString(CultureInfo.InvariantCulture);
        }

        return StatusCode(result.HttpStatusCode, result.Error);
    }

    [HttpGet("{inviteCode}")]
    public ActionResult<RoomInfo> GetByInviteCode(string inviteCode)
    {
        var room = coordinator.FindRoomByInviteCode(inviteCode);
        return room is null
            ? NotFound(new ApiErrorResponse("room_not_found", "Room không tồn tại hoặc đã hết hạn."))
            : Ok(room);
    }
}
