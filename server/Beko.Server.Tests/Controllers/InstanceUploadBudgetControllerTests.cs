using System.Net;
using System.Net.Http.Json;
using Beko.Server.Contracts;
using Beko.Server.Controllers;
using Beko.Server.Domain;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Controllers;

public sealed class InstanceUploadBudgetControllerTests(BekoAppFactory factory) : IClassFixture<BekoAppFactory>
{
    private WebApplicationFactory<Program> CreateConfiguredFactory(string uploadMbps = "100")
    {
        var clock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000));
        var dbPath = factory.CreateTempDbPath();
        return factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", dbPath);
            host.ConfigureAppConfiguration((_, cfg) => cfg.AddInMemoryCollection(
                new Dictionary<string, string?>(StringComparer.Ordinal)
                {
                    ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret",
                    ["BEKO_SERVER_UPLOAD_MBPS"] = uploadMbps,
                }));
            host.ConfigureTestServices(services =>
            {
                services.RemoveAll<TimeProvider>();
                services.AddSingleton<TimeProvider>(clock);
            });
        });
    }

    private static async Task<(HttpClient Client, string Token)> CreateAdminClientAsync(
        WebApplicationFactory<Program> configuredFactory,
        CancellationToken ct)
    {
        var client = configuredFactory.CreateClient();
        var created = await client.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Admin", "Host", null, true, null, null, null),
            ct);
        var payload = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;
        return (client, payload.AdminSession!.Token);
    }

    private static HttpRequestMessage WithAdmin(HttpMethod method, string path, string token, object body) =>
        new(method, path)
        {
            Content = JsonContent.Create(body),
            Headers = { { InstanceController.AdminTokenHeaderName, token } },
        };

    [Fact]
    public async Task AdminOverrideWinsOverMeasurementAndCanBeCleared()
    {
        var ct = TestContext.Current.CancellationToken;
        using var configured = CreateConfiguredFactory();
        var (client, token) = await CreateAdminClientAsync(configured, ct);

        using var measureReq = WithAdmin(
            HttpMethod.Post,
            "/api/instance/upload/measure",
            token,
            new RecordUploadMeasurementRequest(60, null));
        var measured = await client.SendAsync(measureReq, ct);
        Assert.Equal(HttpStatusCode.OK, measured.StatusCode);
        var afterMeasure = (await measured.Content.ReadFromJsonAsync<InstanceOverview>(ct))!;
        Assert.Equal(60, afterMeasure.UploadBudget.EffectiveMbps);
        Assert.Equal(UploadSources.Measured, afterMeasure.UploadBudget.Source);

        using var overrideReq = WithAdmin(
            HttpMethod.Put,
            "/api/instance/upload",
            token,
            new SetUploadOverrideRequest(40));
        var overridden = await client.SendAsync(overrideReq, ct);
        Assert.Equal(HttpStatusCode.OK, overridden.StatusCode);
        var afterOverride = (await overridden.Content.ReadFromJsonAsync<InstanceOverview>(ct))!;
        Assert.Equal(40, afterOverride.UploadBudget.EffectiveMbps);
        Assert.Equal(40, afterOverride.Usage.RemainingUploadMbps);
        Assert.Equal(UploadSources.Declared, afterOverride.UploadBudget.Source);

        using var clearReq = WithAdmin(
            HttpMethod.Put,
            "/api/instance/upload",
            token,
            new SetUploadOverrideRequest(null));
        var cleared = await client.SendAsync(clearReq, ct);
        var afterClear = (await cleared.Content.ReadFromJsonAsync<InstanceOverview>(ct))!;
        Assert.Equal(60, afterClear.UploadBudget.EffectiveMbps);
        Assert.Equal(UploadSources.Measured, afterClear.UploadBudget.Source);
    }

    [Fact]
    public async Task BudgetExhaustionIsExposedWithServerLoadReason()
    {
        var ct = TestContext.Current.CancellationToken;
        using var configured = CreateConfiguredFactory("100");
        var (client, _) = await CreateAdminClientAsync(configured, ct);

        var created = await client.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Đầy", "Host", null, false, null, null, 100),
            ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);

        var overview = (await client.GetFromJsonAsync<InstanceOverview>("/api/instance", ct))!;
        Assert.True(overview.BudgetDegrade.Degrade);
        Assert.Equal("degradeThenSkip", overview.BudgetDegrade.Action);
        Assert.Equal("serverLoad", overview.BudgetDegrade.Reason);
        Assert.Contains("không chờ", overview.BudgetDegrade.Message);
    }

    [Fact]
    public async Task RejectsUploadEndpointsWithoutAdminSession()
    {
        var ct = TestContext.Current.CancellationToken;
        using var configured = CreateConfiguredFactory();
        using var client = configured.CreateClient();

        using var req = new HttpRequestMessage(HttpMethod.Put, "/api/instance/upload")
        {
            Content = JsonContent.Create(new SetUploadOverrideRequest(40)),
        };
        var response = await client.SendAsync(req, ct);
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task RejectsNonPositiveUploadValues()
    {
        var ct = TestContext.Current.CancellationToken;
        using var configured = CreateConfiguredFactory();
        var (client, token) = await CreateAdminClientAsync(configured, ct);

        using var req = WithAdmin(
            HttpMethod.Post,
            "/api/instance/upload/measure",
            token,
            new RecordUploadMeasurementRequest(0, null));
        var response = await client.SendAsync(req, ct);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = (await response.Content.ReadFromJsonAsync<ApiErrorResponse>(ct))!;
        Assert.Equal("invalid_upload", error.Code);
    }
}
