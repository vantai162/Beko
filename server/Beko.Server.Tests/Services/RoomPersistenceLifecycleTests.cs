using System.Net;
using System.Net.Http.Json;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Repositories;
using Beko.Server.Services;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Services;

public sealed class RoomPersistenceLifecycleTests : IDisposable
{
    private readonly string _tempDir = Path.Combine(Path.GetTempPath(), $"beko-persist-{Guid.NewGuid():N}");
    private readonly string _dbPath;

    public RoomPersistenceLifecycleTests()
    {
        Directory.CreateDirectory(_tempDir);
        _dbPath = Path.Combine(_tempDir, "beko.db");
    }

    public void Dispose()
    {
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        if (Directory.Exists(_tempDir))
        {
            Directory.Delete(_tempDir, recursive: true);
        }
    }

    [Fact]
    public async Task EmptyRoomAutoPausesAndSurvivesCoordinatorRestartWithSourceSettingsHostAndHashedTokens()
    {
        var ct = TestContext.Current.CancellationToken;
        var fakeClock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_000_000));
        var moviePath = Path.Combine(_tempDir, "movie.mp4");
        await File.WriteAllBytesAsync(moviePath, [1, 2, 3, 4], ct);
        var f1 = new FileInfo(moviePath);
        var modifiedAtMs = new DateTimeOffset(f1.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
        var fileKey = MediaAnalysisService.FileKeyOf(moviePath, f1.Length, modifiedAtMs);

        string inviteCode;
        string roomId;
        string hostToken;
        string guestToken;
        string guestViewerId;

        using (var app1 = CreateApp(fakeClock))
        {
            await SeedMediaAnalysisAsync(app1, fileKey, moviePath, f1.Length, modifiedAtMs, durationMs: 120_000, ct);

            using var http = app1.CreateClient();
            var createRes = await http.PostAsJsonAsync(
                "/api/rooms",
                new CreateRoomRequest(
                    AdminPassword: "test-admin-secret",
                    RoomName: "Phim cuối tuần",
                    HostDisplayName: "Minh",
                    HostToken: null,
                    RememberAdmin: false,
                    MaxHeight: 720,
                    MaxFps: 30,
                    ReservedUploadMbps: 12,
                    WaitTimeoutMs: 15_000,
                    PlaybackControl: PlaybackControls.HostOnly,
                    Source: SourceKinds.MediaFile,
                    DeliveryMode: DeliveryModes.ServerStream,
                    PlayoutPriority: null,
                    SourceTarget: moviePath,
                    SyncPolicy: SyncPolicies.DegradeThenSkip),
                ct);
            Assert.Equal(HttpStatusCode.Created, createRes.StatusCode);
            var created = (await createRes.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;
            inviteCode = created.Room.InviteCode;
            roomId = created.Room.RoomId;
            hostToken = created.HostToken;

            await using var host = ConnectHub(app1);
            await using var guest = ConnectHub(app1);
            await host.StartAsync(ct);
            await guest.StartAsync(ct);

            await host.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Minh", hostToken, ct);
            var guestSnap = await guest.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Lan", null, ct);
            guestToken = guestSnap.ViewerToken;
            guestViewerId = guestSnap.ViewerId;

            await host.InvokeAsync("Play", ct);
            fakeClock.Advance(TimeSpan.FromMilliseconds(15_400 + CommandLead.MinCommandLeadMs));

            // Lan rời trước: phòng còn Minh nên vẫn chạy; khi Minh rời nốt -> Room trống tự pause tại vị trí hiện tại.
            await guest.StopAsync(ct);
            await WaitUntilAsync(() => CountConnectedViewers(app1, roomId) == 1, ct);
            Assert.True(app1.Services.GetRequiredService<RoomPlaybackService>().BuildPersistenceSnapshot(roomId)!.Playing);

            await host.StopAsync(ct);
            await WaitUntilAsync(() => CountConnectedViewers(app1, roomId) == 0, ct);

            var persistence = app1.Services.GetRequiredService<RoomPersistenceService>();
            await persistence.FlushPendingAsync(ct);

            await using var db = await app1.Services.GetRequiredService<IDbContextFactory<BekoDbContext>>().CreateDbContextAsync(ct);
            var viewerRows = await db.Viewers.AsNoTracking().Where(v => v.RoomId == roomId).ToListAsync(ct);
            Assert.Equal(2, viewerRows.Count);
            Assert.Contains(viewerRows, v => v.TokenHash == RoomIdentity.HashViewerToken(hostToken));
            Assert.Contains(viewerRows, v => v.TokenHash == RoomIdentity.HashViewerToken(guestToken));
            Assert.DoesNotContain(viewerRows, v => v.TokenHash == hostToken || v.TokenHash == guestToken);

            var roomRow = await db.Rooms.AsNoTracking().SingleAsync(r => r.Id == roomId, ct);
            Assert.False(roomRow.Playing);
            Assert.Equal(15_400, roomRow.AnchorPositionMs);
        }

        // Restart sang instance coordinator hoàn toàn mới đọc chung file beko.db.
        fakeClock.Advance(TimeSpan.FromMinutes(10));
        using (var app2 = CreateApp(fakeClock))
        {
            using var http2 = app2.CreateClient();
            var lookupRes = await http2.GetAsync($"/api/rooms/{inviteCode}", ct);
            Assert.Equal(HttpStatusCode.OK, lookupRes.StatusCode);
            var infoRestored = (await lookupRes.Content.ReadFromJsonAsync<RoomInfo>(ct))!;
            Assert.Equal("Phim cuối tuần", infoRestored.Name);
            Assert.Equal(SyncPolicies.DegradeThenSkip, infoRestored.SyncPolicy);
            Assert.Equal(PlaybackControls.HostOnly, infoRestored.PlaybackControl);
            Assert.Equal(720, infoRestored.Ceiling.MaxHeight);
            Assert.Equal(moviePath, infoRestored.SourceSpec?.Target);
            Assert.Equal(120_000, infoRestored.SourceSpec?.Media?.DurationMs);

            await using var guestAgain = ConnectHub(app2);
            await using var hostAgain = ConnectHub(app2);
            await guestAgain.StartAsync(ct);
            await hostAgain.StartAsync(ct);

            var restoredGuest = await guestAgain.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Tên mới", guestToken, ct);
            Assert.True(restoredGuest.Rejoined);
            Assert.False(restoredGuest.IsHost);
            Assert.Equal(guestViewerId, restoredGuest.ViewerId);
            Assert.Equal("Lan", restoredGuest.DisplayName);
            Assert.False(restoredGuest.Anchor.Playing);
            Assert.Equal(15_400, restoredGuest.Anchor.PositionMs);

            // Host chưa quay lại sau restart: Viewer vào trước mở một đợt grace, hết hạn thì có Host mới.
            Assert.Equal(
                fakeClock.GetUtcNow().ToUnixTimeMilliseconds() + HostGraceRules.DefaultGraceMs,
                restoredGuest.HostGrace?.DeadlineAtServerMs);

            var restoredHost = await hostAgain.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Khác", hostToken, ct);
            Assert.True(restoredHost.Rejoined);
            Assert.True(restoredHost.IsHost);
            Assert.Equal("Minh", restoredHost.DisplayName);
        }
    }

    [Fact]
    public async Task PlayingRoomExtrapolatesFromAliveCheckpointAndClearsLiveSourceTargetOnRestart()
    {
        var ct = TestContext.Current.CancellationToken;
        var fakeClock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(2_000_000));
        string inviteCode;
        string hostToken;
        long expectedPos;

        using (var app1 = CreateApp(fakeClock))
        {
            using var http = app1.CreateClient();
            var created = (await (await http.PostAsJsonAsync(
                "/api/rooms",
                new CreateRoomRequest(
                    "test-admin-secret",
                    "Live VB",
                    "Host",
                    null,
                    false,
                    null,
                    null,
                    null,
                    Source: SourceKinds.VirtualBrowser,
                    PlayoutPriority: PlayoutPriorities.Interactive,
                    SourceTarget: "https://example.org/watch",
                    SyncPolicy: SyncPolicies.DegradeThenSkip),
                ct)).Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;
            inviteCode = created.Room.InviteCode;
            hostToken = created.HostToken;

            await using var host = ConnectHub(app1);
            await host.StartAsync(ct);
            await host.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Host", hostToken, ct);

            await host.InvokeAsync("Play", ct);
            fakeClock.Advance(TimeSpan.FromMilliseconds(CommandLead.MinCommandLeadMs + 5_200));
            expectedPos = 5_200;

            var persistence = app1.Services.GetRequiredService<RoomPersistenceService>();
            await persistence.FlushPendingAsync(ct);
            await persistence.SaveAliveCheckpointsAsync(ct);
        }

        fakeClock.Advance(TimeSpan.FromSeconds(30));
        using (var app2 = CreateApp(fakeClock))
        {
            await using var host2 = ConnectHub(app2);
            await host2.StartAsync(ct);
            var restored = await host2.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Host", hostToken, ct);
            Assert.False(restored.Anchor.Playing);
            Assert.Equal(expectedPos, restored.Anchor.PositionMs);
            Assert.Equal(SourceKinds.VirtualBrowser, restored.SourceSpec.Source);
            Assert.Equal(PlayoutPriorities.Interactive, restored.SourceSpec.PlayoutPriority);
            Assert.Null(restored.SourceSpec.Target);
        }
    }

    [Fact]
    public async Task EmptyRoomExpiresIntoTombstoneAndReportsExpiredAcrossRestarts()
    {
        var ct = TestContext.Current.CancellationToken;
        var fakeClock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(5_000_000));
        string inviteCode;
        string roomId;

        using (var app1 = CreateApp(fakeClock, extraConfig: new Dictionary<string, string?> { ["BEKO_ROOM_EXPIRY_MS"] = "60000" }))
        {
            using var http = app1.CreateClient();
            var created = (await (await http.PostAsJsonAsync(
                "/api/rooms",
                new CreateRoomRequest("test-admin-secret", "Sắp hết hạn", "Host", null, false, 720, 30, 15),
                ct)).Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;
            inviteCode = created.Room.InviteCode;
            roomId = created.Room.RoomId;

            var persistence = app1.Services.GetRequiredService<RoomPersistenceService>();
            var coordinator = app1.Services.GetRequiredService<InstanceCoordinatorService>();

            fakeClock.Advance(TimeSpan.FromMilliseconds(59_000));
            await persistence.SweepExpiredRoomsAsync(ct);
            Assert.Equal(1, coordinator.GetOverview().Usage.ActiveRoomCount);
            Assert.Equal(HttpStatusCode.OK, (await http.GetAsync($"/api/rooms/{inviteCode}", ct)).StatusCode);

            fakeClock.Advance(TimeSpan.FromMilliseconds(1_500));
            await persistence.SweepExpiredRoomsAsync(ct);
            Assert.Equal(0, coordinator.GetOverview().Usage.ActiveRoomCount);
            Assert.Equal(0, coordinator.GetOverview().Usage.UsedUploadMbps);

            var expiredHttp = await http.GetAsync($"/api/rooms/{inviteCode}", ct);
            Assert.Equal(HttpStatusCode.Gone, expiredHttp.StatusCode);
            var err = (await expiredHttp.Content.ReadFromJsonAsync<ApiErrorResponse>(ct))!;
            Assert.Equal("room_expired", err.Code);
            Assert.Equal("Room đã hết hạn.", err.Message);

            var notFoundHttp = await http.GetAsync("/api/rooms/not-a-valid-code", ct);
            Assert.Equal(HttpStatusCode.NotFound, notFoundHttp.StatusCode);

            await using var viewer = ConnectHub(app1);
            await viewer.StartAsync(ct);
            var hubEx = await Assert.ThrowsAsync<HubException>(() =>
                viewer.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Lan", null, ct));
            Assert.Contains("room_expired", hubEx.Message, StringComparison.Ordinal);

            await using var db = await app1.Services.GetRequiredService<IDbContextFactory<BekoDbContext>>().CreateDbContextAsync(ct);
            var tombstone = await db.Rooms.AsNoTracking().SingleAsync(r => r.Id == roomId, ct);
            Assert.NotNull(tombstone.ExpiredAtMs);
            Assert.Null(tombstone.HostViewerRowId);
            Assert.Equal(string.Empty, tombstone.Name);
            Assert.Empty(await db.Viewers.AsNoTracking().Where(v => v.RoomId == roomId).ToListAsync(ct));
        }

        // Sau restart tombstone vẫn còn hiệu lực.
        using (var app2 = CreateApp(fakeClock))
        {
            using var http2 = app2.CreateClient();
            var expiredAfterRestart = await http2.GetAsync($"/api/rooms/{inviteCode}", ct);
            Assert.Equal(HttpStatusCode.Gone, expiredAfterRestart.StatusCode);
        }
    }

    [Fact]
    public async Task MediaEndedPausesAtFilmEndNotifiesRoomAndResetsOnSeekOrNextSource()
    {
        var ct = TestContext.Current.CancellationToken;
        var fakeClock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(10_000_000));
        var movie1 = Path.Combine(_tempDir, "ep1.mp4");
        var movie2 = Path.Combine(_tempDir, "ep2.mp4");
        await File.WriteAllBytesAsync(movie1, [1, 2, 3], ct);
        await File.WriteAllBytesAsync(movie2, [4, 5, 6], ct);

        using var app = CreateApp(fakeClock);
        var f1 = new FileInfo(movie1);
        var f1Modified = new DateTimeOffset(f1.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
        var f2 = new FileInfo(movie2);
        var f2Modified = new DateTimeOffset(f2.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
        await SeedMediaAnalysisAsync(
            app,
            MediaAnalysisService.FileKeyOf(movie1, f1.Length, f1Modified),
            movie1,
            f1.Length,
            f1Modified,
            durationMs: 10_000,
            ct);
        await SeedMediaAnalysisAsync(
            app,
            MediaAnalysisService.FileKeyOf(movie2, f2.Length, f2Modified),
            movie2,
            f2.Length,
            f2Modified,
            durationMs: 25_000,
            ct);

        using var http = app.CreateClient();
        var created = (await (await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest(
                "test-admin-secret",
                "Xem tập 1",
                "Host",
                null,
                false,
                null,
                null,
                null,
                Source: SourceKinds.MediaFile,
                DeliveryMode: DeliveryModes.ClientPlayback,
                SourceTarget: movie1),
            ct)).Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = ConnectHub(app);
        await using var guest = ConnectHub(app);
        var endCount = 0;
        var firstEndedTcs = new TaskCompletionSource<MediaEndedState>();
        var secondEndedTcs = new TaskCompletionSource<MediaEndedState>();
        var hostClearedTcs = new TaskCompletionSource<MediaEndedState>();
        var endedNoticeTcs = new TaskCompletionSource<RoomNotice>();

        guest.On<MediaEndedState>(RoomHubEvents.MediaEndedChanged, s =>
        {
            if (s.Ended)
            {
                endCount++;
                if (endCount == 1)
                {
                    firstEndedTcs.TrySetResult(s);
                }
                else
                {
                    secondEndedTcs.TrySetResult(s);
                }
            }
        });
        host.On<MediaEndedState>(RoomHubEvents.MediaEndedChanged, s =>
        {
            if (!s.Ended)
            {
                hostClearedTcs.TrySetResult(s);
            }
        });
        guest.On<RoomNotice>(RoomHubEvents.RoomNotice, n =>
        {
            if (n.Kind == RoomNoticeKinds.MediaEnded)
            {
                endedNoticeTcs.TrySetResult(n);
            }
        });

        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", created.Room.InviteCode, "Host", created.HostToken, ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", created.Room.InviteCode, "Lan", null, ct);

        await host.InvokeAsync("Play", ct);
        fakeClock.Advance(TimeSpan.FromMilliseconds(CommandLead.MinCommandLeadMs + 9_200));

        // 1. Trình duyệt báo hết phim gần cuối -> dừng ở 10_000 ms và báo cả phòng.
        await guest.InvokeAsync("ReportMediaEnded", ct);
        var ended = await firstEndedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.True(ended.Ended);
        Assert.Equal(10_000, ended.PositionMs);
        Assert.False(ended.Anchor.Playing);
        await endedNoticeTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        // Không phát lố quá cuối phim; nhưng Seek về 2_000 ms mở lại được.
        await host.InvokeAsync("Play", ct);
        var playback = app.Services.GetRequiredService<RoomPlaybackService>();
        Assert.Equal(10_000, playback.BuildPersistenceSnapshot(created.Room.RoomId)!.AnchorPositionMs);
        Assert.False(playback.BuildPersistenceSnapshot(created.Room.RoomId)!.Playing);

        await host.InvokeAsync("Seek", 2_000L, ct);
        var cleared = await hostClearedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.False(cleared.Ended);

        // 2. Đường timer server tự bắt hết phim khi chạy quá DurationMs -> WaitForAllWorker tự dừng và phát MediaEndedChanged.
        await host.InvokeAsync("Play", ct);
        fakeClock.Advance(TimeSpan.FromMilliseconds(CommandLead.MinCommandLeadMs + 8_500));
        var workerEnded = await secondEndedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.True(workerEnded.Ended);
        Assert.Equal(10_000, workerEnded.PositionMs);
        Assert.False(workerEnded.Anchor.Playing);

        await host.InvokeAsync("SetSource", new SetSourceRequest(SourceKinds.MediaFile, DeliveryModes.ClientPlayback, null, movie2), ct);
        await using var late = ConnectHub(app);
        await late.StartAsync(ct);
        var lateSnap = await late.InvokeAsync<RoomSnapshot>("JoinRoom", created.Room.InviteCode, "Chi", null, ct);
        Assert.False(lateSnap.MediaEnded);
        Assert.Equal(movie2, lateSnap.SourceSpec.Target);
    }

    private WebApplicationFactory<Program> CreateApp(
        FakeTimeProvider clock,
        IReadOnlyDictionary<string, string?>? extraConfig = null)
    {
        var values = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret",
            ["BEKO_MEDIA_ROOT"] = _tempDir,
        };
        if (extraConfig is not null)
        {
            foreach (var kv in extraConfig)
            {
                values[kv.Key] = kv.Value;
            }
        }

        return new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseSetting("BEKO_DB_PATH", _dbPath);
            builder.UseSetting("BEKO_MEDIA_URL", "http://media.test");
            builder.ConfigureAppConfiguration((_, cfg) => cfg.AddInMemoryCollection(values));
            builder.ConfigureServices(services => services.AddSingleton<TimeProvider>(clock));
        });
    }

    private static HubConnection ConnectHub(WebApplicationFactory<Program> app) =>
        new HubConnectionBuilder()
            .WithUrl(new Uri(app.Server.BaseAddress, "/hubs/room"), options =>
            {
                options.HttpMessageHandlerFactory = _ => app.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
            })
            .Build();

    private static async Task SeedMediaAnalysisAsync(
        WebApplicationFactory<Program> app,
        string fileKey,
        string path,
        long sizeBytes,
        long modifiedAtMs,
        long durationMs,
        CancellationToken ct)
    {
        var repo = app.Services.GetRequiredService<MediaAnalysisRepository>();
        var analyzedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var analysis = new MediaAnalysis(
            FileKey: fileKey,
            Path: path,
            FormatName: "mov,mp4,m4a,3gp,3g2,mj2",
            DurationMs: durationMs,
            Fps: new FpsVerdict(30, 30, "cfr", "high", "progressive", 100, 0),
            Video: new VideoTrackInfo("h264", 1280, 720, "yuv420p", "sdr", false, 2_000_000, "High", 31),
            Audio: [new AudioTrackInfo("aac", 2, "vie")],
            Subtitles: [],
            Warnings: [],
            AnalyzedAtMs: analyzedAtMs,
            SizeBytes: sizeBytes,
            ModifiedAtMs: modifiedAtMs,
            StartTimeMs: 0);
        var json = System.Text.Json.JsonSerializer.Serialize(analysis, System.Text.Json.JsonSerializerOptions.Web);
        await repo.SaveAsync(
            new MediaAnalysisRow
            {
                FileKey = fileKey,
                Path = path,
                AnalyzedAtMs = analyzedAtMs,
                ResultJson = json,
            },
            ct);
    }

    private static int CountConnectedViewers(WebApplicationFactory<Program> app, string roomId) =>
        app.Services.GetRequiredService<RoomPlaybackService>().Viewers(roomId).Count(v => v.Online);

    private static async Task WaitUntilAsync(Func<bool> predicate, CancellationToken ct)
    {
        for (var i = 0; i < 40; i++)
        {
            if (predicate())
            {
                return;
            }

            await Task.Delay(25, ct);
        }

        Assert.True(predicate());
    }
}
