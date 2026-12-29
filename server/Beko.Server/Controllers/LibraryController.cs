using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc;

namespace Beko.Server.Controllers;

// Library Media File và Media Analysis (#55). Host/admin quản lý file của instance; xác thực bằng admin token như
// các API admin khác (InstanceController.AdminTokenHeaderName).
[ApiController]
[Route("api/library")]
public sealed class LibraryController(
    MediaAnalysisService analysis,
    InstanceCoordinatorService coordinator,
    PreEncodeService preEncode,
    LibraryUploadService uploads,
    IHostApplicationLifetime lifetime) : ControllerBase
{
    [HttpPost("analysis")]
    public async Task<ActionResult<AnalyzeMediaFileResponse>> Analyze(
        [FromBody] AnalyzeMediaFileRequest request,
        CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(session.Error is null
                ? new ApiErrorResponse("admin_required", "Cần admin password để thêm file vào library.")
                : new ApiErrorResponse("admin_required", session.Error));
        }

        var result = await analysis.AnalyzeAsync(request, ct);
        return result.Payload is not null
            ? Ok(result.Payload)
            : StatusCode(result.HttpStatusCode, result.Error);
    }

    [HttpGet("analysis")]
    public async Task<ActionResult<IReadOnlyList<MediaAnalysis>>> List([FromQuery] string path, CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(session.Error is null
                ? new ApiErrorResponse("admin_required", "Cần admin password để xem library.")
                : new ApiErrorResponse("admin_required", session.Error));
        }

        return Ok(await analysis.ListAsync(path, ct));
    }

    [HttpGet("files")]
    public async Task<ActionResult<IReadOnlyList<MediaAnalysis>>> ListFiles(CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(session.Error is null
                ? new ApiErrorResponse("admin_required", "Cần admin password để xem library.")
                : new ApiErrorResponse("admin_required", session.Error));
        }

        return Ok(await analysis.ListLibraryFilesAsync(ct));
    }

    [HttpGet("media-files")]
    public ActionResult<LibraryFolder> ListMediaFolder()
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(new ApiErrorResponse(
                "admin_required",
                session.Error ?? "Cần admin password để xem library."));
        }

        return Ok(analysis.ListMediaFolder() with { Upload = uploads.Limits() });
    }

    // Thân yêu cầu là chính nội dung file, ghi thẳng ra đĩa: multipart sẽ phải đệm cả phim ra một file tạm khác trước.
    [HttpPut("media-files/{name}")]
    [DisableRequestSizeLimit]
    public async Task<ActionResult<LibraryFolderFile>> Upload(string name)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(new ApiErrorResponse(
                "admin_required",
                session.Error ?? "Cần admin password để tải file lên."));
        }

        // Lúc tắt, Kestrel chờ mọi yêu cầu xong, mà một phim có thể còn tải nhiều phút.
        using var stop = lifetime.ApplicationStopping.Register(HttpContext.Abort);
        var result = await uploads.SaveAsync(name, Request.ContentLength, Request.Body, HttpContext.RequestAborted);
        return StatusCode(result.HttpStatusCode, result.Payload is not null ? result.Payload : result.Error);
    }

    // Tạo trước Variant (#57, quality.md mục 6): mặc định là tạo khi cần, đây là tuỳ chọn của Host/admin.
    // Scope "file": một file; "library": các file đã có Media Analysis trong library (tối đa MaxJobsPerRequest).
    [HttpPost("pre-encode")]
    public async Task<ActionResult<PreEncodeResponse>> StartPreEncode(
        [FromBody] PreEncodeRequest request,
        CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(session.Error is null
                ? new ApiErrorResponse("admin_required", "Cần admin password để tạo trước Variant.")
                : new ApiErrorResponse("admin_required", session.Error));
        }

        var libraryPaths = request.Scope == PreEncodeScopes.Library
            ? await analysis.ListLibraryPathsAsync(ct)
            : [];
        var result = await preEncode.StartAsync(request, libraryPaths, ct);
        return result.Payload is not null ? Ok(result.Payload) : StatusCode(result.HttpStatusCode, result.Error);
    }

    [HttpGet("pre-encode")]
    public async Task<ActionResult<PreEncodeStatusResponse>> PreEncodeStatus(CancellationToken ct)
    {
        var adminToken = Request.Headers[InstanceController.AdminTokenHeaderName].FirstOrDefault();
        var session = coordinator.VerifyAdminSessionToken(adminToken);
        if (!session.Valid)
        {
            return Unauthorized(session.Error is null
                ? new ApiErrorResponse("admin_required", "Cần admin password để xem trạng thái tạo trước.")
                : new ApiErrorResponse("admin_required", session.Error));
        }

        await preEncode.RefreshAsync(ct);
        return Ok(preEncode.GetStatus());
    }
}
