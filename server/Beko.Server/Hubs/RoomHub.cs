using Beko.Server.Contracts;
using Microsoft.AspNetCore.SignalR;

namespace Beko.Server.Hubs;

public sealed class RoomHub(TimeProvider clock) : Hub
{
    public ClockPong ClockPing(long clientSendMs)
    {
        var receivedMs = clock.GetUtcNow().ToUnixTimeMilliseconds();
        return new ClockPong(clientSendMs, receivedMs, clock.GetUtcNow().ToUnixTimeMilliseconds());
    }
}
