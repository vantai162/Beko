using System.Net.Http.Json;
using Beko.Server.Contracts;

namespace Beko.Server.Clients;

public sealed class MediaServerClient(HttpClient http)
{
    // Lựa chọn: API nội bộ trên cùng một máy; quá 2 s coi như media server không trả lời.
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(2);

    public async Task<MediaHealth> GetHealthAsync(CancellationToken cancellationToken) =>
        await http.GetFromJsonAsync<MediaHealth>(new Uri("/v1/health", UriKind.Relative), cancellationToken)
        ?? throw new InvalidOperationException("Media server trả health rỗng.");
}
