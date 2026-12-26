using Beko.Server.Contracts;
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
                await RoomBroadcast.SendAsync(hub.Clients, playback, update, stoppingToken);
            }

            foreach (var expired in playback.ExpireHostGraces())
            {
                var group = hub.Clients.Group(expired.RoomId);
                await RoomBroadcast.SendViewersAsync(hub.Clients, playback, expired.RoomId, stoppingToken);
                await group.SendAsync(RoomHubEvents.HostGraceChanged, expired.EndedHostGrace, stoppingToken);
                await group.SendAsync(RoomHubEvents.HostChanged, expired.Change, stoppingToken);
            }

            foreach (var endedBreak in playback.ExpireBreakCountdowns())
            {
                await hub.Clients.Group(endedBreak.RoomId).SendAsync(
                    RoomHubEvents.BreakStateChanged,
                    endedBreak.BreakState,
                    stoppingToken);
            }

            foreach (var endedMedia in playback.CompleteEndedMedia())
            {
                await RoomBroadcast.SendMediaEndedAsync(hub.Clients, playback, endedMedia, stoppingToken);
            }
        }
    }
}
