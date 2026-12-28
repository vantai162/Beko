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
using Microsoft.Extensions.Hosting;

namespace Beko.Server.Tests.Controllers;

// Direct Play từ server (#47): Viewer trong Room xin file, đọc bằng HTTP Range; ticket chết khi Source đổi.
public sealed class PlaybackControllerTests : IDisposable
{
    private const string AdminPassword = "test-admin-secret";
    private static readonly byte[] Content = [.. Enumerable.Range(0, 1_000).Select(i => (byte)i)];

    private readonly BekoAppFactory _factory = new();
    private readonly FakeMedia _media = new();
    private readonly WebApplicationFactory<Program> _app;
    private readonly HttpClient _http;
    private readonly string _dir = Path.Combine(Path.GetTempPath(), $"beko-playback-{Guid.NewGuid():N}");
    private string _inviteCode = "";
    private string _hostToken = "";

    private sealed class FakeMedia : HttpMessageHandler
    {
        public static readonly byte[] Segment = [9, 8, 7];
        public List<string> SegmentPaths { get; } = [];
        public bool Down { get; set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(
                request.RequestUri!.AbsolutePath == "/v1/analysis" ? Analysis()
                : request.RequestUri.AbsolutePath == "/v1/health" ? new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new MediaHealth("boot", "test")),
                }
                : request.Method != HttpMethod.Get ? new HttpResponseMessage(HttpStatusCode.NoContent)
                : SegmentOf(request));

