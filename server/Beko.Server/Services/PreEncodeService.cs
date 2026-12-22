using System.Collections.Concurrent;
using Beko.Server.Clients;
using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Services;

// Tạo trước Variant (#57, quality.md mục 6): Host/admin chọn tạo trước theo file hoặc library, coordinator xếp
// việc và giữ trạng thái, media server chạy encode nền. Mặc định là tạo khi cần; tạo trước chỉ là tuỳ chọn.
public sealed class PreEncodeService(
    MediaServerClient media,
    InstanceCoordinatorService coordinator,
    MediaAnalysisService analysis,
    TimeProvider clock,
    ILogger<PreEncodeService> logger)
{
    private readonly ConcurrentDictionary<string, PreEncodeJobSpec> _jobs = new(StringComparer.Ordinal);

    // Bound on how many library files a single request may queue: a whole library could be thousands of files and
    // each job holds an encoder. Lựa chọn UX, đủ cho một library nhỏ tự host.
    public const int MaxJobsPerRequest = 20;

    public PreEncodeStatusResponse GetStatus()
    {
        var overview = coordinator.GetOverview();
        var consequence = PreEncodePolicy.Describe(overview.Ceiling.AllowPreEncode, HasGpu());
        var jobs = _jobs.Values.OrderByDescending(j => j.CreatedAtMs).ToArray();
        return new PreEncodeStatusResponse(
            overview.Ceiling.AllowPreEncode,
            HasGpu(),
            consequence.Message,
            jobs);
    }

    // HasGpu: GPU là tuỳ chọn của instance (transcode-variants.md §5.3). Coordinator không tự dò phần cứng của
    // media server; admin khai bằng BEKO_ENCODE_BACKEND, mặc định là CPU.
    public bool HasGpu() => coordinator.EncodeBackend != "libx264";

    public async Task<PreEncodeOperationResult> StartAsync(
        PreEncodeRequest request,
        IReadOnlyList<string> libraryPaths,
        CancellationToken ct)
    {
        var overview = coordinator.GetOverview();
        var allowed = overview.Ceiling.AllowPreEncode;

        var paths = request.Scope == PreEncodeScopes.Library
            ? libraryPaths.Take(MaxJobsPerRequest).ToArray()
            : [request.Path];

        if (paths.Length == 0)
        {
            return Failed(
                StatusCodes.Status400BadRequest,
                "invalid_request",
                "Không có file nào để tạo trước.");
        }

        var jobs = new List<PreEncodeJobSpec>(paths.Length);
        long totalBytes = 0;
        long totalMs = 0;
        var messages = new List<string>();
        foreach (var path in paths)
        {
            // Thời lượng và độ phân giải lấy từ Media Analysis đã lưu (#55); chưa phân tích thì nói ra, không đoán.
            var latest = await analysis.ListAsync(path, ct);
            if (latest.Count == 0)
            {
                messages.Add($"Bỏ qua {path}: chưa có Media Analysis.");
                continue;
            }

            var mediaAnalysis = latest[0];
            var plan = PreEncodePolicy.Plan(
                new PreEncodePlanRequest(
                    request.Scope,
                    request.TargetHeight ?? PreEncodePolicy.DefaultTargetHeight,
                    mediaAnalysis.Video?.Height ?? 0,
                    mediaAnalysis.DurationMs,
                    HasGpu(),
                    allowed));

            if (!plan.Allowed)
            {
                return Failed(
                    StatusCodes.Status409Conflict,
                    plan.ErrorCode ?? "pre_encode_failed",
                    plan.ErrorMessage ?? "Không tạo trước được.",
                    plan.Consequence);
            }

            var jobId = Guid.NewGuid().ToString("N");
            try
            {
                var started = await media.StartPreEncodeAsync(
                    new MediaPreEncodeRequest(
                        jobId,
                        mediaAnalysis.Path,
                        plan.TargetHeight,
                        mediaAnalysis.Video?.Height ?? 0,
                        mediaAnalysis.DurationMs),
                    ct);

                var spec = new PreEncodeJobSpec(
                    started.JobId,
                    request.Scope,
                    mediaAnalysis.Path,
                    started.TargetHeight,
                    started.Capped,
                    started.EstimatedOutputBytes,
                    started.EstimatedEncodeMs,
                    started.Backend,
                    started.State,
                    started.Reason,
                    clock.GetUtcNow().ToUnixTimeMilliseconds());
                _jobs[spec.JobId] = spec;
                jobs.Add(spec);
                totalBytes += spec.EstimatedOutputBytes;
                totalMs += spec.EstimatedEncodeMs;
                if (started.Capped)
                {
                    messages.Add($"{mediaAnalysis.Path}: {started.Reason}");
                }
            }
            catch (MediaServerException ex)
            {
                messages.Add($"Không tạo trước được {path}: {ex.Message}");
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
            {
                LogUnreachable(logger, path, ex.Message, ex);
                messages.Add($"Media server không trả lời khi tạo trước {path}.");
            }
        }

        if (jobs.Count == 0)
        {
            return Failed(
                StatusCodes.Status400BadRequest,
                "invalid_request",
                messages.Count > 0 ? string.Join(" ", messages) : "Không có file nào để tạo trước.");
        }

        messages.Insert(
            0,
            $"Đã xếp {jobs.Count} việc tạo trước: {PreEncodePolicy.DescribeEstimate(totalBytes, totalMs)}.");
        return new PreEncodeOperationResult(
            StatusCodes.Status200OK,
            new PreEncodeResponse(jobs, totalBytes, totalMs, string.Join(" ", messages)),
            null);
    }

    // Làm mới trạng thái các việc đang chạy từ media server; việc xong/lỗi giữ nguyên.
    public async Task<int> RefreshAsync(CancellationToken ct)
    {
        var updated = 0;
        foreach (var job in _jobs.Values)
        {
            if (job.State is PreEncodeStates.Done or PreEncodeStates.Failed or PreEncodeStates.Cancelled)
            {
                continue;
            }

            try
            {
                var status = await media.GetPreEncodeStatusAsync(job.JobId, ct);
                if (status is null)
                {
                    continue;
                }

                _jobs[job.JobId] = job with { State = status.State, Reason = status.Reason };
                updated++;
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or MediaServerException)
            {
                LogUnreachable(logger, job.Path, ex.Message, ex);
            }
        }

        return updated;
    }

    private static PreEncodeOperationResult Failed(int status, string code, string message, string? consequence = null) =>
        new(status, null, new ApiErrorResponse(code, consequence is null ? message : $"{message} {consequence}"));

    private static readonly Action<ILogger, string, string, Exception?> LogUnreachable =
        LoggerMessage.Define<string, string>(
            LogLevel.Warning,
            new EventId(1, "PreEncodeMediaServerUnreachable"),
            "Không gọi được media server cho tạo trước {Path}: {Message}");
}

public sealed record PreEncodeOperationResult(
    int HttpStatusCode,
    PreEncodeResponse? Payload,
    ApiErrorResponse? Error);
