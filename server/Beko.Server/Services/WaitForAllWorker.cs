using Beko.Server.Hubs;
using Microsoft.AspNetCore.SignalR;

namespace Beko.Server.Services;

// Hết hạn đợt chờ không có ai gọi tới, nên coordinator tự kiểm theo nhịp rồi cho phòng chạy lại.
public sealed class WaitForAllWorker(
    RoomPlaybackService playback,
    IHubContext<RoomHub> hub,
    TimeProvider clock) : BackgroundService
{
    // Lựa chọn: trễ tối đa 100 ms so với deadline (≤ 1% timeout tối thiểu 5 s), bằng nhịp tính vùng phía web.
    public static readonly TimeSpan TickInterval = TimeSpan.FromMilliseconds(100);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TickInterval, clock);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            foreach (var update in playback.ExpireWaits())
            {
                await RoomBroadcast.SendAsync(hub.Clients, update);
            }
        }
    }
}
