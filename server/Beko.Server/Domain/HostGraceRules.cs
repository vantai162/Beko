namespace Beko.Server.Domain;

public static class HostGraceRules
{
    // Lựa chọn UX (user-journey.md, sync-policy.md mục 17): giữ quyền Host 60 s khi Host thoát trước khi tự chuyển.
    public const long DefaultGraceMs = 60_000;
}
