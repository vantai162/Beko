using Beko.Server.Contracts;
using Beko.Server.Hubs;
using Beko.Server.Services;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Hubs;

public sealed class RoomHubTests
{
    [Fact]
    public void ClockPingEchoesClientTimeAndStampsServerTimeWithSubMillisecondPrecision()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000).AddTicks(4_000));
        var config = new ConfigurationBuilder().Build();
        var playback = new RoomPlaybackService(
            new InstanceCoordinatorService(config, clock), new TelemetryService(), clock, NullLogger<RoomPlaybackService>.Instance);

        var pong = new RoomHub(clock, playback, null!).ClockPing(1_764_999_999_900.25);

        Assert.Equal(new ClockPong(1_764_999_999_900.25, 1_765_000_000_000.4, 1_765_000_000_000.4), pong);
    }
}
