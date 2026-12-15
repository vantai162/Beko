using Beko.Server.Repositories;

namespace Beko.Server.Services;

// Ghi timeline xuống SQLite theo lô; lần cuối khi tắt (SIGTERM) để không mất phần đang chờ.
public sealed partial class TelemetryWriter(
    TelemetryService telemetry,
    TelemetryRepository repository,
    TimeProvider clock,
    ILogger<TelemetryWriter> logger) : BackgroundService
{
    // Lựa chọn: 1 s một transaction; 5 Viewer gửi ~5 lô/s, SQLite mặc định ghi ~10 000 dòng/s (state-persistence.md).
    public static readonly TimeSpan FlushInterval = TimeSpan.FromSeconds(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(FlushInterval, clock);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                await FlushAsync(stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }

        await FlushAsync(CancellationToken.None);
    }

    public async Task FlushAsync(CancellationToken ct)
    {
        var rows = telemetry.Drain(clock.GetUtcNow().ToUnixTimeMilliseconds());
        try
        {
            await repository.AppendAsync(rows, ct);
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            LogWriteFailed(error, rows.Count);
        }
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "Không ghi được {Count} dòng telemetry")]
    private partial void LogWriteFailed(Exception error, int count);
}
