using Beko.Server.Clients;
using Beko.Server.Domain;
using Beko.Server.Hubs;
using Beko.Server.Repositories;
using Beko.Server.Services;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);

// Log mỗi yêu cầu ghi cả đường dẫn, mà đường dẫn phát có playback ticket.
builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.Warning);

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<InstanceCoordinatorService>();
builder.Services.AddSingleton<RoomPlaybackService>();
builder.Services.AddSingleton<TelemetryService>();
builder.Services.AddSingleton<TelemetryRepository>();
builder.Services.AddSingleton<TelemetryWriter>();
builder.Services.AddSingleton<RoomStateRepository>();
builder.Services.AddSingleton<RoomPersistenceService>();
builder.Services.AddHostedService<RoomPersistenceWorker>();
builder.Services.AddSingleton<MediaAnalysisRepository>();
builder.Services.AddSingleton<MediaAnalysisService>();
builder.Services.AddSingleton<LibraryUploadService>();
builder.Services.AddSingleton<PreEncodeService>();
builder.Services.AddSingleton<PlaybackAccessService>();
builder.Services.AddSingleton<PlaybackSegmentService>();
builder.Services.AddHostedService(services => services.GetRequiredService<TelemetryWriter>());
builder.Services.AddHostedService<WaitForAllWorker>();
builder.Services.AddSingleton<MediaPlaybackWorker>();
builder.Services.AddHostedService(services => services.GetRequiredService<MediaPlaybackWorker>());
// beko.db (ADR 0002): /data/beko.db trong container (Dockerfile); chạy ngoài Docker thì nằm cạnh file chạy.
var dbPath = builder.Configuration["BEKO_DB_PATH"] is { Length: > 0 } configuredDbPath
    ? configuredDbPath
    : Path.Combine(AppContext.BaseDirectory, "beko.db");
builder.Services.AddDbContextFactory<BekoDbContext>(options => options.UseSqlite($"Data Source={dbPath}"));
builder.Services.AddControllers();
builder.Services.AddSignalR();
var mediaUrl = new Uri(builder.Configuration["BEKO_MEDIA_URL"] ?? "http://localhost:8080");
builder.Services.AddHttpClient<MediaServerClient>(http =>
{
    http.BaseAddress = mediaUrl;
    http.Timeout = MediaServerClient.RequestTimeout;
});
builder.Services.AddHttpClient<MediaSegmentClient>(http =>
{
    http.BaseAddress = mediaUrl;
    http.Timeout = Timeout.InfiniteTimeSpan;
});
// Mặc định mỗi yêu cầu tới media server ghi bốn dòng log; mỗi Viewer xin hai đoạn mỗi giây.
builder.Logging.AddFilter("System.Net.Http.HttpClient", LogLevel.Warning);

var app = builder.Build();

if (AdminPasswordPolicy.StartupError(app.Configuration["BEKO_ADMIN_PASSWORD"]) is { } startupError)
{
    await Console.Error.WriteLineAsync(startupError);
    return 1;
}

await app.Services.GetRequiredService<TelemetryRepository>().MigrateAsync(CancellationToken.None);
await app.Services.GetRequiredService<RoomPersistenceService>().RestoreAsync(CancellationToken.None);
app.Services.GetRequiredService<LibraryUploadService>().DeleteLeftovers();

app.MapControllers();
app.MapHub<RoomHub>("/hubs/room");

await app.RunAsync();
return 0;

public partial class Program;
