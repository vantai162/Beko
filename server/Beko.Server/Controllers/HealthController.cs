using Beko.Server.Clients;
using Beko.Server.Contracts;
using Microsoft.AspNetCore.Mvc;

namespace Beko.Server.Controllers;

[ApiController]
[Route("api/health")]
public sealed class HealthController(MediaServerClient media, TimeProvider clock) : ControllerBase
{
    [HttpGet]
    public async Task<CoordinatorHealth> Get(CancellationToken cancellationToken)
    {
        var start = clock.GetTimestamp();
        try
        {
            var health = await media.GetHealthAsync(cancellationToken);
            return new CoordinatorHealth(health, clock.GetElapsedTime(start).TotalMilliseconds, null);
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            return new CoordinatorHealth(null, null, e.Message);
        }
    }
}
