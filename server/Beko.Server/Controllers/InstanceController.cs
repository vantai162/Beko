using Beko.Server.Contracts;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc;

namespace Beko.Server.Controllers;

[ApiController]
[Route("api")]
public sealed class InstanceController(InstanceCoordinatorService coordinator) : ControllerBase
{
    public const string AdminTokenHeaderName = "X-Beko-Admin-Token";

    [HttpGet("instance")]
    public ActionResult<InstanceOverview> GetInstanceOverview() =>
        Ok(coordinator.GetOverview());

    // Admin khai/ghi đè upload thay cho kết quả tự đo. Gửi mbps = null để xoá override (về measurement/env).
    [HttpPut("instance/upload")]
    public ActionResult<InstanceOverview> SetUploadOverride([FromBody] SetUploadOverrideRequest request)
    {
        var denied = RequireAdmin();
        if (denied is not null)
        {
            return denied;
        }
        var error = coordinator.SetUploadOverride(request.Mbps);
        if (error is not null)
        {
            return BadRequest(error);
        }
        return Ok(coordinator.GetOverview());
    }

    // Nhận kết quả đo on-demand từ scripts/upload-probe.mjs; coordinator không phát traffic nền.
    [HttpPost("instance/upload/measure")]
    public ActionResult<InstanceOverview> RecordUploadMeasurement([FromBody] RecordUploadMeasurementRequest request)
    {
        var denied = RequireAdmin();
        if (denied is not null)
        {
            return denied;
        }
        var error = coordinator.RecordUploadMeasurement(request.Mbps, request.MeasuredAtMs);
        if (error is not null)
        {
            return BadRequest(error);
        }
        return Ok(coordinator.GetOverview());
    }

    [HttpGet("admin/session")]
    public ActionResult<AdminSessionStatus> VerifyAdminSession()
    {
        var token = Request.Headers[AdminTokenHeaderName].FirstOrDefault();
        var status = coordinator.VerifyAdminSessionToken(token);
        if (!status.Valid)
        {
            return Unauthorized(status);
        }

        return Ok(status);
    }

    [HttpPost("admin/session")]
    public ActionResult<AdminSessionTicket> CreateAdminSession([FromBody] AdminLoginRequest request)
    {
        var result = coordinator.VerifyAdminAccess(
            AdminRequests.CallerKey(HttpContext),
            request.AdminPassword,
            adminToken: null,
            rememberAdmin: true);
        if (result.AdminSession is not null)
        {
            return Ok(result.AdminSession);
        }

        AdminRequests.SetRetryAfter(Response, result.HttpStatusCode, result.Error);
        return StatusCode(result.HttpStatusCode, result.Error);
    }

    private UnauthorizedResult? RequireAdmin()
    {
        var token = Request.Headers[AdminTokenHeaderName].FirstOrDefault();
        return coordinator.VerifyAdminSessionToken(token).Valid
            ? null
            : Unauthorized();
    }
}
