using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Beko.Server.Clients;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace Beko.Server.Tests.Controllers;

// Direct Play từ server (#47): Viewer trong Room xin file, đọc bằng HTTP Range; ticket chết khi Source đổi.
public sealed class PlaybackControllerTests : IDisposable
{
    private const string AdminPassword = "test-admin-secret";
    private static readonly byte[] Content = [.. Enumerable.Range(0, 1_000).Select(i => (byte)i)];

    private readonly BekoAppFactory _factory = new();
    private readonly WebApplicationFactory<Program> _app;
    private readonly HttpClient _http;
    private readonly string _dir = Path.Combine(Path.GetTempPath(), $"beko-playback-{Guid.NewGuid():N}");
    private string _inviteCode = "";
    private string _hostToken = "";

    private sealed class FakeMedia : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new MediaAnalyzeResponse(
                    "a.mp4", "mov,mp4,m4a,3gp,3g2,mj2", 60_000,
                    new FpsVerdict(24, 24, "cfr", "pts", "progressive", 100, 0),
                    new VideoTrackInfo("h264", 1920, 1080, "yuv420p", "sdr", false, 0),
                    [], [], [], 0, false, 0)),
            });
    }

    public PlaybackControllerTests()
    {
        Directory.CreateDirectory(_dir);
        File.WriteAllBytes(FilePath, Content);
        _app = _factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_MEDIA_ROOT", _dir);
            host.UseSetting("BEKO_ADMIN_PASSWORD", AdminPassword);
            host.ConfigureTestServices(services => services
                .AddHttpClient<MediaServerClient>(http => http.BaseAddress = new Uri("http://media.test"))
                .ConfigurePrimaryHttpMessageHandler(() => new FakeMedia()));
        });
        _http = _app.CreateClient();
    }

    private string FilePath => Path.Combine(_dir, "a.mp4");

    public void Dispose()
    {
        _http.Dispose();
        _app.Dispose();
        _factory.Dispose();
        Directory.Delete(_dir, recursive: true);
    }

    // Đường thật: tạo Room, phân tích file, Host chọn file làm Source.
    private async Task<HubConnection> HostWithSourceAsync(CancellationToken ct)
    {
        var created = await _http.PostAsJsonAsync(
            "/api/rooms", new CreateRoomRequest(AdminPassword, "Phim", "Host", null, true, null, null, null), ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;
        (_inviteCode, _hostToken) = (room.Room.InviteCode, room.HostToken);

        using var analyze = new HttpRequestMessage(HttpMethod.Post, "/api/library/analysis")
        {
            Content = JsonContent.Create(new AnalyzeMediaFileRequest("a.mp4")),
        };
        analyze.Headers.Add("X-Beko-Admin-Token", room.AdminSession!.Token);
        (await _http.SendAsync(analyze, ct)).EnsureSuccessStatusCode();

        var hub = await JoinAsync(_hostToken, ct);
        await hub.InvokeAsync("SetSource", new SetSourceRequest(SourceKinds.MediaFile, Target: "a.mp4"), ct);
        return hub;
    }

    private async Task<HubConnection> JoinAsync(string? token, CancellationToken ct)
    {
        var hub = new HubConnectionBuilder()
            .WithUrl("http://localhost/hubs/room", options =>
            {
                options.HttpMessageHandlerFactory = _ => _app.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
            })
            .Build();
        await hub.StartAsync(ct);
        await hub.InvokeAsync<RoomSnapshot>("JoinRoom", _inviteCode, "Khách", token, ct);
        return hub;
    }

    private static Task<PlaybackGrant> OpenAsync(HubConnection hub, int sourceSeq, CancellationToken ct) =>
        hub.InvokeAsync<PlaybackGrant>("OpenPlayback", new OpenPlaybackRequest(sourceSeq, PlaybackMethods.DirectPlay), ct);

    [Fact]
    public async Task ViewerReadsOnlyTheRequestedRange()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await HostWithSourceAsync(ct);
        var grant = await OpenAsync(host, 2, ct);
        Assert.Equal(PlaybackGrantStatuses.Ready, grant.Status);

        using var request = new HttpRequestMessage(HttpMethod.Get, grant.Url);
        request.Headers.Range = new RangeHeaderValue(800, 809);
        using var response = await _http.SendAsync(request, ct);

        Assert.Equal(HttpStatusCode.PartialContent, response.StatusCode);
        Assert.Equal("video/mp4", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal(Content[800..810], await response.Content.ReadAsByteArrayAsync(ct));
    }

    [Fact]
    public async Task ReconnectingKeepsTheUrlSoTheVideoDoesNotReload()
    {
        var ct = TestContext.Current.CancellationToken;
        var host = await HostWithSourceAsync(ct);
        var before = await OpenAsync(host, 2, ct);
        await host.DisposeAsync();

        await using var again = await JoinAsync(_hostToken, ct);
        var after = await OpenAsync(again, 2, ct);

        Assert.Equal(before.Url, after.Url);
    }

    [Fact]
    public async Task ChangingTheSourceEndsAccessToTheOldFile()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await HostWithSourceAsync(ct);
        var grant = await OpenAsync(host, 2, ct);

        await host.InvokeAsync("SetSource", new SetSourceRequest(SourceKinds.MediaFile, Target: "a.mp4"), ct);

        Assert.Equal(HttpStatusCode.NotFound, (await _http.GetAsync(grant.Url, ct)).StatusCode);
        Assert.Equal("source_changed", (await OpenAsync(host, 2, ct)).Code);
    }

    [Fact]
    public async Task FileReplacedDuringPlaybackIsNotMixedWithTheOldOne()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await HostWithSourceAsync(ct);
        var grant = await OpenAsync(host, 2, ct);

        await File.WriteAllBytesAsync(FilePath, [1, 2, 3], ct);

        Assert.Equal(HttpStatusCode.Conflict, (await _http.GetAsync(grant.Url, ct)).StatusCode);
    }

    // Video đang pause ngừng đọc. Giới hạn của Kestrel đặt gắt ở đây để thấy ngay trong vài giây điều mà mặc định
    // (240 byte/s) chỉ làm sau vài phút.
    [Fact]
    public async Task PausedVideoIsNotDisconnected()
    {
        var ct = TestContext.Current.CancellationToken;
        const int size = 64 * 1024 * 1024;
        await using (var big = File.Create(FilePath))
        {
            big.SetLength(size);
        }

        await using var app = _factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_ADMIN_PASSWORD", AdminPassword);
            host.ConfigureKestrel(k => k.Limits.MinResponseDataRate = new MinDataRate(1e9, TimeSpan.FromSeconds(1.1)));
        });
        app.UseKestrel(0);
        app.StartServer();
        using var http = app.CreateClient();
        var created = app.Services.GetRequiredService<InstanceCoordinatorService>().CreateRoom(
            "test", new CreateRoomRequest(AdminPassword, "Phim", "Host", null, false, null, null, null), null).Payload!;
        var rooms = app.Services.GetRequiredService<RoomPlaybackService>();
        rooms.Join("c1", created.Room.InviteCode, "Host", created.HostToken);
        var info = new FileInfo(FilePath);
        var ticket = rooms.IssueTicket("c1", 1, new PlaybackFile(
            FilePath, "video/mp4", size, new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds()));

        using var response = await http.GetAsync($"/api/playback/{ticket}/file", HttpCompletionOption.ResponseHeadersRead, ct);
        await Task.Delay(TimeSpan.FromSeconds(4), ct);
        await using var body = await response.Content.ReadAsStreamAsync(ct);
        var buffer = new byte[1024 * 1024];
        long total = 0;
        for (int read; (read = await body.ReadAsync(buffer, ct)) > 0;)
        {
            total += read;
        }

        Assert.Equal(size, total);
    }

    [Fact]
    public async Task UnknownTicketIsRejected()
    {
        var ct = TestContext.Current.CancellationToken;
        Assert.Equal(HttpStatusCode.NotFound, (await _http.GetAsync("/api/playback/khong-co/file", ct)).StatusCode);
    }
}
