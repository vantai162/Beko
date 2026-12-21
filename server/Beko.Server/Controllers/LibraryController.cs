using Beko.Server.Contracts;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc;

namespace Beko.Server.Controllers;

// Library Media File và Media Analysis (#55). Host/admin quản lý file của instance; xác thực bằng admin token như
// các API admin khác (InstanceController.AdminTokenHeaderName).
[ApiController]
[Route("api/library")]
public sealed class LibraryController(
    MediaAnalysisService analysis,
    InstanceCoordinatorService coordinator) : ControllerBase
{
    [HttpPost("analysis")]
    public async Task<ActionResult<AnalyzeMediaFileResponse>> Analyze(
        [FromBody] AnalyzeMediaFileRequest request,
        CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(session.Error is null
                ? new ApiErrorResponse("admin_required", "Cần admin password để thêm file vào library.")
                : new ApiErrorResponse("admin_required", session.Error));
        }

        var result = await analysis.AnalyzeAsync(request, ct);
        return result.Payload is not null
            ? Ok(result.Payload)
            : StatusCode(result.HttpStatusCode, result.Error);
    }

    [HttpGet("analysis")]
    public async Task<ActionResult<IReadOnlyList<MediaAnalysis>>> List([FromQuery] string path, CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(session.Error is null
                ? new ApiErrorResponse("admin_required", "Cần admin password để xem library.")
                : new ApiErrorResponse("admin_required", session.Error));
        }

        return Ok(await analysis.ListAsync(path, ct));
    }
}
