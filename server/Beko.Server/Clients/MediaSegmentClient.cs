namespace Beko.Server.Clients;

// Tách khỏi MediaServerClient: đoạn đang tạo được chờ tới 10 s và truyền theo tốc độ mạng của Viewer, nên không dùng được
// timeout 2 s của các lệnh điều khiển. Trình duyệt đóng kết nối thì yêu cầu bị huỷ theo.
public sealed class MediaSegmentClient(HttpClient http)
{
    public Task<HttpResponseMessage> GetAsync(string roomId, string trackId, string rest, CancellationToken ct) =>
        http.GetAsync(
            new Uri($"/v1/playback/{Uri.EscapeDataString(roomId)}/{Uri.EscapeDataString(trackId)}/{rest}", UriKind.Relative),
            HttpCompletionOption.ResponseHeadersRead,
            ct);
}