        private HttpResponseMessage SegmentOf(HttpRequestMessage request)
        {
            if (Down)
            {
                throw new HttpRequestException("tắt");
            }

            SegmentPaths.Add(request.RequestUri!.PathAndQuery);
            if (request.RequestUri.AbsolutePath.EndsWith("/9", StringComparison.Ordinal))
            {
                return new HttpResponseMessage(HttpStatusCode.Gone)
                {
                    Content = JsonContent.Create(new ApiErrorResponse("out_of_window", "hết")),
                };
            }

            var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Segment) };
            response.Headers.Add("Beko-Run-Id", "run1");
            return response;
        }

        private static HttpResponseMessage Analysis() => new(HttpStatusCode.OK)
        {
            Content = JsonContent.Create(new MediaAnalyzeResponse(
                    "a.mp4", "mov,mp4,m4a,3gp,3g2,mj2", 60_000,
                    new FpsVerdict(24, 24, "cfr", "pts", "progressive", 100, 0),
                    new VideoTrackInfo("h264", 1920, 1080, "yuv420p", "sdr", false, 0),
                    [new AudioTrackInfo("dts", 6, "eng")], [], [], 0, false, 0)),
        };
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
                .AddHttpClient<MediaServerClient>()
                .ConfigurePrimaryHttpMessageHandler(() => _media)
                .Services.AddHttpClient<MediaSegmentClient>()
                .ConfigurePrimaryHttpMessageHandler(() => _media));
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

    private WebApplicationFactory<Program> KestrelApp(Action<KestrelServerOptions> configure)
    {
        var app = _factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_ADMIN_PASSWORD", AdminPassword);
            host.ConfigureKestrel(configure);
        });
        app.UseKestrel(0);
        app.StartServer();
        return app;
    }

    // Đủ lớn để không nằm gọn trong bộ đệm mạng: client ngừng đọc thì server còn gửi dở.
    private const int BigFileSize = 64 * 1024 * 1024;

    private string BigFileUrl(WebApplicationFactory<Program> app)
    {
        using (var big = File.Create(FilePath))
        {
            big.SetLength(BigFileSize);
        }

        var created = app.Services.GetRequiredService<InstanceCoordinatorService>().CreateRoom(
            "test", new CreateRoomRequest(AdminPassword, "Phim", "Host", null, false, null, null, null), null).Payload!;
        var rooms = app.Services.GetRequiredService<RoomPlaybackService>();
        rooms.Join("c1", created.Room.InviteCode, "Host", created.HostToken);
        var modifiedAtMs = new DateTimeOffset(new FileInfo(FilePath).LastWriteTimeUtc).ToUnixTimeMilliseconds();
        var file = new PlaybackFile(FilePath, "video/mp4", BigFileSize, modifiedAtMs);
        return $"/api/playback/{rooms.OpenTicket("c1", 1, file, new PlaybackOffer(null, 1), [])!.Ticket}/file";
    }

    [Fact]
    public async Task UnfinishedDownloadDoesNotHoldUpShutdown()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = KestrelApp(_ => { });
        using var http = app.CreateClient();
        using var response = await http.GetAsync(BigFileUrl(app), HttpCompletionOption.ResponseHeadersRead, ct);
        var lifetime = app.Services.GetRequiredService<IHostApplicationLifetime>();
        var stopped = new TaskCompletionSource();
        using var onStopped = lifetime.ApplicationStopped.Register(stopped.SetResult);

        lifetime.StopApplication();

        // Docker SIGKILL sau 10 s.
        await stopped.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
    }

    // Video đang pause ngừng đọc. Giới hạn của Kestrel đặt gắt ở đây để thấy ngay trong vài giây điều mà mặc định
    // (240 byte/s) chỉ làm sau vài phút.
    [Fact]
    public async Task PausedVideoIsNotDisconnected()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = KestrelApp(k => k.Limits.MinResponseDataRate = new MinDataRate(1e9, TimeSpan.FromSeconds(1.1)));
        using var http = app.CreateClient();

        using var response = await http.GetAsync(BigFileUrl(app), HttpCompletionOption.ResponseHeadersRead, ct);
        await Task.Delay(TimeSpan.FromSeconds(4), ct);
        await using var body = await response.Content.ReadAsStreamAsync(ct);
        var buffer = new byte[1024 * 1024];
        long total = 0;
        for (int read; (read = await body.ReadAsync(buffer, ct)) > 0;)
        {
            total += read;
        }

        Assert.Equal(BigFileSize, total);
    }

    // Remux và Transcode tiếng: byte từ media server, chỉ người có ticket đọc được, lỗi của media server giữ nguyên mã.
    [Fact]
    public async Task SegmentsAreForwardedFromTheMediaServerWhileTheTicketLives()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await HostWithSourceAsync(ct);
        var grant = await host.InvokeAsync<PlaybackGrant>(
            "OpenPlayback", new OpenPlaybackRequest(2, PlaybackMethods.TranscodeAudio, AudioCodec: PlaybackAudioCodecs.Flac), ct);
        Assert.Equal(new PlaybackSegments(60_000, 0, HasVideo: true, AudioCodec: "flac"), grant.Segments);

        using var segment = await _http.GetAsync($"{grant.Url}/audio/segment?atMs=5000&seq=3", ct);
        Assert.Equal(FakeMedia.Segment, await segment.Content.ReadAsByteArrayAsync(ct));
        Assert.Equal("run1", Assert.Single(segment.Headers.GetValues("Beko-Run-Id")));
        Assert.EndsWith("/audio-0-flac/segment?atMs=5000&seq=3", Assert.Single(_media.SegmentPaths), StringComparison.Ordinal);

        using var gone = await _http.GetAsync($"{grant.Url}/video/run1/9", ct);
        Assert.Equal(HttpStatusCode.Gone, gone.StatusCode);
        Assert.Equal("out_of_window", (await gone.Content.ReadFromJsonAsync<ApiErrorResponse>(ct))!.Code);
        Assert.Equal(HttpStatusCode.NotFound, (await _http.GetAsync($"{grant.Url}/file", ct)).StatusCode);

        _media.Down = true;
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await _http.GetAsync($"{grant.Url}/video/run1/init", ct)).StatusCode);

        await host.InvokeAsync("SetSource", new SetSourceRequest(SourceKinds.MediaFile, Target: "a.mp4"), ct);
        Assert.Equal(HttpStatusCode.NotFound, (await _http.GetAsync($"{grant.Url}/video/run1/1", ct)).StatusCode);
    }

    [Fact]
    public async Task UnknownTicketIsRejected()
    {
        var ct = TestContext.Current.CancellationToken;
        Assert.Equal(HttpStatusCode.NotFound, (await _http.GetAsync("/api/playback/khong-co/file", ct)).StatusCode);
    }
}
