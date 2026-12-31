using Beko.Server.Clients;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.AspNetCore.SignalR;

namespace Beko.Server.Hubs;

public sealed class RoomHub(
    TimeProvider clock,
    RoomPlaybackService playback,
    PlaybackAccessService access,
    MediaServerClient? media = null,
    MediaAnalysisService? analysis = null,
    ServerStreamTargetService? targets = null) : Hub
{
    public ClockPong ClockPing(double clientSendMs)
    {
        var receivedMs = EpochMs.Precise(clock.GetUtcNow());
        return new ClockPong(clientSendMs, receivedMs, EpochMs.Precise(clock.GetUtcNow()));
    }

    public async Task<RoomSnapshot> JoinRoom(string inviteCode, string? displayName, string? viewerToken)
    {
        await BroadcastExpiredHostGraces();
        var snapshot = playback.Join(Context.ConnectionId, inviteCode, displayName, viewerToken);
        if (snapshot is null)
        {
            throw new HubException(playback.IsExpiredInviteCode(inviteCode) ? "room_expired" : "room_not_found");
        }
        await Groups.AddToGroupAsync(Context.ConnectionId, snapshot.RoomId);
        await BroadcastViewers(snapshot.RoomId);
        if (snapshot.HostGrace is { Active: false, EndReason: HostGraceEndReasons.Returned })
        {
            await Clients.Group(snapshot.RoomId).SendAsync(RoomHubEvents.HostGraceChanged, snapshot.HostGrace);
        }

        await Clients.Group(snapshot.RoomId).SendAsync(
            RoomHubEvents.RoomNotice,
            new RoomNotice(
                RoomNoticeKinds.ViewerJoined,
                snapshot.DisplayName,
                null,
                snapshot.HostGrace is { Active: false, EndReason: HostGraceEndReasons.Returned }
                    ? "hostReturned"
                    : snapshot.Rejoined
                        ? "rejoined"
                        : null,
                clock.GetUtcNow().ToUnixTimeMilliseconds(),
                IsMajor: false));
        if (snapshot.Rejoined && snapshot.Wait.Active && snapshot.Wait.Waiting.Any(w => w.ViewerId == snapshot.ViewerId))
        {
            await Broadcast(new RoomUpdate(snapshot.RoomId, null, snapshot.Wait));
        }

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

        await Broadcast(outcome.Update);
    }

    public async Task ForceRun()
    {
        var outcome = playback.ForceRun(Context.ConnectionId);
        if (outcome.Result == WaitActionResult.NotAllowed)
        {
            throw new HubException("not_allowed");
        }

        await Broadcast(outcome.Update);
    }

    public Task WithdrawFromWait() => Broadcast(playback.WithdrawFromWait(Context.ConnectionId).Update);

    public async Task SetWaitTimeout(long timeoutMs)
    {
        var outcome = playback.SetWaitTimeout(Context.ConnectionId, timeoutMs);
        switch (outcome.Result)
        {
            case WaitTimeoutResult.Invalid:
                throw new HubException("invalid_wait_timeout");
            case WaitTimeoutResult.NotHost:
                throw new HubException("not_host");
            default:
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.WaitTimeoutChanged, outcome.Change);
                await Broadcast(outcome.Update);
                break;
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
            case SyncPolicyResult.LockedByInteractive:
                throw new HubException("wait_for_all_locked_interactive");
            case SyncPolicyResult.Changed:
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.SyncPolicyChanged, outcome.Change);
                await Broadcast(outcome.Update);
                break;
        }
    }

    public async Task JumpToLive()
    {
        var outcome = playback.JumpToLive(Context.ConnectionId);
        switch (outcome.Result)
        {
            case JumpToLiveResult.NotHost:
                throw new HubException("not_host");
            case JumpToLiveResult.NotLive:
                throw new HubException("jump_to_live_only_for_live_source");
            case JumpToLiveResult.RequiresWaitForAll:
                throw new HubException("jump_to_live_requires_wait_for_all");
            case JumpToLiveResult.Jumped:
                await Broadcast(outcome.Update);
                if (outcome.Notice is not null)
                {
                    await BroadcastNotice(new RoomNoticeOutcome(outcome.RoomId!, outcome.Notice));
                }

                break;
        }
    }

    public async Task<string> RotateInvite()
    {
        var outcome = playback.RotateInvite(Context.ConnectionId);
        switch (outcome.Result)
        {
            case RotateInviteResult.NotHost:
                throw new HubException("not_host");
            case RotateInviteResult.NotFound:
                throw new HubException("room_not_found");
            default:
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.InviteChanged, outcome.Change);
                return outcome.InviteCode!;
        }
    }

    public async Task SetSource(SetSourceRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var isMediaFile = string.Equals(request.Source?.Trim(), SourceKinds.MediaFile, StringComparison.Ordinal);
        var mediaSummary = isMediaFile && analysis is not null && !string.IsNullOrWhiteSpace(request.Target)
            ? await analysis.FindLatestSummaryAsync(request.Target, Context.ConnectionAborted)
            : null;

        var outcome = playback.SetSource(Context.ConnectionId, request, mediaSummary);
        switch (outcome.Result)
        {
            case SetSourceResult.NotHost:
                throw new HubException("not_host");
            case SetSourceResult.Invalid:
                throw new HubException($"invalid_source:{outcome.ErrorMessage}");
            default:
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.SourceChanged, outcome.Change);
                await BroadcastViewers(outcome.RoomId!);
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.RoomCapabilitiesChanged, outcome.Capabilities);
                if (outcome.WaitUpdate is not null)
                {
                    await Broadcast(outcome.WaitUpdate);
                }

                if (outcome.SyncPolicyChange is not null)
                {
                    await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.SyncPolicyChanged, outcome.SyncPolicyChange);
                }

                if (outcome.BreakState is not null)
                {
                    await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState);
                }

                if (outcome.LiveState is not null)
                {
                    await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.LiveStateChanged, outcome.LiveState);
                }

                break;
        }
    }

    public async Task ReportViewerCapabilities(ViewerCapabilityReportRequest report)
    {
        var outcome = playback.ReportViewerCapabilities(Context.ConnectionId, report);
        if (outcome.Accepted && outcome.RoomId is { } roomId)
        {
            await Clients.Group(roomId).SendAsync(RoomHubEvents.RoomCapabilitiesChanged, outcome.Capabilities);
        }
    }

    // Viewer xin phát Source đang chọn bằng Playback Method mà máy họ cần (#47).
    public PlaybackGrant OpenPlayback(OpenPlaybackRequest request) => access.Open(Context.ConnectionId, request);

    // Signaling WebRTC đi qua coordinator (docs/research/service-boundary.md); media server tạo offer đã gom đủ ICE.
    public async Task<ServerStreamOffer> StartServerStream(ServerStreamLayerRequest? request = null)
    {
        var id = RequireServerStreamViewer();
        return await media!.OfferViewerAsync(id.RoomId, id.ViewerId, request ?? new ServerStreamLayerRequest(), Context.ConnectionAborted);
    }

    public async Task SendSdpAnswer(ServerStreamAnswer answer)
    {
        var id = RequireServerStreamViewer();
        await media!.AnswerViewerAsync(id.RoomId, id.ViewerId, answer, Context.ConnectionAborted);
    }

    public async Task<ServerStreamLayerResponse> SetServerStreamLayer(ServerStreamLayerRequest request)
    {
        var id = RequireServerStreamViewer();
        return await media!.SetViewerLayerAsync(id.RoomId, id.ViewerId, request, Context.ConnectionAborted);
    }

    public async Task StopServerStream()
    {
        var id = RequireServerStreamViewer();
        await media!.RemoveViewerAsync(id.RoomId, id.ViewerId, Context.ConnectionAborted);
    }

    public double GetServerStreamTarget()
    {
        var id = RequireServerStreamViewer();
        return targets?.Target(id.RoomId) ?? 0;
    }

    // Mỗi Viewer báo mức sàn mỗi 500 ms; target đổi thì cả Room được báo (RoomTarget, #5).
    public async Task ReportServerStreamFloor(double floorMs)
    {
        var id = RequireServerStreamViewer();
        if (targets?.ReportFloor(id.RoomId, id.ViewerId, floorMs) is { } target)
        {
            await Clients.Group(id.RoomId).SendAsync(RoomHubEvents.ServerStreamTargetChanged, target);
        }
    }

    private (string RoomId, string ViewerId) RequireServerStreamViewer()
    {
        if (media is null ||
            playback.ViewerIdentity(Context.ConnectionId) is not { } id ||
            playback.CurrentSource(Context.ConnectionId) is not { } current ||
            current.Spec.Source != SourceKinds.MediaFile ||
            current.Spec.DeliveryMode != DeliveryModes.ServerStream)
        {
            throw new HubException("server_stream_unavailable");
        }

        return id;
    }

    public async Task SetPlaybackControl(string playbackControl)
    {
        var outcome = playback.SetPlaybackControl(Context.ConnectionId, playbackControl);
        switch (outcome.Result)
        {
            case RoomSettingResult.Invalid:
                throw new HubException("invalid_playback_control");
            case RoomSettingResult.NotHost:
                throw new HubException("not_host");
            case RoomSettingResult.Changed:
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.PlaybackControlChanged, outcome.Change);
                break;
        }
    }

    public async Task SetPlayoutPriority(string playoutPriority)
    {
        var outcome = playback.SetPlayoutPriority(Context.ConnectionId, playoutPriority);
        switch (outcome.Result)
        {
            case RoomSettingResult.Invalid:
                throw new HubException("invalid_playout_priority");
            case RoomSettingResult.NotHost:
                throw new HubException("not_host");
            case RoomSettingResult.NotLive:
                throw new HubException("playout_priority_only_for_live_source");
            case RoomSettingResult.Changed:
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.PlayoutPriorityChanged, outcome.Change);
                if (outcome.SyncPolicyChange is not null)
                {
                    await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.SyncPolicyChanged, outcome.SyncPolicyChange);
                }

                if (outcome.WaitUpdate is not null)
                {
                    await Broadcast(outcome.WaitUpdate);
                }

                if (outcome.LiveState is not null)
                {
                    await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.LiveStateChanged, outcome.LiveState);
                }

                break;
        }
    }

    public async Task SetQualityCeiling(SetQualityCeilingRequest request)
    {
        var outcome = playback.SetQualityCeiling(Context.ConnectionId, request);
        switch (outcome.Result)
        {
            case RoomSettingResult.NotHost:
                throw new HubException("not_host");
            case RoomSettingResult.Invalid:
                throw new HubException($"invalid_quality_ceiling:{outcome.ErrorMessage}");
            case RoomSettingResult.Changed:
                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.QualityCeilingChanged, outcome.Change);
                break;
        }
    }

    public async Task TransferHost(string targetViewerId)
    {
        var outcome = playback.TransferHost(Context.ConnectionId, targetViewerId);
        switch (outcome.Result)
        {
            case TransferHostResult.NotHost:
                throw new HubException("not_host");
            case TransferHostResult.AlreadyHost:
                throw new HubException("already_host");
            case TransferHostResult.TargetNotFound:
                throw new HubException("target_viewer_not_found");
            case TransferHostResult.Transferred:
                await BroadcastViewers(outcome.RoomId!);
                if (outcome.EndedHostGrace is not null)
                {
                    await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.HostGraceChanged, outcome.EndedHostGrace);
                }

                await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.HostChanged, outcome.Change);
                break;
        }
    }

    public async Task<ClaimHostResponse> ClaimHost(ClaimHostRequest request)
    {
        var callerIp = Context.GetHttpContext()?.Connection.RemoteIpAddress;
        var callerKey = callerIp is null
            ? "local"
            : (callerIp.IsIPv4MappedToIPv6 ? callerIp.MapToIPv4() : callerIp).ToString();

        var outcome = playback.ClaimHost(Context.ConnectionId, callerKey, request);
        if (outcome.Response.Succeeded && outcome.RoomId is { } roomId)
        {
            await BroadcastViewers(roomId);
            if (outcome.EndedHostGrace is not null)
            {
                await Clients.Group(roomId).SendAsync(RoomHubEvents.HostGraceChanged, outcome.EndedHostGrace);
            }

            if (outcome.Change is not null)
            {
                await Clients.Group(roomId).SendAsync(RoomHubEvents.HostChanged, outcome.Change);
            }
        }

        return outcome.Response;
    }

    public async Task KickViewer(string targetViewerId)
    {
        var outcome = playback.KickViewer(Context.ConnectionId, targetViewerId);
        switch (outcome.Result)
        {
            case KickViewerResult.NotHost:
                throw new HubException("not_host");
            case KickViewerResult.CannotKickSelf:
                throw new HubException("cannot_kick_self");
            case KickViewerResult.TargetNotFound:
                throw new HubException("target_viewer_not_found");
            case KickViewerResult.Kicked:
                var roomId = outcome.RoomId!;
                var notice = new KickNotice(roomId, outcome.HostDisplayName!);
                foreach (var connId in outcome.KickedConnectionIds ?? [])
                {
                    await Clients.Client(connId).SendAsync(RoomHubEvents.Kicked, notice);
                    await Groups.RemoveFromGroupAsync(connId, roomId);
                    if (playback.ViewerIdentity(connId) is { } kickedId)
                    {
                        await RemoveServerStreamViewer(kickedId.RoomId, kickedId.ViewerId);
                    }
                }

                await BroadcastViewers(roomId);
                await Clients.Group(roomId).SendAsync(RoomHubEvents.RoomCapabilitiesChanged, outcome.Capabilities ?? []);
                await Clients.Group(roomId).SendAsync(
                    RoomHubEvents.RoomNotice,
                    new RoomNotice(
                        RoomNoticeKinds.ViewerKicked,
                        outcome.HostDisplayName!,
                        outcome.TargetDisplayName,
                        null,
                        clock.GetUtcNow().ToUnixTimeMilliseconds(),
                        IsMajor: true));
                if (outcome.BreakState is not null)
                {
                    await Clients.Group(roomId).SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState);
                }

                await Broadcast(outcome.WaitUpdate);
                break;
        }
    }

    public async Task RequestBreak(string? note = null)
    {
        var outcome = playback.RequestBreak(Context.ConnectionId, note);
        if (!outcome.Allowed)
        {
            throw new HubException("not_allowed");
        }

        if (!outcome.Succeeded)
        {
            throw new HubException(outcome.ErrorMessage ?? "break_already_active");
        }

        if (outcome.BreakState is not null)
        {
            await Clients.Group(outcome.RoomId!).SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState);
        }

        if (outcome.Notice is not null)
        {
            await BroadcastNotice(new RoomNoticeOutcome(outcome.RoomId!, outcome.Notice));
        }
    }

    public async Task AcknowledgeBreak()
    {
        var outcome = playback.AcknowledgeBreak(Context.ConnectionId);
        if (outcome.Succeeded && outcome.BreakState is not null && outcome.RoomId is { } roomId)
        {
            await Clients.Group(roomId).SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState);
        }
    }

    public async Task StepAwayFromBreak()
    {
        var outcome = playback.StepAwayFromBreak(Context.ConnectionId);
        if (!outcome.Succeeded || outcome.RoomId is not { } roomId)
        {
            return;
        }

        if (outcome.ViewersChanged)
        {
            await BroadcastViewers(roomId);
        }

        if (outcome.BreakState is not null)
        {
            await Clients.Group(roomId).SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState);
        }

        await Broadcast(outcome.Update);
        if (outcome.Notice is not null)
        {
            await BroadcastNotice(new RoomNoticeOutcome(roomId, outcome.Notice));
        }
    }

    public async Task<ReturnFromBreakResult> ReturnFromBreak()
    {
        var outcome = playback.ReturnFromBreak(Context.ConnectionId);
        if (!outcome.Result.Succeeded || outcome.RoomId is not { } roomId)
        {
            return outcome.Result;
        }

        if (outcome.ViewersChanged)
        {
            await BroadcastViewers(roomId);
        }

        if (outcome.BreakState is not null)
        {
            await Clients.Group(roomId).SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState);
        }

        await Broadcast(outcome.Update);
        if (outcome.Notice is not null)
        {
            await BroadcastNotice(new RoomNoticeOutcome(roomId, outcome.Notice));
        }

        return outcome.Result;
    }

    public async Task CancelBreak()
    {
        var outcome = playback.CancelBreak(Context.ConnectionId);
        if (!outcome.Allowed)
        {
            throw new HubException("not_allowed");
        }

        if (!outcome.Succeeded || outcome.RoomId is not { } roomId)
        {
            return;
        }

        if (outcome.BreakState is not null)
        {
            await Clients.Group(roomId).SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState);
        }

        await Broadcast(outcome.Update);
        if (outcome.Notice is not null)
        {
            await BroadcastNotice(new RoomNoticeOutcome(roomId, outcome.Notice));
        }
    }

    public async Task ReportSkip(string? detail = null) =>
        await BroadcastNotice(playback.CreateNotice(Context.ConnectionId, RoomNoticeKinds.ViewerSkipped, detail, isMajor: false));

    public async Task ReportServerDegrade(string? detail = null) =>
        await BroadcastNotice(playback.CreateNotice(Context.ConnectionId, RoomNoticeKinds.ServerDegraded, detail, isMajor: true));

    public Task Play() => BroadcastPlayback(playback.Play(Context.ConnectionId));

    public Task Pause() => BroadcastPlayback(playback.Pause(Context.ConnectionId));

    public Task Seek(long positionMs) => BroadcastPlayback(playback.Seek(Context.ConnectionId, positionMs));

    public async Task ReportMediaEnded()
    {
        if (playback.ReportMediaEnded(Context.ConnectionId) is { } ended)
        {
            await RoomBroadcast.SendMediaEndedAsync(Clients, playback, ended);
        }
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        var identity = playback.ViewerIdentity(Context.ConnectionId);
        if (playback.Leave(Context.ConnectionId) is { } outcome)
        {
            if (identity is { } id)
            {
                await RemoveServerStreamViewer(id.RoomId, id.ViewerId);
            }

            await BroadcastViewers(outcome.RoomId);
            if (outcome.HostGrace is not null)
            {
                await Clients.Group(outcome.RoomId).SendAsync(RoomHubEvents.HostGraceChanged, outcome.HostGrace);
            }

            if (!string.IsNullOrWhiteSpace(outcome.DisplayName))
            {
                await BroadcastNotice(new RoomNoticeOutcome(
                    outcome.RoomId,
                    new RoomNotice(
                        RoomNoticeKinds.ViewerLeft,
                        outcome.DisplayName,
                        null,
                        outcome.HostGrace is { Active: true } ? "hostGrace" : null,
                        clock.GetUtcNow().ToUnixTimeMilliseconds(),
                        IsMajor: outcome.HostGrace is { Active: true })));
            }

            await Broadcast(outcome.Update);
        }

        await base.OnDisconnectedAsync(exception);
    }

    private async Task RemoveServerStreamViewer(string roomId, string viewerId)
    {
        if (media is null)
        {
            return;
        }

        try
        {
            await media.RemoveViewerAsync(roomId, viewerId, Context.ConnectionAborted);
        }
        catch (Exception ex) when (ex is HttpRequestException or MediaServerException or OperationCanceledException)
        {
            // Viewer đã rời: media server restart hoặc lỗi mạng không được chặn đóng kết nối.
        }
    }

    private async Task BroadcastExpiredHostGraces()
    {
        foreach (var expired in playback.ExpireHostGraces())
        {
            var group = Clients.Group(expired.RoomId);
            await BroadcastViewers(expired.RoomId);
            await group.SendAsync(RoomHubEvents.HostGraceChanged, expired.EndedHostGrace);
            await group.SendAsync(RoomHubEvents.HostChanged, expired.Change);
        }
    }

    private Task BroadcastNotice(RoomNoticeOutcome? outcome) =>
        outcome is null
            ? Task.CompletedTask
            : Clients.Group(outcome.RoomId).SendAsync(RoomHubEvents.RoomNotice, outcome.Notice);

    private Task BroadcastViewers(string roomId) =>
        RoomBroadcast.SendViewersAsync(Clients, playback, roomId);

    private async Task BroadcastPlayback(PlaybackActionOutcome outcome)
    {
        if (!outcome.Allowed)
        {
            throw new HubException("not_allowed");
        }

        await Broadcast(outcome.Update);
        if (outcome.Update?.RoomId is { } roomId)
        {
            if (outcome.BreakState is not null)
            {
                await Clients.Group(roomId).SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState);
            }

            if (outcome.Notice is not null)
            {
                await BroadcastNotice(new RoomNoticeOutcome(roomId, outcome.Notice));
            }

            if (outcome.MediaEnded is { } mediaEnded)
            {
                await Clients.Group(roomId).SendAsync(RoomHubEvents.MediaEndedChanged, mediaEnded);
            }
        }
    }

    // Người bấm cũng nhận lệnh qua cùng đường hẹn giờ với mọi người: Host không đi trước.
    private Task Broadcast(RoomUpdate? update) => RoomBroadcast.SendAsync(Clients, playback, update);
}

