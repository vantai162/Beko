using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Beko.Server.Tests;

// Mỗi factory một file beko.db tạm, để test chạy song song không đụng nhau và không ghi vào thư mục build.
public sealed class BekoAppFactory : WebApplicationFactory<Program>
{
    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"beko-test-{Guid.NewGuid():N}.db");

    // Tên .test không bao giờ phân giải được: test không gọi nhầm media server đang chạy trên máy.
    protected override void ConfigureWebHost(IWebHostBuilder builder) => builder
        .UseSetting("BEKO_DB_PATH", _dbPath)
        .UseSetting("BEKO_MEDIA_URL", "http://media.test");

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        File.Delete(_dbPath);
    }
}
