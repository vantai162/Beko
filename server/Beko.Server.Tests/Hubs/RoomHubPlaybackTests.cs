using System.Net.Http.Json;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.Extensions.Configuration;

namespace Beko.Server.Tests.Hubs;

public sealed class RoomHubPlaybackTests(WebApplicationFactory<Program> factory)
    : IClassFixture<WebApplicationFactory<Program>>
{
    [Fact]
    public async Task EveryViewerIncludingTheIssuerReceivesTheSameScheduledCommand()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host => host.ConfigureAppConfiguration((_, cfg) =>
            cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" })));
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null),
            ct);
        var inviteCode = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!.Room.InviteCode;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var hostGot = new TaskCompletionSource<PlaybackCommand>();
        var guestGot = new TaskCompletionSource<PlaybackCommand>();
        host.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c => hostGot.TrySetResult(c));
        guest.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c => guestGot.TrySetResult(c));
        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Host", ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Khách", ct);

        var sentAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await host.InvokeAsync("Play", ct);
        var forHost = await hostGot.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        var forGuest = await guestGot.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        Assert.Equal(forHost, forGuest);
        Assert.True(forHost.Anchor.Playing);
        Assert.InRange(forHost.Anchor.AtServerMs - sentAtMs, CommandLead.MinCommandLeadMs, CommandLead.MinCommandLeadMs + 1_000);
    }

    [Fact]
    public async Task JoiningUnknownRoomIsRejected()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var connection = Connect(factory);
        await connection.StartAsync(ct);

        var error = await Assert.ThrowsAsync<HubException>(() =>
            connection.InvokeAsync<RoomSnapshot>("JoinRoom", "nope", "An", ct));
        Assert.Contains("room_not_found", error.Message, StringComparison.Ordinal);
    }

    private static HubConnection Connect(WebApplicationFactory<Program> app) =>
        new HubConnectionBuilder()
            .WithUrl(new Uri(app.Server.BaseAddress, "/hubs/room"), options =>
            {
                options.HttpMessageHandlerFactory = _ => app.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
            })
            .Build();
}
