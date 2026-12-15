using System.Text.Json;
using Beko.Server.Contracts;
using Beko.Server.Repositories;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc;

namespace Beko.Server.Controllers;

[ApiController]
[Route("api/rooms/{roomId}")]
public sealed class TelemetryController(
    TelemetryService telemetry,
    TelemetryWriter writer,
    TelemetryRepository repository,
    InstanceCoordinatorService coordinator) : ControllerBase
{
    [HttpGet("skew")]
    public ActionResult<RoomSkewSummary> GetSkew(string roomId) => Ok(telemetry.Summary(roomId));

    // Timeline đầy đủ của Room, mỗi dòng một JSON (NDJSON), cho scripts/skew-report.mjs. Có tên hiển thị nên chỉ admin.
    [HttpGet("telemetry")]
    public async Task GetTimeline(string roomId, CancellationToken ct)
    {
        var token = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        if (!coordinator.VerifyAdminSessionToken(token).Valid)
        {
            Response.StatusCode = StatusCodes.Status401Unauthorized;
            await Response.WriteAsJsonAsync(
                new ApiErrorResponse("invalid_admin_token", "Cần quyền admin để tải timeline."),
                ct);
            return;
        }

        await writer.FlushAsync(ct);
        Response.ContentType = "application/x-ndjson";
        Response.Headers.ContentDisposition = $"attachment; filename=\"beko-telemetry-{roomId}.ndjson\"";
        await foreach (var row in repository.ReadRoomTimelineAsync(roomId, ct))
        {
            await Response.BodyWriter.WriteAsync(ToLine(row), ct);
        }
    }

    private static byte[] ToLine(TelemetryRow row)
    {
        using var buffer = new MemoryStream();
        using (var json = new Utf8JsonWriter(buffer))
        {
            json.WriteStartObject();
            json.WriteNumber("atServerMs", row.AtServerMs);
            json.WriteString("roomId", row.RoomId);
            json.WriteString("viewerId", row.ViewerId);
            json.WriteString("kind", row.Kind);
            json.WritePropertyName("payload");
            json.WriteRawValue(row.PayloadJson);
            json.WriteEndObject();
        }

        buffer.WriteByte((byte)'\n');
        return buffer.ToArray();
    }
}
