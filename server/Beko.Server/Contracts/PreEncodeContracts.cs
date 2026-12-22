namespace Beko.Server.Contracts;

// Contract web ↔ coordinator cho tạo trước Variant (#57); đổi cùng web/src/lib/contracts.ts.
// Tham chiếu quyết định: docs/product/quality.md mục 6.

// POST /api/library/pre-encode: bật tạo trước cho một file hoặc cả library.
public sealed record PreEncodeRequest(string Scope, string Path, int? TargetHeight = null);

// Một việc tạo trước mà Host xem được.
public sealed record PreEncodeJobSpec(
    string JobId,
    string Scope,
    string Path,
    int TargetHeight,
    bool Capped,
    long EstimatedOutputBytes,
    long EstimatedEncodeMs,
    string Backend,
    string State,
    string Reason,
    long CreatedAtMs);

// Kết quả của một lần xin tạo trước: ước tính tổng và các việc đã xếp.
public sealed record PreEncodeResponse(
    IReadOnlyList<PreEncodeJobSpec> Jobs,
    long TotalEstimatedOutputBytes,
    long TotalEstimatedEncodeMs,
    string Message);

// GET /api/library/pre-encode: trạng thái mọi việc tạo trước của instance.
public sealed record PreEncodeStatusResponse(
    bool AllowPreEncode,
    bool HasGpu,
    string Message,
    IReadOnlyList<PreEncodeJobSpec> Jobs);
