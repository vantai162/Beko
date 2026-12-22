using System.Globalization;

namespace Beko.Server.Domain;

// Chế độ tạo trước Variant (quality.md mục 6): mặc định tạo khi cần, tạo trước là lựa chọn của Host/admin.
public static class PreEncodeScopes
{
    public const string File = "file";
    public const string Library = "library";

    public static bool IsValid(string? scope) => scope is File or Library;
}

// Trạng thái một việc tạo trước.
public static class PreEncodeStates
{
    public const string Queued = "queued";
    public const string Running = "running";
    public const string Done = "done";
    public const string Failed = "failed";
    public const string Cancelled = "cancelled";
}

public sealed record PreEncodeConsequence(bool CanPreEncode, string? LockedReason, string Message);

public sealed record PreEncodePlanRequest(
    string Scope,
    int TargetHeight,
    int OriginalHeight,
    long DurationMs,
    bool HasGpu,
    bool AllowPreEncode);

public sealed record PreEncodePlan(
    bool Allowed,
    string? ErrorCode,
    string? ErrorMessage,
    int TargetHeight,
    bool Capped,
    long EstimatedOutputBytes,
    long EstimatedEncodeMs,
    string Backend,
    string Consequence);

public static class PreEncodePolicy
{
    // Mức mặc định tạo trước: 720p (transcode-variants.md §9, PreEncodeDefaultHeight). Lựa chọn UX: dưới gốc,
    // không upscale (quality.md mục 4) và là mức hầu hết máy yếu xem được.
    public const int DefaultTargetHeight = 720;

    // Số đo gốc, docs/research/transcode-variants.md [M1][M2] ở 720p: giây nội dung mã hoá mỗi giây (một luồng) và
    // byte đầu ra mỗi giây nội dung. Backend lạ coi như CPU.
    private const double ReferenceHeight = 720;

    private static readonly Dictionary<string, double> ThroughputAt720p = new(StringComparer.Ordinal)
    {
        ["libx264"] = 13.4,
        ["h264_nvenc"] = 18.8,
        ["h264_qsv"] = 20.1,
    };

    private static readonly Dictionary<string, double> OutputBytesPerSecondAt720p = new(StringComparer.Ordinal)
    {
        ["libx264"] = 5_310_000 / 52.2,
        ["h264_nvenc"] = 11_730_000 / 52.2,
        ["h264_qsv"] = 7_190_000 / 52.2,
    };

    public static string BackendFor(bool hasGpu) => hasGpu ? "h264_nvenc" : "libx264";

    // Hệ quả của lựa chọn phải được nói ra (quality.md mục 6): không tạo trước + không GPU thì Viewer yếu bị Skip
    // thay vì được hạ chất lượng.
    public static PreEncodeConsequence Describe(bool allowPreEncode, bool hasGpu) => (allowPreEncode, hasGpu) switch
    {
        (false, _) => new PreEncodeConsequence(
            false,
            "Instance đã tắt tạo trước Variant (BEKO_ALLOW_PRE_ENCODE=false).",
            "Không tạo trước: Viewer yếu có thể bị Skip thay vì được hạ chất lượng khi server hết slot mã hoá."),
        (true, false) => new PreEncodeConsequence(
            true,
            null,
            "Server không có GPU: tạo trước chạy bằng CPU nên chậm hơn, nhưng Viewer yếu vẫn được hạ chất lượng thay vì bị Skip."),
        (true, true) => new PreEncodeConsequence(
            true,
            null,
            "Server có GPU: tạo trước nhanh hơn và Viewer yếu được hạ chất lượng thay vì bị Skip."),
    };

    public static PreEncodePlan Plan(PreEncodePlanRequest request)
    {
        var consequence = Describe(request.AllowPreEncode, request.HasGpu);
        if (!PreEncodeScopes.IsValid(request.Scope))
        {
            return Failed("invalid_request", "Chọn tạo trước theo file hoặc theo library.", consequence.Message);
        }

        if (!request.AllowPreEncode)
        {
            return Failed("pre_encode_disabled", consequence.LockedReason ?? "Tạo trước đang bị tắt.", consequence.Message);
        }

        if (request.DurationMs <= 0)
        {
            return Failed("invalid_request", "Cần thời lượng file để ước tính dung lượng và thời gian.",
                consequence.Message);
        }

        var target = request.TargetHeight > 0 ? request.TargetHeight : DefaultTargetHeight;
        var capped = request.OriginalHeight > 0 && target > request.OriginalHeight;
        if (capped)
        {
            target = request.OriginalHeight;
        }

        var backend = BackendFor(request.HasGpu);
        var seconds = request.DurationMs / 1000.0;
        var pixelScale = Math.Pow(target / ReferenceHeight, 2);
        var throughput = ThroughputAt720p.TryGetValue(backend, out var measured) ? measured : ThroughputAt720p["libx264"];
        var bytesPerSecond = OutputBytesPerSecondAt720p.TryGetValue(backend, out var bytes)
            ? bytes
            : OutputBytesPerSecondAt720p["libx264"];

        return new PreEncodePlan(
            true,
            null,
            null,
            target,
            capped,
            (long)(seconds * bytesPerSecond * pixelScale),
            (long)Math.Round(seconds * pixelScale / throughput * 1000),
            backend,
            consequence.Message);
    }

    public static string DescribeEstimate(long outputBytes, long encodeMs) =>
        string.Create(
            CultureInfo.InvariantCulture,
            $"~{outputBytes / 1_000_000_000.0:0.##} GB, ~{encodeMs / 60_000.0:0.#} phút");

    private static PreEncodePlan Failed(string code, string message, string consequence) =>
        new(false, code, message, 0, false, 0, 0, "", consequence);
}
