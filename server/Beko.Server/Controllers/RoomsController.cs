using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc;

namespace Beko.Server.Controllers;

[ApiController]
[Route("api/rooms")]
public sealed class RoomsController(
    InstanceCoordinatorService coordinator,
    MediaAnalysisService analysis,
    RoomPersistenceService? persistence = null) : ControllerBase
{
    [HttpPost]
    public async Task<ActionResult<CreateRoomResponse>> Create([FromBody] CreateRoomRequest request, CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var callerKey = AdminRequests.CallerKey(HttpContext);

        var isMediaFile = string.IsNullOrWhiteSpace(request.Source) ||
                          string.Equals(request.Source.Trim(), SourceKinds.MediaFile, StringComparison.Ordinal);
        var mediaSummary = isMediaFile && !string.IsNullOrWhiteSpace(request.SourceTarget)
            ? await analysis.FindLatestSummaryAsync(request.SourceTarget, ct)
            : null;

        var result = coordinator.CreateRoom(callerKey, request, adminToken, mediaSummary);
        if (result.Payload is not null)
        {
            if (persistence is not null)
            {
                await persistence.FlushRoomAsync(result.Payload.Room.RoomId, ct);
            }

            return Created($"/api/rooms/{result.Payload.Room.InviteCode}", result.Payload);
        }

        AdminRequests.SetRetryAfter(Response, result.HttpStatusCode, result.Error);
        return StatusCode(result.HttpStatusCode, result.Error);
    }

    [HttpGet("{inviteCode}")]
    public ActionResult<RoomInfo> GetByInviteCode(string inviteCode)
    {
        var lookup = coordinator.LookupRoomByInviteCode(inviteCode);
        return lookup.Status switch
        {
            RoomInviteLookupStatus.Found => Ok(lookup.Room),
            RoomInviteLookupStatus.Expired => StatusCode(
                StatusCodes.Status410Gone,
                new ApiErrorResponse("room_expired", "Room đã hết hạn.")),
            _ => NotFound(new ApiErrorResponse("room_not_found", "Link mời không hợp lệ hoặc Room không tồn tại.")),
        };
    }
}
