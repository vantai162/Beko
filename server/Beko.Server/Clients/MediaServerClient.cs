using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Beko.Server.Contracts;

namespace Beko.Server.Clients;

public sealed class MediaServerClient(HttpClient http)
{
    // Lựa chọn: API nội bộ trên cùng một máy; quá 2 s coi như media server không trả lời.
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(2);
    // Phân tích một file có thể giải mã cả video (idet, 6+ s cho file anime 52 s theo media-analysis-fps.md [F1]),
    // nên lệnh phân tích có timeout riêng, dài hơn hẳn.
    public static readonly TimeSpan AnalysisTimeout = TimeSpan.FromMinutes(5);

    public async Task<MediaHealth> GetHealthAsync(CancellationToken cancellationToken) =>
        await http.GetFromJsonAsync<MediaHealth>(new Uri("/v1/health", UriKind.Relative), cancellationToken)
        ?? throw new JsonException("Media server trả health rỗng.");

    public async Task<MediaAnalyzeResponse> AnalyzeAsync(
        MediaAnalyzeRequest request,
        CancellationToken cancellationToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(AnalysisTimeout);
        using var response = await http.PostAsJsonAsync(
            new Uri("/v1/analysis", UriKind.Relative),
            request,
            timeout.Token);
        if (!response.IsSuccessStatusCode)
        {
            ApiErrorResponse? error = null;
            try
            {
                error = await response.Content.ReadFromJsonAsync<ApiErrorResponse>(timeout.Token);
            }
            catch (Exception ex) when (ex is JsonException or NotSupportedException)
            {
                // Media server trả lỗi không kèm JSON: vẫn phải ra lỗi có mã, không thành 500.
            }

            throw new MediaServerException(
                response.StatusCode,
                error?.Code ?? "analysis_failed",
                error?.Message ?? "Media server từ chối phân tích.");
        }

        return await response.Content.ReadFromJsonAsync<MediaAnalyzeResponse>(timeout.Token)
            ?? throw new MediaServerException(response.StatusCode, "analysis_failed", "Media server trả kết quả rỗng.");
    }

    // Xin tạo trước một Variant. Là việc chạy nền ở media server nên dùng timeout ngắn như health, không chờ encode.
    public async Task<MediaPreEncodeResponse> StartPreEncodeAsync(
        MediaPreEncodeRequest request,
        CancellationToken cancellationToken)
    {
        using var response = await http.PostAsJsonAsync(
            new Uri("/v1/pre-encode", UriKind.Relative),
            request,
            cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            ApiErrorResponse? error = null;
            try
            {
                error = await response.Content.ReadFromJsonAsync<ApiErrorResponse>(cancellationToken);
            }
            catch (Exception ex) when (ex is JsonException or NotSupportedException)
            {
                // Media server trả lỗi không kèm JSON: vẫn phải ra lỗi có mã, không thành 500.
            }

            throw new MediaServerException(
                response.StatusCode,
                error?.Code ?? "pre_encode_failed",
                error?.Message ?? "Media server từ chối tạo trước.");
        }

        return await response.Content.ReadFromJsonAsync<MediaPreEncodeResponse>(cancellationToken)
            ?? throw new MediaServerException(response.StatusCode, "pre_encode_failed", "Media server trả kết quả rỗng.");
    }

    public async Task<MediaPreEncodeStatus?> GetPreEncodeStatusAsync(string jobId, CancellationToken cancellationToken)
    {
        using var response = await http.GetAsync(
            new Uri($"/v1/pre-encode/{Uri.EscapeDataString(jobId)}", UriKind.Relative),
            cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        return await response.Content.ReadFromJsonAsync<MediaPreEncodeStatus>(cancellationToken);
    }

    public async Task ClearPlaybackAsync(CancellationToken cancellationToken)
    {
        using var response = await http.DeleteAsync(new Uri("/v1/playback", UriKind.Relative), cancellationToken);
        response.EnsureSuccessStatusCode();
    }

    public async Task PutPlaybackAsync(string roomId, MediaPlaybackState state, CancellationToken cancellationToken)
    {
        using var response = await http.PutAsJsonAsync(PlaybackUri(roomId), state, cancellationToken);
        response.EnsureSuccessStatusCode();
    }

    public async Task DeletePlaybackAsync(string roomId, CancellationToken cancellationToken)
    {
        using var response = await http.DeleteAsync(PlaybackUri(roomId), cancellationToken);
        response.EnsureSuccessStatusCode();
    }

    private static Uri PlaybackUri(string roomId) =>
        new($"/v1/playback/{Uri.EscapeDataString(roomId)}", UriKind.Relative);
}

public sealed class MediaServerException(HttpStatusCode statusCode, string code, string message)
    : Exception(message)
{
    public HttpStatusCode StatusCode { get; } = statusCode;
    public string Code { get; } = code;
}
