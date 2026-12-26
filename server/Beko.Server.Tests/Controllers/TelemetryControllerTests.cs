using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Beko.Server.Contracts;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.Extensions.Configuration;

namespace Beko.Server.Tests.Controllers;

public sealed class TelemetryControllerTests(BekoAppFactory factory) : IClassFixture<BekoAppFactory>
{
    [Fact]
    public async Task TimelineRecordsReportsAndCommandsAndIsExportedAsNdjsonForAdmins()
    {
        var ct = TestContext.Current.CancellationToken;
        var dbPath = factory.CreateTempDbPath();
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", dbPath);
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, true, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var hub = new HubConnectionBuilder()
            .WithUrl(new Uri(app.Server.BaseAddress, "/hubs/room"), options =>
            {
                options.HttpMessageHandlerFactory = _ => app.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
            })
            .Build();
        await hub.StartAsync(ct);
        var snapshot = await hub.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "An", null, ct);
        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await hub.InvokeAsync("ReportFrameTimings", new[] { new FrameTiming(0, nowMs), new FrameTiming(100, nowMs + 100) }, ct);
        await hub.InvokeAsync("ReportViewerEvent", new ViewerEventReport("stateChanged", nowMs, "away", null, null), ct);
        await hub.InvokeAsync("Play", ct);

        using var unauthorized = await http.GetAsync($"/api/rooms/{snapshot.RoomId}/telemetry", ct);
        using var request = new HttpRequestMessage(HttpMethod.Get, $"/api/rooms/{snapshot.RoomId}/telemetry");
        request.Headers.Add("X-Beko-Admin-Token", room.AdminSession!.Token);
        using var export = await http.SendAsync(request, ct);
        var lines = (await export.Content.ReadAsStringAsync(ct))
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => JsonElement.Parse(line))
            .ToList();

        Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);
        Assert.Equal("application/x-ndjson", export.Content.Headers.ContentType!.MediaType);
        var kinds = lines.Select(l => l.GetProperty("kind").GetString()).ToHashSet();
        Assert.Superset(new HashSet<string?> { "viewerJoined", "frameTiming", "stateChanged", "command" }, kinds);
        var state = lines.Single(l => l.GetProperty("kind").GetString() == "stateChanged");
        Assert.Equal(snapshot.ViewerId, state.GetProperty("viewerId").GetString());
        Assert.Equal("away", state.GetProperty("payload").GetProperty("state").GetString());
    }

    [Fact]
    public async Task UnknownViewerEventIsRejected()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var hub = new HubConnectionBuilder()
            .WithUrl(new Uri(factory.Server.BaseAddress, "/hubs/room"), options =>
            {
                options.HttpMessageHandlerFactory = _ => factory.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
            })
            .Build();
        await hub.StartAsync(ct);

        await Assert.ThrowsAsync<Microsoft.AspNetCore.SignalR.HubException>(() =>
            hub.InvokeAsync("ReportViewerEvent", new ViewerEventReport("stateChanged", 0, "away", null, null), ct));
    }
}
