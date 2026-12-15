using Beko.Server.Clients;
using Beko.Server.Hubs;
using Beko.Server.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<InstanceCoordinatorService>();
builder.Services.AddSingleton<RoomPlaybackService>();
builder.Services.AddControllers();
builder.Services.AddSignalR();
builder.Services.AddHttpClient<MediaServerClient>(http =>
{
    http.BaseAddress = new Uri(builder.Configuration["BEKO_MEDIA_URL"] ?? "http://localhost:8080");
    http.Timeout = MediaServerClient.RequestTimeout;
});

var app = builder.Build();

app.MapControllers();
app.MapHub<RoomHub>("/hubs/room");

app.Run();

public partial class Program;
