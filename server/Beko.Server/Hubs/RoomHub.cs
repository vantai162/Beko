using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.AspNetCore.SignalR;

namespace Beko.Server.Hubs;

public sealed class RoomHub(TimeProvider clock, RoomPlaybackService playback) : Hub
{
    public ClockPong ClockPing(double clientSendMs)
    {
        var receivedMs = EpochMs.Precise(clock.GetUtcNow());
        return new ClockPong(clientSendMs, receivedMs, EpochMs.Precise(clock.GetUtcNow()));
    }

    public async Task<RoomSnapshot> JoinRoom(string inviteCode, string? displayName, string? viewerToken)
    {
        var snapshot = playback.Join(Context.ConnectionId, inviteCode, displayName, viewerToken)
                       ?? throw new HubException("room_not_found");
        await Groups.AddToGroupAsync(Context.ConnectionId, snapshot.RoomId);
        return snapshot;
    }

    public void ReportClock(ClockReport report) => playback.ReportClock(Context.ConnectionId, report);

    public void ReportFrameTimings(FrameTiming[] batch) => playback.ReportFrameTimings(Context.ConnectionId, batch);

    public void ReportViewerEvent(ViewerEventReport report)
    {
        if (!playback.ReportViewerEvent(Context.ConnectionId, report))
        {
            throw new HubException("invalid_viewer_event");
        }
    }

    public Task Play() => Broadcast(playback.Play(Context.ConnectionId));

    public Task Pause() => Broadcast(playback.Pause(Context.ConnectionId));

    public Task Seek(long positionMs) => Broadcast(playback.Seek(Context.ConnectionId, positionMs));

    public override Task OnDisconnectedAsync(Exception? exception)
    {
        playback.Leave(Context.ConnectionId);
        return base.OnDisconnectedAsync(exception);
    }

    // Người bấm cũng nhận lệnh qua cùng đường hẹn giờ với mọi người: Host không đi trước.
    private Task Broadcast(RoomCommand? command) =>
        command is null
            ? Task.CompletedTask
            : Clients.Group(command.RoomId).SendAsync(RoomHubEvents.PlaybackCommand, command.Command);
}
