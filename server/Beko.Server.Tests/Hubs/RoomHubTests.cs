using Beko.Server.Contracts;
using Beko.Server.Hubs;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Hubs;

public sealed class RoomHubTests
{
    [Fact]
    public void ClockPingEchoesClientTimeAndStampsServerTimeInEpochMs()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000));

        var pong = new RoomHub(clock).ClockPing(1_764_999_999_900);

        Assert.Equal(new ClockPong(1_764_999_999_900, 1_765_000_000_000, 1_765_000_000_000), pong);
    }
}
