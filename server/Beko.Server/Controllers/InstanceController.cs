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
}
