using System.Net;
using System.Net.Http.Json;
using Beko.Server.Clients;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Services;

// Media server luôn được đưa về đúng trạng thái Room, kể cả sau khi nó restart (docs/adr/0003).
public sealed class MediaPlaybackWorkerTests : IDisposable
{
    private const string Password = "test-admin-secret";
    private readonly BekoAppFactory _factory = new();
    private readonly FakeTimeProvider _clock = new(DateTimeOffset.UnixEpoch.AddDays(20_000));
    private readonly FakeMedia _media = new();
    private readonly RoomPlaybackService _rooms;
    private readonly MediaPlaybackWorker _worker;

    private sealed class FakeMedia : HttpMessageHandler
    {
        public string BootId { get; set; } = "boot-1";
        public bool Down { get; set; }
        public string? BrokenHealth { get; set; }
        public int Clears { get; private set; }
        public List<(string Method, MediaPlaybackState? State)> Calls { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (Down)
            {
                throw new HttpRequestException("tắt");
            }

            if (request.RequestUri!.AbsolutePath == "/v1/playback")
            {
                Clears++;
                return new HttpResponseMessage(HttpStatusCode.NoContent);
            }

            if (request.RequestUri.AbsolutePath == "/v1/health")
            {
                if (BrokenHealth is not null)
                {
                    return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(BrokenHealth) };
                }

                return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new MediaHealth(BootId, "test")) };
            }

            var state = request.Content is null ? null : await request.Content.ReadFromJsonAsync<MediaPlaybackState>(ct);
            Calls.Add((request.Method.Method, state));
            return new HttpResponseMessage(HttpStatusCode.NoContent);
        }
    }

    public MediaPlaybackWorkerTests()
    {
        var app = _factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_ADMIN_PASSWORD", Password);
            host.ConfigureTestServices(services => services.AddSingleton<TimeProvider>(_clock));
        });
        var services = app.Services;
        _rooms = services.GetRequiredService<RoomPlaybackService>();
        var created = services.GetRequiredService<InstanceCoordinatorService>().CreateRoom(
            "test", new CreateRoomRequest(Password, "Phim", "Host", null, false, null, null, null), null).Payload!;
        _rooms.Join("host", created.Room.InviteCode, "Host", created.HostToken);
        _rooms.Join("guest", created.Room.InviteCode, "Khách", null);
        _rooms.SetSource("host", new SetSourceRequest(SourceKinds.MediaFile, Target: "/media/a.mkv"), new SourceMediaSummary(
            "/media/a.mkv", "matroska,webm", 7_200_000, new FpsVerdict(24, 24, "cfr", "pts", "progressive", 100, 0),
            new VideoTrackInfo("h264", 1920, 1080, "yuv420p", "sdr", false, 0), [], [], 83));
        _worker = new MediaPlaybackWorker(
            _rooms,
            new MediaServerClient(new HttpClient(_media) { BaseAddress = new Uri("http://media.test") }),
            _clock,
            NullLogger<MediaPlaybackWorker>.Instance);
    }

    public void Dispose()
    {
        _worker.Dispose();
        _factory.Dispose();
    }

    private void Open(string connectionId, string audioCodec) => _rooms.OpenTicket(
        connectionId, 2, new PlaybackFile("/media/a.mkv", "video/mp4", 10, 20),
        new PlaybackOffer(new StreamTracks(
            new MediaPlaybackTrack("video-copy", "video", "copy", "h264"),
            new MediaPlaybackTrack($"audio-0-{audioCodec}", "audio", audioCodec, "dts")), 1), []);

    private Task SyncAsync(bool checkHealth = false) => _worker.SyncAsync(checkHealth, TestContext.Current.CancellationToken);

    [Fact]
    public async Task ViewersOfOneRoomShareTracksAndCommandsAreForwarded()
    {
        Open("host", "flac");
        Open("guest", "aac");
        await SyncAsync();
        await SyncAsync();

        var first = Assert.Single(_media.Calls).State!;
        Assert.Equal(["audio-0-aac", "audio-0-flac", "video-copy"], first.Tracks.Select(t => t.Id));
        Assert.Equal(new MediaPlaybackSource("/media/a.mkv", first.Source.FileKey, 83, 7_200_000), first.Source);

        _rooms.Seek("host", 60_000);
        await SyncAsync();

        var second = _media.Calls[^1].State!;
        Assert.Equal(60_000, second.Anchor.PositionMs);
        Assert.True(second.Revision > first.Revision && second.Seq > first.Seq);
    }

    [Fact]
    public async Task RestartedMediaServerGetsEverythingAgain()
    {
        Open("host", "flac");
        await SyncAsync(checkHealth: true);
        _media.Down = true;
        _rooms.Seek("host", 60_000);
        await SyncAsync();
        Assert.Single(_media.Calls);

        (_media.Down, _media.BootId) = (false, "boot-2");
        await SyncAsync(checkHealth: true);

        Assert.Equal(60_000, _media.Calls[^1].State!.Anchor.PositionMs);
        (_media.BootId, var before) = ("boot-3", _media.Calls.Count);
        await SyncAsync(checkHealth: true);
        Assert.Equal(before + 1, _media.Calls.Count);
    }

    // Coordinator restart mà media server thì không: Room cũ không còn ai nhận, phải dọn dù chưa có Room mới nào.
    [Fact]
    public async Task FirstContactClearsRoomsOfThePreviousRunOnce()
    {
        _media.Down = true;
        await SyncAsync();
        _media.Down = false;
        await SyncAsync();
        Open("host", "flac");
        await SyncAsync();

        Assert.Equal(1, _media.Clears);
        Assert.Equal("PUT", Assert.Single(_media.Calls).Method);
    }

    [Theory]
    [InlineData("<html>")]
    [InlineData("null")]
    public async Task StrangeHealthAnswerIsJustUnreachable(string body)
    {
        Open("host", "flac");
        _media.BrokenHealth = body;
        await SyncAsync(checkHealth: true);
        Assert.Empty(_media.Calls);

        _media.BrokenHealth = null;
        await SyncAsync(checkHealth: true);
        Assert.Single(_media.Calls);
    }

    [Fact]
    public async Task RoomNobodyWatchesIsReleased()
    {
        Open("host", "flac");
        await SyncAsync();
        _rooms.Leave("host");
        await SyncAsync();
        Assert.DoesNotContain(_media.Calls, c => c.Method == "DELETE");

        _clock.Advance(TimeSpan.FromMilliseconds(RoomPlaybackService.TicketGraceAfterLeaveMs + 1));
        await SyncAsync();

        Assert.Equal("DELETE", _media.Calls[^1].Method);
    }
}
