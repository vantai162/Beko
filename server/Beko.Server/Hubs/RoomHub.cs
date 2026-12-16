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
        await BroadcastViewers(snapshot.RoomId);
        return snapshot;
    }

    public void ReportClock(ClockReport report) => playback.ReportClock(Context.ConnectionId, report);

    public void ReportFrameTimings(FrameTiming[] batch) => playback.ReportFrameTimings(Context.ConnectionId, batch);

    public async Task ReportViewerEvent(ViewerEventReport report)
    {
        var outcome = playback.ReportViewerEvent(Context.ConnectionId, report);
        if (!outcome.Valid)
        {
            throw new HubException("invalid_viewer_event");
        }

        if (outcome.ChangedRoomId is { } roomId)
        {
            await BroadcastViewers(roomId);
        }
    }

    public async Task SetSyncPolicy(string policy)
    {
        var outcome = playback.SetSyncPolicy(Context.ConnectionId, policy);
        switch (outcome.Result)
        {
            case SyncPolicyResult.Invalid:
                throw new HubException("invalid_sync_policy");
            case SyncPolicyResult.NotHost:
                throw new HubException("not_host");
            case SyncPolicyResult.Changed:
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.SyncPolicyChanged, outcome.Change);
                break;
        }
    }

    public Task Play() => Broadcast(playback.Play(Context.ConnectionId));

    public Task Pause() => Broadcast(playback.Pause(Context.ConnectionId));

    public Task Seek(long positionMs) => Broadcast(playback.Seek(Context.ConnectionId, positionMs));

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        if (playback.Leave(Context.ConnectionId) is { } roomId)
        {
            await BroadcastViewers(roomId);
        }

        await base.OnDisconnectedAsync(exception);
    }

    private Task BroadcastViewers(string roomId) =>
        Clients.Group(roomId).SendAsync(RoomHubEvents.RoomViewers, playback.Viewers(roomId));

    // Người bấm cũng nhận lệnh qua cùng đường hẹn giờ với mọi người: Host không đi trước.
    private Task Broadcast(RoomCommand? command) =>
        command is null
            ? Task.CompletedTask
            : Clients.Group(command.RoomId).SendAsync(RoomHubEvents.PlaybackCommand, command.Command);
}