public static class RoomBroadcast
{
    // Lệnh trước, trạng thái đợt chờ sau: client thấy "đã hết chờ" khi lệnh chạy lại đã tới.
    public static async Task SendAsync(
        IHubClients<IClientProxy> clients, RoomPlaybackService playback, RoomUpdate? update, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(clients);
        ArgumentNullException.ThrowIfNull(playback);
        if (update is null)
        {
            return;
        }

        var group = clients.Group(update.RoomId);
        if (update.Command is { } command)
        {
            await group.SendAsync(RoomHubEvents.PlaybackCommand, command, ct);
        }

        if (update.Wait is { } wait)
        {
            await group.SendAsync(RoomHubEvents.RoomWaitChanged, wait, ct);
            // Người vừa rơi về Degrade then Skip biết mình phải tự hạ qua RoomViewer.FallenBack.
            if (wait.FallenBack.Count > 0)
            {
                await SendViewersAsync(clients, playback, update.RoomId, ct);
            }
        }

        if (update.LiveState is { } liveState)
        {
            await group.SendAsync(RoomHubEvents.LiveStateChanged, liveState, ct);
        }
    }

    public static async Task SendMediaEndedAsync(
        IHubClients<IClientProxy> clients,
        RoomPlaybackService playback,
        MediaEndedOutcome outcome,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(clients);
        ArgumentNullException.ThrowIfNull(outcome);

        var group = clients.Group(outcome.RoomId);
        await group.SendAsync(RoomHubEvents.PlaybackCommand, outcome.Command, ct);
        await group.SendAsync(RoomHubEvents.MediaEndedChanged, outcome.State, ct);
        await SendAsync(clients, playback, outcome.WaitUpdate, ct);
        if (outcome.BreakState is not null)
        {
            await group.SendAsync(RoomHubEvents.BreakStateChanged, outcome.BreakState, ct);
        }

        await group.SendAsync(RoomHubEvents.RoomNotice, outcome.Notice, ct);
    }

    // Lấy danh sách rồi mới gửi, nên hai lượt chồng nhau có thể gửi bản cũ sau bản mới. Gửi xong mà danh sách đã đổi thì gửi
    // lại: bản cuối cùng mọi người nhận luôn là bản hiện tại.
    public static async Task SendViewersAsync(
        IHubClients<IClientProxy> clients,
        RoomPlaybackService playback,
        string roomId,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(clients);
        ArgumentNullException.ThrowIfNull(playback);
        IReadOnlyList<RoomViewer> sent;
        do
        {
            sent = playback.Viewers(roomId);
            await clients.Group(roomId).SendAsync(RoomHubEvents.RoomViewers, sent, ct);
        }
        while (!playback.Viewers(roomId).SequenceEqual(sent));
    }
}
