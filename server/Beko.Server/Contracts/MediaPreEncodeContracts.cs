namespace Beko.Server.Contracts;

// Contract coordinator → media server cho tạo trước Variant (#57); đổi cùng
// media/internal/api/preencode_contract.go.

// MediaPreEncodeRequest là body của POST /v1/pre-encode.
public sealed record MediaPreEncodeRequest(
    string JobId,
    string Path,
    int TargetHeight,
    int OriginalHeight,
    long DurationMs);

// MediaPreEncodeResponse là ước tính media server trả ngay khi nhận việc.
public sealed record MediaPreEncodeResponse(
    string JobId,
    string State,
    int TargetHeight,
    bool Capped,
    long EstimatedOutputBytes,
    long EstimatedEncodeMs,
    string Backend,
    string Reason);

// MediaPreEncodeStatus trả ở GET /v1/pre-encode/{jobId}.
public sealed record MediaPreEncodeStatus(string JobId, string State, string OutputPath, string Reason);
