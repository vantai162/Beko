using Beko.Server.Clients;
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
builder.Services.AddSingleton<MediaAnalysisRepository>();
builder.Services.AddSingleton<MediaAnalysisService>();
builder.Services.AddSingleton<PreEncodeService>();
builder.Services.AddSingleton<PlaybackAccessService>();
builder.Services.AddHostedService(services => services.GetRequiredService<TelemetryWriter>());
builder.Services.AddHostedService<WaitForAllWorker>();
// beko.db (ADR 0002): /data/beko.db trong container (Dockerfile); chạy ngoài Docker thì nằm cạnh file chạy.
var dbPath = builder.Configuration["BEKO_DB_PATH"] is { Length: > 0 } configuredDbPath
    ? configuredDbPath
    : Path.Combine(AppContext.BaseDirectory, "beko.db");
builder.Services.AddDbContextFactory<BekoDbContext>(options => options.UseSqlite($"Data Source={dbPath}"));
builder.Services.AddControllers();
builder.Services.AddSignalR();
builder.Services.AddHttpClient<MediaServerClient>(http =>
{
    http.BaseAddress = new Uri(builder.Configuration["BEKO_MEDIA_URL"] ?? "http://localhost:8080");
    http.Timeout = MediaServerClient.RequestTimeout;
});

var app = builder.Build();

await app.Services.GetRequiredService<TelemetryRepository>().MigrateAsync(CancellationToken.None);

app.MapControllers();
app.MapHub<RoomHub>("/hubs/room");

await app.RunAsync();

public partial class Program;
