namespace Beko.Server.Services;

// Worker nền ghi SQLite cho Room: xả ngay khi có thay đổi, checkpoint playhead mỗi 5s (state-persistence.md),
// quét hết hạn mỗi phút, và xả đồng bộ lần cuối khi SIGTERM.
public sealed partial class RoomPersistenceWorker(
    RoomPersistenceService persistence,
    InstanceCoordinatorService rooms,
    TimeProvider clock,
    ILogger<RoomPersistenceWorker> logger) : BackgroundService
{
    private readonly ILogger<RoomPersistenceWorker> _logger = logger;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var checkpointInterval = TimeSpan.FromMilliseconds(rooms.PlayheadCheckpointIntervalMs);
        var sweepInterval = TimeSpan.FromMilliseconds(rooms.RoomExpirySweepIntervalMs);

        try
        {
            await Task.WhenAll(
                RunDirtyFlushLoopAsync(stoppingToken),
                RunCheckpointLoopAsync(checkpointInterval, stoppingToken),
                RunExpirySweepLoopAsync(sweepInterval, stoppingToken));
        }
        finally
        {
            await persistence.FlushOnShutdownAsync(CancellationToken.None);
        }
    }

    private async Task RunDirtyFlushLoopAsync(CancellationToken stoppingToken)
    {
        try
        {
            while (await persistence.WaitForDirtyAsync(stoppingToken))
            {
                persistence.ConsumeWakeups();
                try
                {
                    await persistence.FlushPendingAsync(stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception ex)
                {
                    LogFlushDirtyFailed(ex);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
    }

    private async Task RunCheckpointLoopAsync(TimeSpan interval, CancellationToken stoppingToken)
    {
        try
        {
            using var timer = new PeriodicTimer(interval, clock);
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                try
                {
                    await persistence.SaveAliveCheckpointsAsync(stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception ex)
                {
                    LogCheckpointFailed(ex);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
    }

    private async Task RunExpirySweepLoopAsync(TimeSpan interval, CancellationToken stoppingToken)
    {
        try
        {
            using var timer = new PeriodicTimer(interval, clock);
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                try
                {
                    await persistence.SweepExpiredRoomsAsync(stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception ex)
                {
                    LogSweepFailed(ex);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Không ghi được snapshot Room xuống SQLite.")]
    private partial void LogFlushDirtyFailed(Exception ex);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Không cập nhật được last_alive_ms xuống SQLite.")]
    private partial void LogCheckpointFailed(Exception ex);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Lỗi quét Room hết hạn.")]
    private partial void LogSweepFailed(Exception ex);
}
