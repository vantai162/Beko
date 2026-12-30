using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Beko.Server.Contracts;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Beko.Server.Tests.Controllers;

// Media Analysis (#55): coordinator gọi media server, lưu kết quả, không phân tích lại khi file không đổi.
public sealed class LibraryControllerTests(BekoAppFactory factory) : IClassFixture<BekoAppFactory>
{
    private const string AdminPassword = "test-admin-secret";

    // fakeMedia đếm số lần coordinator gọi media server và trả kết quả cố định.
    private sealed class FakeMedia : HttpMessageHandler
    {
        public int Calls { get; private set; }
        public bool Fail { get; set; }
        public MediaAnalyzeResponse Response { get; set; } = new(
            "/media/a.mkv", "matroska,webm", 60_000,
            new FpsVerdict(23.976, 29.97, "telecine", "idet", "tt", 90, 71),
            new VideoTrackInfo("h264", 1920, 1080, "yuv420p", "sdr", false, 8_000_000),
            [new AudioTrackInfo("ac3", 6, "jpn")],
            [],
            [new CostWarning("telecine", "Telecine (2:3 pulldown)")],
            1_700_000_000_000, false, 40_000_000);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            if (Fail)
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable));
            }

            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(Response),
            });
        }
    }

    private (WebApplicationFactory<Program> App, HttpClient Http, FakeMedia Media, string Dir) CreateApp()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"beko-media-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        var dbPath = factory.CreateTempDbPath();
        var fake = new FakeMedia();
        var app = factory
            .WithWebHostBuilder(host =>
            {
                host.UseSetting("BEKO_DB_PATH", dbPath);
                host.UseSetting("BEKO_MEDIA_ROOT", dir);
                host.ConfigureAppConfiguration((_, cfg) =>
                    cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = AdminPassword }));
                host.ConfigureTestServices(services =>
                    services.AddHttpClient<Beko.Server.Clients.MediaServerClient>(http =>
                    {
                        http.BaseAddress = new Uri("http://media.test");
                        http.Timeout = TimeSpan.FromSeconds(5);
                    }).ConfigurePrimaryHttpMessageHandler(() => fake));
            });
        var http = app.CreateClient();
        return (app, http, fake, dir);
    }

    private static async Task<string> AdminTokenAsync(HttpClient http, CancellationToken ct)
    {
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest(AdminPassword, "Phim", "Host", null, true, null, null, null),
            ct);
        created.EnsureSuccessStatusCode();
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;
        return room.AdminSession!.Token;
    }

    private static async Task<HttpResponseMessage> PostAnalysisAsync(
        HttpClient http,
        string token,
        string path,
        CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/library/analysis")
        {
            Content = JsonContent.Create(new AnalyzeMediaFileRequest(path)),
        };
        request.Headers.Add("X-Beko-Admin-Token", token);
        return await http.SendAsync(request, ct);
    }

    [Fact]
    public async Task AnalysisRequiresAdminToken()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, dir) = CreateApp();
        await using var _ = app;
        var file = Path.Combine(dir, "a.mkv");
        await File.WriteAllTextAsync(file, "x", ct);

        using var response = await PostAnalysisAsync(http, "sai-token", file, ct);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task MediaFilesListsVideosInTheMediaFolderForAdminOnly()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, dir) = CreateApp();
        await using var _ = app;
        Directory.CreateDirectory(Path.Combine(dir, "anime"));
        await File.WriteAllTextAsync(Path.Combine(dir, "anime", "tap-1.MKV"), "xyz", ct);
        await File.WriteAllTextAsync(Path.Combine(dir, "phim.mp4"), "x", ct);
        await File.WriteAllTextAsync(Path.Combine(dir, "phim.srt"), "x", ct);
        await File.WriteAllTextAsync(Path.Combine(dir, ".an.mp4"), "x", ct);

        using var denied = await http.GetAsync("/api/library/media-files", ct);
        Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);

        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/library/media-files");
        request.Headers.Add("X-Beko-Admin-Token", await AdminTokenAsync(http, ct));
        using var response = await http.SendAsync(request, ct);
        response.EnsureSuccessStatusCode();
        var folder = (await response.Content.ReadFromJsonAsync<LibraryFolder>(ct))!;

        Assert.False(folder.Truncated);
        Assert.Equal(["anime/tap-1.MKV", "phim.mp4"], folder.Files.Select(f => f.Name));
        Assert.Equal(Path.Combine(dir, "anime", "tap-1.MKV"), folder.Files[0].Path);
        Assert.Equal(3, folder.Files[0].SizeBytes);
    }

    private static async Task<HttpResponseMessage> UploadAsync(
        HttpClient http,
        string? token,
        string name,
        HttpContent content,
        CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, $"/api/library/media-files/{Uri.EscapeDataString(name)}")
        {
            Content = content,
        };
        if (token is not null)
        {
            request.Headers.Add("X-Beko-Admin-Token", token);
        }

        return await http.SendAsync(request, ct);
    }

    [Fact]
    public async Task UploadedFileAppearsInTheLibraryWithItsContent()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, dir) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);

        using var response = await UploadAsync(http, token, "Phim tập 1 #2.mkv", new ByteArrayContent([1, 2, 3]), ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var saved = (await response.Content.ReadFromJsonAsync<LibraryFolderFile>(ct))!;
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/library/media-files");
        request.Headers.Add("X-Beko-Admin-Token", token);
        using var listed = await http.SendAsync(request, ct);
        var folder = (await listed.Content.ReadFromJsonAsync<LibraryFolder>(ct))!;
        Assert.Null(folder.Upload!.LockedReason);
        Assert.Equal([saved], folder.Files);
        Assert.Equal([1, 2, 3], await File.ReadAllBytesAsync(Path.Combine(dir, "Phim tập 1 #2.mkv"), ct));
    }

    [Fact]
    public async Task UploadRequiresAdminToken()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, dir) = CreateApp();
        await using var _ = app;

        using var response = await UploadAsync(http, null, "a.mp4", new ByteArrayContent([1]), ct);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Empty(Directory.GetFiles(dir));
    }

    [Fact]
    public async Task UploadNeverOverwritesAnExistingFile()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, dir) = CreateApp();
        await using var _ = app;
        var existing = Path.Combine(dir, "a.mp4");
        await File.WriteAllTextAsync(existing, "cũ", ct);

        using var response = await UploadAsync(
            http, await AdminTokenAsync(http, ct), "a.mp4", new ByteArrayContent([1]), ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("cũ", await File.ReadAllTextAsync(existing, ct));
    }

    private sealed class BrokenUpload : HttpContent
    {
        protected override async Task SerializeToStreamAsync(Stream stream, System.Net.TransportContext? context)
        {
            await stream.WriteAsync(new byte[4096]);
            await stream.FlushAsync();
            throw new IOException("mất mạng");
        }

        protected override bool TryComputeLength(out long length)
        {
            length = 1_000_000;
            return true;
        }
    }

    [Fact]
    public async Task InterruptedUploadLeavesNothingInTheMediaFolder()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, dir) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);

        await Assert.ThrowsAnyAsync<Exception>(() => UploadAsync(http, token, "a.mp4", new BrokenUpload(), ct));

        for (var i = 0; i < 100 && Directory.GetFiles(dir).Length > 0; i++)
        {
            await Task.Delay(50, ct);
        }

        Assert.Empty(Directory.GetFiles(dir));
    }

    [Fact]
    public async Task AnalysisRejectsPathOutsideMediaRoot()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, _) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);
        var outside = Path.Combine(Path.GetTempPath(), "ngoai.mp4");
        await File.WriteAllTextAsync(outside, "x", ct);

        using var response = await PostAnalysisAsync(http, token, outside, ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task AnalysisReturnsNotFoundForMissingFile()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, dir) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);

        using var response = await PostAnalysisAsync(http, token, Path.Combine(dir, "khong-co.mkv"), ct);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task AnalysisIsCachedByFileContentAndNotRepeated()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, media, dir) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);
        var file = Path.Combine(dir, "a.mkv");
        await File.WriteAllTextAsync(file, "nội dung", ct);

        using var first = await PostAnalysisAsync(http, token, file, ct);
        first.EnsureSuccessStatusCode();
        var firstBody = (await first.Content.ReadFromJsonAsync<AnalyzeMediaFileResponse>(ct))!;
        var callsAfterFirst = media.Calls;

        using var second = await PostAnalysisAsync(http, token, file, ct);
        second.EnsureSuccessStatusCode();
        var secondBody = (await second.Content.ReadFromJsonAsync<AnalyzeMediaFileResponse>(ct))!;

        Assert.False(firstBody.FromCache);
        Assert.True(secondBody.FromCache);
        Assert.Equal(callsAfterFirst, media.Calls);
        Assert.Equal(firstBody.Analysis.FileKey, secondBody.Analysis.FileKey);
        Assert.Equal(firstBody.Analysis.Fps.TrueFps, secondBody.Analysis.Fps.TrueFps);
    }

    [Fact]
    public async Task AnalysisRunsAgainWhenFileChanges()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, media, dir) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);
        var file = Path.Combine(dir, "a.mkv");
        await File.WriteAllTextAsync(file, "ngắn", ct);

        using var first = await PostAnalysisAsync(http, token, file, ct);
        first.EnsureSuccessStatusCode();
        var callsAfterFirst = media.Calls;

        await File.WriteAllTextAsync(file, "nội dung dài hơn hẳn", ct);
        File.SetLastWriteTimeUtc(file, DateTime.UtcNow.AddSeconds(5));
        using var second = await PostAnalysisAsync(http, token, file, ct);
        second.EnsureSuccessStatusCode();
        var secondBody = (await second.Content.ReadFromJsonAsync<AnalyzeMediaFileResponse>(ct))!;

        Assert.False(secondBody.FromCache);
        Assert.True(media.Calls > callsAfterFirst);
    }

    [Fact]
    public async Task AnalysisReportsMediaServerFailureAsBadGateway()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, media, dir) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);
        var file = Path.Combine(dir, "a.mkv");
        await File.WriteAllTextAsync(file, "x", ct);
        media.Fail = true;

        using var response = await PostAnalysisAsync(http, token, file, ct);

        Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
    }

    [Fact]
    public async Task SavedAnalysisIsListedByPath()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, dir) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);
        var file = Path.Combine(dir, "a.mkv");
        await File.WriteAllTextAsync(file, "x", ct);
        (await PostAnalysisAsync(http, token, file, ct)).EnsureSuccessStatusCode();

        using var request = new HttpRequestMessage(
            HttpMethod.Get,
            $"/api/library/analysis?path={Uri.EscapeDataString(file)}");
        request.Headers.Add("X-Beko-Admin-Token", token);
        using var response = await http.SendAsync(request, ct);

        response.EnsureSuccessStatusCode();
        var listed = JsonElement.Parse(await response.Content.ReadAsStringAsync(ct));
        Assert.Equal(1, listed.GetArrayLength());
        Assert.Equal("telecine", listed[0].GetProperty("fps").GetProperty("kind").GetString());
    }

    // Tạo trước (#57) là thao tác admin, và không đoán thông số khi file chưa được phân tích.
    [Fact]
    public async Task PreEncodeRequiresAdminToken()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, _) = CreateApp();
        await using var _ = app;

        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/library/pre-encode")
        {
            Content = JsonContent.Create(new PreEncodeRequest("file", "/media/a.mkv")),
        };
        request.Headers.Add("X-Beko-Admin-Token", "sai-token");
        using var response = await http.SendAsync(request, ct);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task PreEncodeWithoutMediaAnalysisIsRejectedWithReasonInsteadOfGuessing()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, media, dir) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);
        var file = Path.Combine(dir, "chua-phan-tich.mkv");
        await File.WriteAllTextAsync(file, "x", ct);

        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/library/pre-encode")
        {
            Content = JsonContent.Create(new PreEncodeRequest("file", file)),
        };
        request.Headers.Add("X-Beko-Admin-Token", token);
        using var response = await http.SendAsync(request, ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = JsonElement.Parse(await response.Content.ReadAsStringAsync(ct));
        Assert.Contains("Media Analysis", error.GetProperty("message").GetString());
        Assert.Equal(0, media.Calls);
    }

    // Trạng thái tạo trước luôn nói ra hệ quả của lựa chọn (quality.md mục 6), kể cả khi chưa có việc nào.
    [Fact]
    public async Task PreEncodeStatusExplainsTheConsequence()
    {
        var ct = TestContext.Current.CancellationToken;
        var (app, http, _, _) = CreateApp();
        await using var _ = app;
        var token = await AdminTokenAsync(http, ct);

        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/library/pre-encode");
        request.Headers.Add("X-Beko-Admin-Token", token);
        using var response = await http.SendAsync(request, ct);

        response.EnsureSuccessStatusCode();
        var status = JsonElement.Parse(await response.Content.ReadAsStringAsync(ct));
        Assert.True(status.GetProperty("allowPreEncode").GetBoolean());
        Assert.Contains("Skip", status.GetProperty("message").GetString());
    }
}
