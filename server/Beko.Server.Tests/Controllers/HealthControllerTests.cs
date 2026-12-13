using System.Net.Http.Json;
using Beko.Server.Clients;
using Beko.Server.Contracts;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace Beko.Server.Tests.Controllers;

public sealed class HealthControllerTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Fact]
    public async Task ReportsMediaErrorInsteadOfFailingWhenMediaServerIsDown()
    {
        using var client = factory
            .WithWebHostBuilder(host => host.ConfigureTestServices(services =>
                services.AddHttpClient<MediaServerClient>(http => http.BaseAddress = new Uri("http://127.0.0.1:1"))))
            .CreateClient();

        var health = await client.GetFromJsonAsync<CoordinatorHealth>(
            new Uri("/api/health", UriKind.Relative), TestContext.Current.CancellationToken);

        Assert.NotNull(health);
        Assert.Null(health.Media);
        Assert.NotNull(health.MediaError);
    }
}
