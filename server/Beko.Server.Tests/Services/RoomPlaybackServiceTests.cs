using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Hubs;
using Beko.Server.Services;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Services;

public sealed class RoomPlaybackServiceTests
{
    private const long StartMs = 1_765_000_000_000;
    private readonly FakeTimeProvider _clock = new(DateTimeOffset.FromUnixTimeMilliseconds(StartMs));
    private readonly TelemetryService _telemetry = new();
    private readonly InstanceCoordinatorService _rooms;
    private readonly RoomPlaybackService _playback;
    private readonly string _inviteCode;
    private readonly string _hostToken;
    private readonly string _hostViewerId;

    public RoomPlaybackServiceTests()
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" })
            .Build();
        _rooms = new InstanceCoordinatorService(config, _clock);
        var created = _rooms.CreateRoom(
            "test",
            new CreateRoomRequest("test-admin-secret", "Phim tối", "Host", null, false, null, null, null),
            null);
        _inviteCode = created.Payload!.Room.InviteCode;
        _hostToken = created.Payload.HostToken;
        _hostViewerId = created.Payload.Room.HostViewerId;
        _playback = new RoomPlaybackService(_rooms, _telemetry, _clock, NullLogger<RoomPlaybackService>.Instance);
    }

    // Hai lượt phát danh sách chồng nhau: Viewer đổi trạng thái sau khi lượt này đã lấy danh sách.
    [Fact]
    public async Task LastBroadcastViewersAreCurrentWhenTheyChangeDuringASend()
    {
        var host = _playback.Join("c1", _inviteCode, "An", _hostToken)!;
        var clients = new RecordingClients(
            () => _playback.ReportViewerEvent("c1", StateChanged(ViewerStates.InSync)));

        await RoomBroadcast.SendViewersAsync(clients, _playback, host.RoomId, TestContext.Current.CancellationToken);

        Assert.Equal(_playback.Viewers(host.RoomId), clients.Sent[^1]);
    }

    private sealed class RecordingClients(Action duringFirstSend) : IHubClients<IClientProxy>, IClientProxy
    {
        public List<IReadOnlyList<RoomViewer>> Sent { get; } = [];

        public IClientProxy All => this;

        public Task SendCoreAsync(string method, object?[] args, CancellationToken cancellationToken = default)
        {
            Sent.Add((IReadOnlyList<RoomViewer>)args[0]!);
            if (Sent.Count == 1)
            {
                duringFirstSend();
            }

            return Task.CompletedTask;
        }

        public IClientProxy AllExcept(IReadOnlyList<string> excludedConnectionIds) => this;

        public IClientProxy Client(string connectionId) => this;

        public IClientProxy Clients(IReadOnlyList<string> connectionIds) => this;

        public IClientProxy Group(string groupName) => this;

        public IClientProxy GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) => this;

        public IClientProxy Groups(IReadOnlyList<string> groupNames) => this;

        public IClientProxy User(string userId) => this;

        public IClientProxy Users(IReadOnlyList<string> userIds) => this;
    }

    [Fact]
    public void JoiningUnknownRoomFails()
    {
        Assert.Null(_playback.Join("c1", "nope", "An", null));
    }

    [Fact]
    public void NewRoomStartsPausedAtZero()
    {
        var snapshot = _playback.Join("c1", _inviteCode, "An", null)!;

        Assert.Equal(new Anchor(0, StartMs, Playing: false), snapshot.Anchor);
        Assert.Equal("Phim tối", snapshot.Name);
    }

    [Fact]
    public void CommandIsScheduledTwiceTheWorstReportedRttAhead()
    {
        _playback.Join("c1", _inviteCode, "An", null);
        _playback.Join("c2", _inviteCode, "Bình", null);
        _playback.ReportClock("c1", new ClockReport(0, 4, 12, 16));
        _playback.ReportClock("c2", new ClockReport(0, 150, 395.2, 16));

        var command = _playback.Play("c1").Update!.Command!;

        Assert.Equal(791, command.LeadMs);
        Assert.Equal(new Anchor(0, StartMs + 791, Playing: true), command.Anchor);
    }

    [Fact]
    public void CommandsCarryIncreasingSeqAndIssuer()
    {
        var viewerId = _playback.Join("c1", _inviteCode, "An", null)!.ViewerId;

        var play = _playback.Play("c1").Update!.Command!;
        _clock.Advance(TimeSpan.FromSeconds(10));
        var pause = _playback.Pause("c1").Update!.Command!;

        Assert.Equal((1, 2), (play.Seq, pause.Seq));
        Assert.Equal(viewerId, pause.IssuedBy);
        Assert.Equal(PlaybackCommandKind.Pause, pause.Kind);
        Assert.Equal(10_000, pause.Anchor.PositionMs);
    }

    [Fact]
    public void CommandIsNeverScheduledBeforeAPendingOne()
    {
        _playback.Join("c1", _inviteCode, "An", null);
        _playback.ReportClock("c1", new ClockReport(0, 10, 1_000, 16));
        var play = _playback.Play("c1").Update!.Command!;

        _playback.ReportClock("c1", new ClockReport(0, 10, 10, 16));
        var seek = _playback.Seek("c1", 60_000).Update!.Command!;

        Assert.Equal(StartMs + 2_000, play.Anchor.AtServerMs);
        Assert.Equal(play.Anchor.AtServerMs, seek.Anchor.AtServerMs);
        Assert.Equal(new Anchor(60_000, StartMs + 2_000, Playing: true), seek.Anchor);
    }

    [Fact]
    public void RedundantCommandIsNotBroadcast()
    {
        _playback.Join("c1", _inviteCode, "An", null);

        Assert.Null(_playback.Pause("c1").Update);
    }

    [Fact]
    public void LeftViewerNoLongerSlowsCommands()
    {
        _playback.Join("c1", _inviteCode, "An", null);
        _playback.Join("c2", _inviteCode, "Bình", null);
        _playback.ReportClock("c2", new ClockReport(0, 150, 1_200, 16));
        _playback.Leave("c2");

        Assert.Equal(CommandLead.MinCommandLeadMs, _playback.Play("c1").Update!.Command!.LeadMs);
    }

    [Fact]
    public void LateJoinNeverPausesOrMovesTheRoom()
    {
        _playback.Join("c1", _inviteCode, "An", null);
        var play = _playback.Play("c1").Update!.Command!;
        _clock.Advance(TimeSpan.FromMinutes(5));

        var late = _playback.Join("c2", _inviteCode, "Bình", null)!;

        Assert.Equal(play.Anchor, late.Anchor);
        Assert.Equal(play.Seq, late.Seq);
        Assert.False(late.Rejoined);
        Assert.Null(_playback.Play("c1").Update);
    }

    [Fact]
    public void RejoiningWithTheBrowserTokenKeepsNameAndIdentity()
    {
        var first = _playback.Join("c1", _inviteCode, "An", null)!;
        _playback.Leave("c1");

        var again = _playback.Join("c2", _inviteCode, "Tên khác", first.ViewerToken)!;

        Assert.True(again.Rejoined);
        Assert.Equal((first.ViewerId, "An", false), (again.ViewerId, again.DisplayName, again.IsHost));
    }

    [Fact]
    public void HostTokenFromRoomCreationJoinsAsHost()
    {
        var host = _playback.Join("c1", _inviteCode, "Ai đó", _hostToken)!;

        Assert.True(host.IsHost);
        Assert.Equal((_hostViewerId, "Host"), (host.ViewerId, host.DisplayName));
    }

    [Fact]
    public void GuessableTokenIsReplacedByAFreshOne()
    {
        var viewer = _playback.Join("c1", _inviteCode, "An", "short")!;

        Assert.NotEqual("short", viewer.ViewerToken);
        Assert.True(viewer.ViewerToken.Length >= RoomPlaybackService.MinViewerTokenLength);
        Assert.False(viewer.IsHost);
    }

    [Fact]
    public void ReconnectTakesOverTheStaleConnection()
    {
        var first = _playback.Join("c1", _inviteCode, "An", null)!;
        _playback.Join("c2", _inviteCode, "An", first.ViewerToken);
        _telemetry.Drain(0);

        _playback.Leave("c1");

        Assert.False(_playback.Play("c1").Allowed);
        Assert.NotNull(_playback.Play("c2").Update);
        Assert.DoesNotContain(_telemetry.Drain(0), r => r.Kind == TelemetryKinds.ViewerLeft);
    }

    [Fact]
    public void EveryViewersReportedStateIsVisibleToTheWholeRoom()
    {
        var an = _playback.Join("c1", _inviteCode, "An", null)!;
        var binh = _playback.Join("c2", _inviteCode, "Bình", null)!;

        var outcome = _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));

        Assert.Equal(new ViewerEventOutcome(true, an.RoomId), outcome);
        Assert.Equal(
            [
                new RoomViewer(an.ViewerId, "An", false, ViewerStates.Joining, true),
                new RoomViewer(binh.ViewerId, "Bình", false, ViewerStates.Lagging, true),
            ],
            _playback.Viewers(an.RoomId));
    }

    [Fact]
    public void RepeatingTheSameStateDoesNotChangeTheRoomList()
    {
        _playback.Join("c1", _inviteCode, "An", null);
        _playback.ReportViewerEvent("c1", StateChanged(ViewerStates.InSync));

        Assert.Equal(new ViewerEventOutcome(true, null), _playback.ReportViewerEvent("c1", StateChanged(ViewerStates.InSync)));
    }

    [Fact]
    public void VariantChangedUpdatesViewerQualityAndNotifiesTheRoomUntilClearedOnSourceSwitch()
    {
        var host = _playback.Join("h1", _inviteCode, "Host", _hostToken)!;
        var guest = _playback.Join("g1", _inviteCode, "Lan", null)!;

        var first = _playback.ReportViewerEvent(
            "g1",
            new ViewerEventReport(
                ViewerEventKinds.VariantChanged,
                StartMs,
                null,
                "1080p SDR · 23.976 fps · Direct Play",
                "auto"));
        Assert.Equal(new ViewerEventOutcome(true, host.RoomId), first);

        // Lặp lại đúng chất lượng cũ thì không phát lại RoomViewers.
        var duplicate = _playback.ReportViewerEvent(
            "g1",
            new ViewerEventReport(
                ViewerEventKinds.VariantChanged,
                StartMs + 500,
                null,
                "1080p SDR · 23.976 fps · Direct Play",
                "auto"));
        Assert.Equal(new ViewerEventOutcome(true, null), duplicate);

        // Khi bị hạ chất lượng kèm lý do, cả phòng thấy chất lượng mới và lý do trên RoomViewer.
        var degraded = _playback.ReportViewerEvent(
            "g1",
            new ViewerEventReport(
                ViewerEventKinds.VariantChanged,
                StartMs + 1000,
                null,
                "720p SDR · 23.976 fps · Transcode hình",
                "degrade",
                "1080p SDR · 23.976 fps · Direct Play",
                "Mạng/máy yếu: tạm hạ chất lượng"));
        Assert.Equal(new ViewerEventOutcome(true, host.RoomId), degraded);

        var lan = Assert.Single(_playback.Viewers(host.RoomId), v => v.ViewerId == guest.ViewerId);
        Assert.NotNull(lan.Quality);
        Assert.Equal("720p SDR · 23.976 fps · Transcode hình", lan.Quality.Label);
        Assert.True(lan.Quality.Degraded);
        Assert.Equal("1080p SDR · 23.976 fps · Direct Play", lan.Quality.DegradedFrom);
        Assert.Equal("Mạng/máy yếu: tạm hạ chất lượng", lan.Quality.Detail);

        // Host đổi Source mới -> xoá chất lượng cũ khỏi danh sách RoomViewer.
        _playback.SetSource("h1", new SetSourceRequest(SourceKinds.ExternalUrl, null, null, "https://youtu.be/xyz"));
        lan = Assert.Single(_playback.Viewers(host.RoomId), v => v.ViewerId == guest.ViewerId);
        Assert.Null(lan.Quality);
    }

    [Fact]
    public void DisconnectedViewerStaysListedAsOfflineAndComesBackThroughJoining()
    {
        var first = _playback.Join("c1", _inviteCode, "An", null)!;
        _playback.ReportViewerEvent("c1", StateChanged(ViewerStates.InSync));

        Assert.Equal(first.RoomId, _playback.Leave("c1")?.RoomId);
        Assert.False(_playback.Viewers(first.RoomId).Single().Online);

        _playback.Join("c2", _inviteCode, "An", first.ViewerToken);
        Assert.Equal(new RoomViewer(first.ViewerId, "An", false, ViewerStates.Joining, true), _playback.Viewers(first.RoomId).Single());
    }

    [Fact]
    public void UnknownStateIsRejected()
    {
        _playback.Join("c1", _inviteCode, "An", null);

        Assert.False(_playback.ReportViewerEvent("c1", StateChanged("sleepy")).Valid);
    }

    private ViewerEventReport StateChanged(string state) =>
        new(ViewerEventKinds.StateChanged, _clock.GetUtcNow().ToUnixTimeMilliseconds(), state, null, null);

    [Fact]
    public void RoomStartsWithWaitForAllAndRecordsItOnTheTimeline()
    {
        var snapshot = _playback.Join("c1", _inviteCode, "An", null)!;

        Assert.Equal(SyncPolicies.WaitForAll, snapshot.SyncPolicy);
        Assert.Contains(_telemetry.Drain(0), r => r.Kind == TelemetryKinds.SyncPolicy);
    }

    [Fact]
    public void HostSwitchesToFreeAndEveryoneJoiningLaterGetsIt()
    {
        _playback.Join("c1", _inviteCode, "Ai đó", _hostToken);
        _telemetry.Drain(0);

        var outcome = _playback.SetSyncPolicy("c1", SyncPolicies.Free);

        Assert.Equal(SyncPolicyResult.Changed, outcome.Result);
        Assert.Equal(new SyncPolicyChange(SyncPolicies.Free, "Host"), outcome.Change);
        Assert.Equal(SyncPolicies.Free, _playback.Join("c2", _inviteCode, "Bình", null)!.SyncPolicy);
        Assert.Contains(_telemetry.Drain(0), r => r.Kind == TelemetryKinds.SyncPolicy && r.PayloadJson.Contains("free", StringComparison.Ordinal));
    }

    [Fact]
    public void OnlyTheHostChangesTheSyncPolicy()
    {
        _playback.Join("c1", _inviteCode, "An", null);

        Assert.Equal(SyncPolicyResult.NotHost, _playback.SetSyncPolicy("c1", SyncPolicies.Free).Result);
    }

    [Fact]
    public void UnknownSyncPolicyIsRejected()
    {
        _playback.Join("c1", _inviteCode, "Ai đó", _hostToken);

        Assert.Equal(SyncPolicyResult.Invalid, _playback.SetSyncPolicy("c1", "skipOnly").Result);
    }

    // Host (c1) và Bình (c2) đang xem, Room đang phát.
    private string WatchingTogether()
    {
        _playback.Join("c1", _inviteCode, "Ai đó", _hostToken);
        var guest = _playback.Join("c2", _inviteCode, "Bình", null)!.ViewerId;
        _playback.Play("c1");
        _clock.Advance(TimeSpan.FromSeconds(10));
        return guest;
    }

    [Fact]
    public void LaggingViewerPausesTheWholeRoomUntilTheyAreBackInSync()
    {
        var guest = WatchingTogether();

        var pause = _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging)).Update!;

        Assert.Equal(PlaybackCommandKind.Pause, pause.Command!.Kind);
        Assert.Equal(PlaybackIssuers.WaitForAll, pause.Command.IssuedBy);
        Assert.False(pause.Command.Anchor.Playing);
        Assert.Equal([new WaitedViewer(guest, "Bình", true)], pause.Wait!.Waiting);
        Assert.Equal(StartMs + 10_000 + WaitForAllRules.DefaultTimeoutMs, pause.Wait.DeadlineAtServerMs);

        _clock.Advance(TimeSpan.FromSeconds(3));
        var resume = _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.InSync)).Update!;

        Assert.Equal(PlaybackCommandKind.Play, resume.Command!.Kind);
        Assert.Equal(pause.Command.Anchor.PositionMs, resume.Command.Anchor.PositionMs);
        Assert.Equal((false, WaitEndReasons.Ready), (resume.Wait!.Active, resume.Wait.EndReason));
        Assert.Empty(resume.Wait.Waiting);
    }

    [Theory]
    [InlineData(SyncPolicies.Free)]
    [InlineData(SyncPolicies.DegradeThenSkip)]
    public void OtherPoliciesNeverPauseTheRoomForALaggingViewer(string policy)
    {
        WatchingTogether();
        _playback.SetSyncPolicy("c1", policy);

        Assert.Null(_playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging)).Update);
    }

    [Fact]
    public void WhenTheWaitRunsOutTheRoomPlaysOnWithoutTheLaggingViewer()
    {
        var guest = WatchingTogether();
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));

        _clock.Advance(TimeSpan.FromMilliseconds(WaitForAllRules.DefaultTimeoutMs - 1));
        Assert.Empty(_playback.ExpireWaits());
        _clock.Advance(TimeSpan.FromMilliseconds(1));
        var update = Assert.Single(_playback.ExpireWaits());

        Assert.Equal(PlaybackCommandKind.Play, update.Command!.Kind);
        Assert.Equal(WaitEndReasons.Timeout, update.Wait!.EndReason);
        Assert.Equal([guest], update.Wait.FallenBack);
        Assert.Equal([guest], _playback.Viewers(update.RoomId).Where(v => v.FallenBack).Select(v => v.ViewerId));
    }

    // Lag, hạ, lên, nhảy hay rớt mạng bao nhiêu lần thì dưới Degrade then Skip cũng không có lệnh nào phát ra cho phòng.
    [Fact]
    public void DegradeThenSkipNeverMakesTheRoomWaitWhateverTheViewerGoesThrough()
    {
        WatchingTogether();
        _playback.SetSyncPolicy("c1", SyncPolicies.DegradeThenSkip);
        var before = _playback.CurrentSource("c1");

        for (var round = 0; round < 5; round++)
        {
            foreach (var state in new[] { ViewerStates.Lagging, ViewerStates.Joining, ViewerStates.Correcting, ViewerStates.InSync })
            {
                _clock.Advance(TimeSpan.FromSeconds(10));
                Assert.Null(_playback.ReportViewerEvent("c2", StateChanged(state)).Update);
                Assert.Empty(_playback.ExpireWaits());
            }

            _playback.CreateNotice("c2", RoomNoticeKinds.ViewerSkipped, null, isMajor: false);
        }

        Assert.Null(_playback.Leave("c2")!.Update);
        Assert.Equal(before, _playback.CurrentSource("c1"));
    }

    [Fact]
    public void AnyoneCanForceTheRoomOnWhilePlaybackControlIsEveryone()
    {
        WatchingTogether();
        _playback.Join("c3", _inviteCode, "Chi", null);
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));

        var outcome = _playback.ForceRun("c3");

        Assert.Equal(WaitActionResult.Done, outcome.Result);
        Assert.Equal(PlaybackCommandKind.Play, outcome.Update!.Command!.Kind);
        Assert.Equal((WaitEndReasons.Forced, "Chi"), (outcome.Update.Wait!.EndReason, outcome.Update.Wait.EndedBy));
    }

    [Fact]
    public void LaggingViewerCanTellTheRoomNotToWaitForThem()
    {
        WatchingTogether();
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));

        var outcome = _playback.WithdrawFromWait("c2");

        Assert.Equal(PlaybackCommandKind.Play, outcome.Update!.Command!.Kind);
        Assert.Equal(WaitEndReasons.Withdrawn, outcome.Update.Wait!.EndReason);
        Assert.Equal(WaitActionResult.NotWaiting, _playback.WithdrawFromWait("c1").Result);
    }

    [Fact]
    public void PausingDuringAWaitEndsItAndKeepsTheRoomPaused()
    {
        WatchingTogether();
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));

        var update = _playback.Pause("c1").Update!;

        Assert.Null(update.Command);
        Assert.Equal(WaitEndReasons.Cancelled, update.Wait!.EndReason);
        Assert.Null(_playback.ReportViewerEvent("c2", StateChanged(ViewerStates.InSync)).Update);
    }

    [Fact]
    public void SeekingDuringAWaitEndsItAndPlaysOnFromTheNewPosition()
    {
        WatchingTogether();
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));

        var update = _playback.Seek("c1", 60_000).Update!;

        Assert.Equal(PlaybackCommandKind.Seek, update.Command!.Kind);
        Assert.Equal((60_000L, true), (update.Command.Anchor.PositionMs, update.Command.Anchor.Playing));
        Assert.Equal(WaitEndReasons.Cancelled, update.Wait!.EndReason);
    }

    [Fact]
    public void SwitchingPolicyDuringAWaitEndsItAndPlaysOn()
    {
        WatchingTogether();
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));

        var outcome = _playback.SetSyncPolicy("c1", SyncPolicies.DegradeThenSkip);

        Assert.Equal(PlaybackCommandKind.Play, outcome.Update!.Command!.Kind);
        Assert.False(outcome.Update.Wait!.Active);
    }

    [Fact]
    public void SwitchingToWaitForAllStartsWaitingForAlreadyLaggingViewers()
    {
        var binh = WatchingTogether();
        var chi = _playback.Join("c3", _inviteCode, "Chi", null)!.ViewerId;
        _playback.SetSyncPolicy("c1", SyncPolicies.DegradeThenSkip);
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));
        _playback.ReportViewerEvent("c3", StateChanged(ViewerStates.Lagging));

        var outcome = _playback.SetSyncPolicy("c1", SyncPolicies.WaitForAll);

        Assert.Equal(SyncPolicyResult.Changed, outcome.Result);
        Assert.NotNull(outcome.Update);
        Assert.Equal(PlaybackCommandKind.Pause, outcome.Update!.Command!.Kind);
        Assert.Equal(PlaybackIssuers.WaitForAll, outcome.Update.Command.IssuedBy);
        Assert.True(outcome.Update.Wait!.Active);
        Assert.Equal(new[] { binh, chi }.Order(), outcome.Update.Wait.Waiting.Select(v => v.ViewerId).Order());
    }

    [Fact]
    public void ChangingWaitTimeoutDuringAWaitReturnsUpdatedDeadlineAndExpiresImmediatelyIfAlreadyPast()
    {
        var binh = WatchingTogether();
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging));

        var extended = _playback.SetWaitTimeout("c1", 45_000);
        Assert.NotNull(extended.Update?.Wait);
        Assert.True(extended.Update!.Wait!.Active);
        Assert.Equal(StartMs + 10_000 + 45_000, extended.Update.Wait.DeadlineAtServerMs);

        _clock.Advance(TimeSpan.FromSeconds(10));
        var shortenedPastElapsed = _playback.SetWaitTimeout("c1", 5_000);
        Assert.Equal(PlaybackCommandKind.Play, shortenedPastElapsed.Update?.Command?.Kind);
        Assert.Equal(WaitEndReasons.Timeout, shortenedPastElapsed.Update?.Wait?.EndReason);
        Assert.Equal([binh], shortenedPastElapsed.Update?.Wait?.FallenBack);
    }

    [Fact]
    public void DisconnectingMidPlaybackTriggersWaitForAllAndKeepsSameTimeoutIfAlreadyWaiting()
    {
        var binh = WatchingTogether();
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.InSync));

        var wait = _playback.Leave("c2")!.Update!;
        Assert.Equal(PlaybackCommandKind.Pause, wait.Command!.Kind);
        Assert.Equal(PlaybackIssuers.WaitForAll, wait.Command.IssuedBy);
        Assert.Equal([new WaitedViewer(binh, "Bình", false)], wait.Wait!.Waiting);
        Assert.Equal(StartMs + 10_000 + WaitForAllRules.DefaultTimeoutMs, wait.Wait.DeadlineAtServerMs);

        // Người thứ 3 đang bị chờ vì Lagging rồi mất kết nối: giữ nguyên deadline, chuyển trạng thái sang mất kết nối.
        var chi = _playback.Join("c3", _inviteCode, "Chi", null)!.ViewerId;
        _clock.Advance(TimeSpan.FromSeconds(2));
        _playback.ReportViewerEvent("c3", StateChanged(ViewerStates.Lagging));
        var chiLeft = _playback.Leave("c3")!.Update!;
        Assert.Null(chiLeft.Command);
        Assert.Equal(wait.Wait.DeadlineAtServerMs, chiLeft.Wait!.DeadlineAtServerMs);
        Assert.Contains(new WaitedViewer(chi, "Chi", false), chiLeft.Wait.Waiting);
    }

    [Theory]
    [InlineData(ViewerStates.Away)]
    [InlineData(ViewerStates.Joining)]
    public void DisconnectingWhileAwayOrJoiningNeverStartsAWait(string state)
    {
        WatchingTogether();
        if (state != ViewerStates.Joining)
        {
            _playback.ReportViewerEvent("c2", StateChanged(state));
        }

        Assert.Null(_playback.Leave("c2")!.Update);
    }

    [Theory]
    [InlineData(SyncPolicies.DegradeThenSkip)]
    [InlineData(SyncPolicies.Free)]
    public void DisconnectingUnderOtherPoliciesNeverStartsAWait(string policy)
    {
        WatchingTogether();
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.InSync));
        _playback.SetSyncPolicy("c1", policy);

        Assert.Null(_playback.Leave("c2")!.Update);
    }

    [Fact]
    public void HostOnlyBlocksGuestsFromPlayPauseAndSeekWhileAllowingHost()
    {
        var created = _rooms.CreateRoom(
            "test",
            new CreateRoomRequest("test-admin-secret", "Riêng tư", "Host", null, false, null, null, null, null, PlaybackControls.HostOnly),
            null).Payload!;
        _playback.Join("h1", created.Room.InviteCode, "Host", created.HostToken);
        _playback.Join("g1", created.Room.InviteCode, "Khách", null);

        // Khách không được Play, Seek khi Room đang dừng.
        Assert.Equal(new PlaybackActionOutcome(false, null), _playback.Play("g1"));
        Assert.Equal(new PlaybackActionOutcome(false, null), _playback.Seek("g1", 30_000));

        // Host bấm Play thành công; sau đó Khách vẫn không được Pause hay Seek.
        var play = _playback.Play("h1");
        Assert.True(play.Allowed);
        Assert.NotNull(play.Update?.Command);
        Assert.Equal(new PlaybackActionOutcome(false, null), _playback.Pause("g1"));
        Assert.Equal(new PlaybackActionOutcome(false, null), _playback.Seek("g1", 45_000));

        // Lúc đang có đợt chờ, Khách cũng không được Pause/Seek để huỷ đợt chờ.
        _clock.Advance(TimeSpan.FromSeconds(5));
        _playback.ReportViewerEvent("g1", StateChanged(ViewerStates.Lagging));
        Assert.Equal(new PlaybackActionOutcome(false, null), _playback.Pause("g1"));
        Assert.Equal(new PlaybackActionOutcome(false, null), _playback.Seek("g1", 60_000));
        Assert.Equal(new PlaybackActionOutcome(false, null), _playback.Play("g1"));

        // Host vẫn Pause và Seek được bình thường.
        Assert.NotNull(_playback.Seek("h1", 60_000).Update?.Command);
        Assert.NotNull(_playback.Pause("h1").Update?.Command);
    }

    [Fact]
    public void OnlyTheHostChangesTheWaitTimeoutAndOnlyWithinBounds()
    {
        WatchingTogether();

        Assert.Equal(WaitTimeoutResult.NotHost, _playback.SetWaitTimeout("c2", 30_000).Result);
        Assert.Equal(WaitTimeoutResult.Invalid, _playback.SetWaitTimeout("c1", WaitForAllRules.MaxTimeoutMs + 1).Result);
        Assert.Equal(new WaitTimeoutChange(30_000, "Host"), _playback.SetWaitTimeout("c1", 30_000).Change);
        Assert.Equal(30_000, _playback.Join("c3", _inviteCode, "Chi", null)!.WaitTimeoutMs);
    }

    [Fact]
    public void DuplicateDisplayNamesGetIncrementingSuffixAndKeepItOnRejoin()
    {
        var lan1 = _playback.Join("c1", _inviteCode, "Lan", null)!;
        var lan2 = _playback.Join("c2", _inviteCode, "lan", null)!;
        var hostGuestName = _playback.Join("c3", _inviteCode, "Host", null)!;

        Assert.Equal("Lan", lan1.DisplayName);
        Assert.Equal("lan (2)", lan2.DisplayName);
        Assert.Equal("Host (2)", hostGuestName.DisplayName);

        _playback.Leave("c2");
        var lan2Rejoined = _playback.Join("c4", _inviteCode, "Lan", lan2.ViewerToken)!;
        Assert.True(lan2Rejoined.Rejoined);
        Assert.Equal("lan (2)", lan2Rejoined.DisplayName);
    }

    [Fact]
    public void HostCanRotateInviteAndOldCodeStopsWorkingWhileExistingMembersRemain()
    {
        _playback.Join("c1", _inviteCode, "Host", _hostToken);
        var guest = _playback.Join("c2", _inviteCode, "Lan", null)!;

        Assert.Equal(RotateInviteResult.NotHost, _playback.RotateInvite("c2").Result);

        var rotated = _playback.RotateInvite("c1");
        Assert.Equal(RotateInviteResult.Changed, rotated.Result);
        Assert.NotNull(rotated.InviteCode);
        Assert.NotEqual(_inviteCode, rotated.InviteCode);

        // Link cũ hết hiệu lực với người vào sau, người đang ở trong vẫn còn trong danh sách Room và điều khiển được.
        Assert.Null(_playback.Join("c3", _inviteCode, "Bình", null));
        Assert.Contains(_playback.Viewers(guest.RoomId), v => v.ViewerId == guest.ViewerId && v.Online);
        Assert.NotNull(_playback.Play("c1"));

        var newGuest = _playback.Join("c4", rotated.InviteCode!, "Bình", null);
        Assert.NotNull(newGuest);
        Assert.Equal(guest.RoomId, newGuest.RoomId);
    }

    [Fact]
    public void TransferHostMovesHostPrivilegesAndPersistsAcrossRejoin()
    {
        var host = _playback.Join("c1", _inviteCode, "Host", _hostToken)!;
        var lan = _playback.Join("c2", _inviteCode, "Lan", null)!;

        Assert.Equal(TransferHostResult.NotHost, _playback.TransferHost("c2", host.ViewerId).Result);
        Assert.Equal(TransferHostResult.AlreadyHost, _playback.TransferHost("c1", host.ViewerId).Result);
        Assert.Equal(TransferHostResult.TargetNotFound, _playback.TransferHost("c1", "v-unknown").Result);

        var transferred = _playback.TransferHost("c1", lan.ViewerId);
        Assert.Equal(TransferHostResult.Transferred, transferred.Result);
        Assert.NotNull(transferred.Change);
        Assert.Equal(lan.ViewerId, transferred.Change!.NewHostViewerId);
        Assert.Equal("Lan", transferred.Change.NewHostDisplayName);
        Assert.Equal("Host", transferred.Change.ChangedBy);

        var viewers = _playback.Viewers(lan.RoomId);
        Assert.False(viewers.Single(v => v.ViewerId == host.ViewerId).IsHost);
        Assert.True(viewers.Single(v => v.ViewerId == lan.ViewerId).IsHost);

        Assert.Equal(SyncPolicyResult.NotHost, _playback.SetSyncPolicy("c1", SyncPolicies.DegradeThenSkip).Result);
        Assert.Equal(SyncPolicyResult.Changed, _playback.SetSyncPolicy("c2", SyncPolicies.DegradeThenSkip).Result);

        var left = _playback.Leave("c2");
        Assert.Equal("Lan", left?.DisplayName);
        var rejoined = _playback.Join("c3", _inviteCode, "Lan", lan.ViewerToken)!;
        Assert.True(rejoined.IsHost);
    }

    [Fact]
    public void CreateNoticeStampsActorNameAndMajorFlag()
    {
        _playback.Join("c1", _inviteCode, "Host", _hostToken);
        _playback.Join("c2", _inviteCode, "Lan", null);

        var breakNotice = _playback.CreateNotice("c2", RoomNoticeKinds.BreakRequested, "cần 2 phút", isMajor: true);
        Assert.NotNull(breakNotice);
        Assert.Equal(RoomNoticeKinds.BreakRequested, breakNotice!.Notice.Kind);
        Assert.Equal("Lan", breakNotice.Notice.ActorName);
        Assert.Equal("cần 2 phút", breakNotice.Notice.Detail);
        Assert.True(breakNotice.Notice.IsMajor);

        var skipNotice = _playback.CreateNotice("c2", RoomNoticeKinds.ViewerSkipped, "lệch 1.8s", isMajor: false);
        Assert.Equal(RoomNoticeKinds.ViewerSkipped, skipNotice!.Notice.Kind);
        Assert.False(skipNotice.Notice.IsMajor);

        var serverNotice = _playback.CreateNotice("c2", RoomNoticeKinds.ServerDegraded, "hết upload budget", isMajor: true);
        Assert.Equal(RoomNoticeKinds.ServerDegraded, serverNotice!.Notice.Kind);
        Assert.True(serverNotice.Notice.IsMajor);
    }

    [Fact]
    public void TicketOutlivesAShortDisconnectButNotLeaving()
    {
        var file = new PlaybackFile("/media/a.mp4", "video/mp4", 1, 1);
        _playback.Join("c1", _inviteCode, "Host", _hostToken);
        var ticket = _playback.OpenTicket("c1", 1, file, new PlaybackOffer(null, 1), [])!.Ticket!;

        _playback.Leave("c1");
        _clock.Advance(TimeSpan.FromMilliseconds(RoomPlaybackService.TicketGraceAfterLeaveMs));
        Assert.Equal(file, _playback.FindTicket(ticket)?.File);

        _playback.Join("c2", _inviteCode, "Host", _hostToken);
        _clock.Advance(TimeSpan.FromHours(3));
        Assert.Equal(file, _playback.FindTicket(ticket)?.File);

        _playback.Leave("c2");
        _clock.Advance(TimeSpan.FromMilliseconds(RoomPlaybackService.TicketGraceAfterLeaveMs + 1));
        Assert.Null(_playback.FindTicket(ticket)?.File);
    }

    [Fact]
    public void HostExitKeepsRoomPlayingUnderWaitForAllAndHostReturningWithinGraceKeepsRole()
    {
        var host = _playback.Join("c1", _inviteCode, "Host", _hostToken)!;
        _playback.Join("c2", _inviteCode, "Lan", null);
        _playback.Play("c1");
        _playback.ReportViewerEvent("c1", StateChanged(ViewerStates.InSync));
        _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.InSync));

        var left = _playback.Leave("c1")!;
        Assert.Null(left.Update);
        Assert.NotNull(left.HostGrace);
        Assert.True(left.HostGrace!.Active);
        Assert.Equal(StartMs + HostGraceRules.DefaultGraceMs, left.HostGrace.DeadlineAtServerMs);

        // Chưa hết grace: không tự chuyển quyền Host; phòng vẫn đang chạy (không tạo đợt chờ Wait for All).
        _clock.Advance(TimeSpan.FromMilliseconds(HostGraceRules.DefaultGraceMs - 1));
        Assert.Empty(_playback.ExpireHostGraces());

        var returned = _playback.Join("c3", _inviteCode, "Host", host.ViewerToken)!;
        Assert.True(returned.IsHost);
        Assert.NotNull(returned.HostGrace);
        Assert.False(returned.HostGrace!.Active);
        Assert.Equal(HostGraceEndReasons.Returned, returned.HostGrace.EndReason);

        // Đã quay lại trước hạn -> vượt quá hạn cũ cũng không mất quyền Host.
        _clock.Advance(TimeSpan.FromSeconds(10));
        Assert.Empty(_playback.ExpireHostGraces());
        Assert.True(_playback.Viewers(host.RoomId).Single(v => v.ViewerId == host.ViewerId).IsHost);
    }

    [Fact]
    public void ExpiredHostGraceTransfersRoleToOldestOnlineViewerInRoom()
    {
        var host = _playback.Join("h1", _inviteCode, "Host", _hostToken)!;
        // An vào đầu tiên nhưng mất kết nối trước khi grace hết hạn -> bỏ qua; Lan vào cùng ms với Chi nhưng trước Chi theo JoinSeq.
        _playback.Join("c-an", _inviteCode, "An", null);
        _playback.Leave("c-an");
        var lan = _playback.Join("c-lan", _inviteCode, "Lan", null)!;
        var chi = _playback.Join("c-chi", _inviteCode, "Chi", null)!;

        _playback.Play("h1");
        _playback.Leave("h1");

        _clock.Advance(TimeSpan.FromMilliseconds(HostGraceRules.DefaultGraceMs - 1));
        Assert.Empty(_playback.ExpireHostGraces());

        _clock.Advance(TimeSpan.FromMilliseconds(1));
        var expired = Assert.Single(_playback.ExpireHostGraces());
        Assert.Equal(host.RoomId, expired.RoomId);
        Assert.Equal(lan.ViewerId, expired.Change.NewHostViewerId);
        Assert.Equal("Lan", expired.Change.NewHostDisplayName);
        Assert.Equal("graceExpired", expired.Change.Reason);
        Assert.Equal(HostGraceEndReasons.Expired, expired.EndedHostGrace.EndReason);

        var viewers = _playback.Viewers(host.RoomId);
        Assert.True(viewers.Single(v => v.ViewerId == lan.ViewerId).IsHost);
        Assert.False(viewers.Single(v => v.ViewerId == chi.ViewerId).IsHost);

        // Host cũ quay lại sau khi hết grace chỉ là Viewer thường.
        var oldHostReturned = _playback.Join("h2", _inviteCode, "Host", host.ViewerToken)!;
        Assert.False(oldHostReturned.IsHost);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void FirstViewerBackIntoEmptyRoomOpensANewGraceForTheHost(bool hostReturnsInTime)
    {
        var host = _playback.Join("h1", _inviteCode, "Host", _hostToken)!;
        var lan = _playback.Join("c-lan", _inviteCode, "Lan", null)!;
        _playback.Leave("c-lan");
        _playback.Leave("h1");
        _clock.Advance(TimeSpan.FromMilliseconds(HostGraceRules.DefaultGraceMs + 1));
        Assert.Empty(_playback.ExpireHostGraces());
        _clock.Advance(TimeSpan.FromHours(1));

        var back = _playback.Join("c-lan2", _inviteCode, "Lan", lan.ViewerToken)!;

        Assert.False(back.IsHost);
        Assert.Equal(
            _clock.GetUtcNow().ToUnixTimeMilliseconds() + HostGraceRules.DefaultGraceMs,
            back.HostGrace?.DeadlineAtServerMs);
        Assert.Empty(_playback.ExpireHostGraces());
        if (hostReturnsInTime)
        {
            Assert.True(_playback.Join("h2", _inviteCode, "Host", host.ViewerToken)!.IsHost);
        }

        _clock.Advance(TimeSpan.FromMilliseconds(HostGraceRules.DefaultGraceMs + 1));
        var transferred = _playback.ExpireHostGraces();

        Assert.Equal(hostReturnsInTime ? 0 : 1, transferred.Count);
        Assert.Equal(
            hostReturnsInTime ? host.ViewerId : lan.ViewerId,
            _playback.Viewers(lan.RoomId).Single(v => v.IsHost).ViewerId);
    }

    [Fact]
    public void HostKeepsRoleWhenFirstBackAfterGraceExpiredInEmptyRoom()
    {
        var host = _playback.Join("h1", _inviteCode, "Host", _hostToken)!;
        _playback.Leave("h1");
        _clock.Advance(TimeSpan.FromHours(1));
        Assert.Empty(_playback.ExpireHostGraces());

        Assert.True(_playback.Join("h2", _inviteCode, "Host", host.ViewerToken)!.IsHost);
        _playback.Join("c-lan", _inviteCode, "Lan", null);

        Assert.Empty(_playback.ExpireHostGraces());
    }

    [Fact]
    public void AdminPasswordAndSessionTokenAlwaysReclaimHostWithRateLimiting()
    {
        var host = _playback.Join("h1", _inviteCode, "Host", _hostToken)!;
        var lan = _playback.Join("g1", _inviteCode, "Lan", null)!;
        var chi = _playback.Join("g2", _inviteCode, "Chi", null)!;

        // Chi đoán sai quá giới hạn -> bị khoá tạm.
        for (var i = 0; i < InstanceDefaults.AdminMaxFailedAttempts; i++)
        {
            var wrong = _playback.ClaimHost("g2", "caller-chi", new ClaimHostRequest("wrong"));
            Assert.False(wrong.Response.Succeeded);
        }

        var lockedOut = _playback.ClaimHost("g2", "caller-chi", new ClaimHostRequest("test-admin-secret"));
        Assert.False(lockedOut.Response.Succeeded);
        Assert.Equal("admin_rate_limited", lockedOut.Response.Code);

        // Lan có admin password đúng và lưu phiên admin -> lấy lại quyền Host ngay.
        var claimed = _playback.ClaimHost("g1", "caller-lan", new ClaimHostRequest("test-admin-secret", null, RememberAdmin: true));
        Assert.True(claimed.Response.Succeeded);
        Assert.NotNull(claimed.Response.AdminSession);
        Assert.Equal(lan.ViewerId, claimed.Change!.NewHostViewerId);
        Assert.Equal("adminReclaim", claimed.Change.Reason);
        Assert.Equal(SyncPolicyResult.Changed, _playback.SetSyncPolicy("g1", SyncPolicies.DegradeThenSkip).Result);
        Assert.Equal(SyncPolicyResult.NotHost, _playback.SetSyncPolicy("h1", SyncPolicies.WaitForAll).Result);

        // Chủ phòng (Host cũ) dùng admin session token đã lưu lấy lại quyền Host mà không cần gõ lại password.
        var reclaimedByToken = _playback.ClaimHost(
            "h1",
            "caller-host",
            new ClaimHostRequest(null, claimed.Response.AdminSession!.Token, RememberAdmin: false));
        Assert.True(reclaimedByToken.Response.Succeeded);
        Assert.Equal(host.ViewerId, reclaimedByToken.Change!.NewHostViewerId);
        Assert.False(_playback.Viewers(host.RoomId).Single(v => v.ViewerId == chi.ViewerId).IsHost);
    }

    [Fact]
    public void HostCanKickViewerWhoCanRejoinWithSameLinkUnlessInviteRotatesNoBanList()
    {
        var host = _playback.Join("h1", _inviteCode, "Host", _hostToken)!;
        var lan = _playback.Join("g1", _inviteCode, "Lan", null)!;
        var chi = _playback.Join("g2", _inviteCode, "Chi", null)!;
        _playback.Play("h1");
        _playback.ReportViewerCapabilities("h1", new ViewerCapabilityReportRequest(1, true, PlaybackMethods.DirectPlay, "Direct Play", "Phát được bản gốc.", true));
        _playback.ReportViewerCapabilities("g1", new ViewerCapabilityReportRequest(1, false, PlaybackMethods.TranscodeAudio, "Transcode âm thanh → FLAC", "Chrome không giải mã được TrueHD", false));
        var ticket = Open("g1", new PlaybackOffer(null, 1)).Ticket!;
        _playback.ReportViewerEvent("g1", StateChanged(ViewerStates.Lagging));

        Assert.Equal(KickViewerResult.NotHost, _playback.KickViewer("g2", lan.ViewerId).Result);
        Assert.Equal(KickViewerResult.CannotKickSelf, _playback.KickViewer("h1", host.ViewerId).Result);

        var kicked = _playback.KickViewer("h1", lan.ViewerId);
        Assert.Equal(KickViewerResult.Kicked, kicked.Result);
        Assert.Equal(["g1"], kicked.KickedConnectionIds);
        Assert.NotNull(kicked.Capabilities);
        Assert.DoesNotContain(kicked.Capabilities, c => c.ViewerId == lan.ViewerId);
        Assert.Contains(kicked.Capabilities, c => c.ViewerId == host.ViewerId);
        // Đang Wait for All cho Lan thì rút ra để Room phát tiếp, vé phát bị thu hồi và kết nối cũ mất quyền.
        Assert.Equal(PlaybackCommandKind.Play, kicked.WaitUpdate!.Command!.Kind);
        Assert.Null(_playback.FindTicket(ticket));
        Assert.False(_playback.Play("g1").Allowed);
        Assert.DoesNotContain(_playback.Viewers(host.RoomId), v => v.ViewerId == lan.ViewerId);

        // Không có danh sách cấm: Lan vẫn vào lại bằng chính link mời cũ.
        var rejoinedByLink = _playback.Join("g3", _inviteCode, "Lan", lan.ViewerToken)!;
        Assert.Equal("Lan", rejoinedByLink.DisplayName);
        Assert.False(rejoinedByLink.IsHost);

        // Host mời ra lần nữa và đổi link mời -> link cũ hết hiệu lực, link mới vẫn vào được bình thường.
        _playback.KickViewer("h1", rejoinedByLink.ViewerId);
        var rotated = _playback.RotateInvite("h1");
        Assert.Null(_playback.Join("g4", _inviteCode, "Lan", lan.ViewerToken));
        Assert.Contains(_playback.Viewers(host.RoomId), v => v.ViewerId == chi.ViewerId && v.Online);

        var joinedNewLink = _playback.Join("g5", rotated.InviteCode!, "Lan", lan.ViewerToken);
        Assert.NotNull(joinedNewLink);
    }

    [Fact]
    public void BreakRequestNeverPausesRoomAndAcknowledgeIsSignalOnly()
    {
        var created = _rooms.CreateRoom(
            "test",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null, null, PlaybackControls.HostOnly),
            null).Payload!;
        _playback.Join("h1", created.Room.InviteCode, "Host", created.HostToken);
        var lan = _playback.Join("g1", created.Room.InviteCode, "Lan", null)!;
        var chi = _playback.Join("g2", created.Room.InviteCode, "Chi", null)!;
        var play = _playback.Play("h1");
        Assert.True(play.Update!.Command!.Anchor.Playing);
        _clock.Advance(TimeSpan.FromSeconds(5));

        var req = _playback.RequestBreak("g1", "lấy nước");
        Assert.True(req.Succeeded);
        Assert.Null(req.Update);
        Assert.Equal(BreakPhases.Requested, req.BreakState!.Phase);
        Assert.Equal("Lan", req.BreakState.RequesterDisplayName);
        Assert.Equal("lấy nước", req.BreakState.Note);

        // Người khác bấm 👍 sẵn sàng chờ -> chỉ thêm tín hiệu, giữ nguyên HostOnly.
        var ack = _playback.AcknowledgeBreak("g2");
        Assert.True(ack.Succeeded);
        Assert.Single(ack.BreakState!.WillingViewers, w => w.ViewerId == chi.ViewerId && w.DisplayName == "Chi");
        Assert.Equal(PlaybackControls.HostOnly, _playback.Join("g3", created.Room.InviteCode, "Minh", null)!.PlaybackControl);

        // Ngoài người xin và người giữ Playback Control (Host), Viewer khác không được huỷ.
        Assert.False(_playback.CancelBreak("g2").Allowed);
        Assert.True(_playback.CancelBreak("h1").Succeeded);
        Assert.Equal(BreakPhases.None, _playback.Join("g4", created.Room.InviteCode, "An", null)!.BreakState?.Phase);
    }

    [Fact]
    public void PausedBreakHoldsUntilRequesterReturnsWithCountdownAndAllowsControllerOverride()
    {
        var created = _rooms.CreateRoom(
            "test",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null, null, PlaybackControls.HostOnly),
            null).Payload!;
        _playback.Join("h1", created.Room.InviteCode, "Host", created.HostToken);
        var lan = _playback.Join("g1", created.Room.InviteCode, "Lan", null)!;
        _playback.Join("g2", created.Room.InviteCode, "Chi", null);
        _playback.Play("h1");
        _clock.Advance(TimeSpan.FromSeconds(10));

        _playback.RequestBreak("g1", null);
        var paused = _playback.Pause("h1");
        Assert.Equal(BreakPhases.PausedWaiting, paused.BreakState!.Phase);
        Assert.False(_playback.Play("g2").Allowed);

        // Người xin báo đã quay lại -> phát lệnh Play hẹn giờ >= 3 s (đếm ngược 3-2-1).
        var returned = _playback.ReturnFromBreak("g1");
        Assert.True(returned.Result.Succeeded);
        Assert.Equal("countdown", returned.Result.Mode);
        Assert.Equal(BreakPhases.Resuming, returned.BreakState!.Phase);
        var resumeCmd = returned.Update!.Command!;
        Assert.Equal(PlaybackCommandKind.Play, resumeCmd.Kind);
        Assert.True(resumeCmd.Anchor.AtServerMs - _clock.GetUtcNow().ToUnixTimeMilliseconds() >= BreakRequestRules.ResumeCountdownMs);

        // Controller có thể huỷ ngay trong lúc đếm ngược 3-2-1 -> dừng lại tại mốc.
        var cancelledDuringCountdown = _playback.CancelBreak("h1");
        Assert.True(cancelledDuringCountdown.Succeeded);
        Assert.Equal(PlaybackCommandKind.Pause, cancelledDuringCountdown.Update!.Command!.Kind);
        Assert.Equal(BreakEndReasons.Cancelled, cancelledDuringCountdown.BreakState!.EndReason);

        // Chạy lại bình thường, sau đó kiểm tra Controller chạy sớm lúc đang tạm dừng chờ người nghỉ -> kết thúc Break ngay.
        _playback.Play("h1");
        _clock.Advance(TimeSpan.FromSeconds(5));
        _playback.RequestBreak("g1", "nghỉ tiếp");
        _playback.Pause("h1");
        var early = _playback.Play("h1");
        Assert.Equal(PlaybackCommandKind.Play, early.Update!.Command!.Kind);
        Assert.Equal(BreakEndReasons.ResumedEarly, early.BreakState!.EndReason);

        // Khi đếm ngược xong, worker xoá trạng thái Break.
        _clock.Advance(TimeSpan.FromSeconds(5));
        _playback.RequestBreak("g1", null);
        _playback.Pause("h1");
        var res = _playback.ReturnFromBreak("g1");
        var waitMs = res.Result.ResumeAtServerMs!.Value - _clock.GetUtcNow().ToUnixTimeMilliseconds();
        _clock.Advance(TimeSpan.FromMilliseconds(waitMs));
        var expired = Assert.Single(_playback.ExpireBreakCountdowns());
        Assert.Equal(BreakEndReasons.Resumed, expired.BreakState.EndReason);
        Assert.Equal(lan.RoomId, expired.RoomId);
    }

    [Fact]
    public void StepAwayDuringBreakActsAsAwayAndReportsMissedDurationOnReturn()
    {
        var host = _playback.Join("h1", _inviteCode, "Host", _hostToken)!;
        var lan = _playback.Join("g1", _inviteCode, "Lan", null)!;
        _playback.Play("h1");
        _clock.Advance(TimeSpan.FromSeconds(5));

        _playback.RequestBreak("g1", "nghe điện thoại");
        var stepAway = _playback.StepAwayFromBreak("g1");
        Assert.True(stepAway.Succeeded);
        Assert.Equal(ViewerStates.Away, _playback.Viewers(host.RoomId).Single(v => v.ViewerId == lan.ViewerId).State);
        // Dù client có gửi sự kiện khác trong lúc đang Đi luôn, Wait for All vẫn không chờ.
        Assert.Null(_playback.ReportViewerEvent("g1", StateChanged(ViewerStates.Lagging)).Update);

        // Room vẫn phát tiếp 2 phút 31 giây (151_000 ms).
        _clock.Advance(TimeSpan.FromMilliseconds(151_000));
        var ret = _playback.ReturnFromBreak("g1");
        Assert.True(ret.Result.Succeeded);
        Assert.Equal("awayReturn", ret.Result.Mode);
        Assert.Equal(151_000, ret.Result.MissedMs);
        Assert.Equal(ViewerStates.Joining, _playback.Viewers(host.RoomId).Single(v => v.ViewerId == lan.ViewerId).State);
    }

    [Fact]
    public void SwitchingPolicyAwayFromWaitForAllAndBackReevaluatesLaggingViewersWithoutStaleFallback()
    {
        var binh = WatchingTogether();
        var waitPause = _playback.ReportViewerEvent("c2", StateChanged(ViewerStates.Lagging)).Update!;
        Assert.True(waitPause.Wait!.Active);

        // Chuyển sang Degrade then Skip -> đợt chờ kết thúc ngay, Bình thôi bị chờ.
        _clock.Advance(TimeSpan.FromSeconds(2));
        var toDegrade = _playback.SetSyncPolicy("c1", SyncPolicies.DegradeThenSkip);
        Assert.Equal(SyncPolicyResult.Changed, toDegrade.Result);
        Assert.False(toDegrade.Update!.Wait!.Active);
        Assert.Equal(WaitEndReasons.Cancelled, toDegrade.Update.Wait.EndReason);
        Assert.Equal("Host", toDegrade.Update.Wait.EndedBy);
        Assert.Equal(PlaybackCommandKind.Play, toDegrade.Update.Command!.Kind);

        // Bật lại Wait for All ngay trong vòng 20 s khi Bình vẫn Lagging -> bắt đầu đợt chờ mới, không rơi fallback oan.
        _clock.Advance(TimeSpan.FromSeconds(5));
        var backToWait = _playback.SetSyncPolicy("c1", SyncPolicies.WaitForAll);
        Assert.Equal(SyncPolicyResult.Changed, backToWait.Result);
        Assert.True(backToWait.Update!.Wait!.Active);
        Assert.Equal([binh], backToWait.Update.Wait.Waiting.Select(v => v.ViewerId));
        Assert.Equal(PlaybackCommandKind.Pause, backToWait.Update.Command!.Kind);
    }

    [Fact]
    public void LiveRoomWaitAccumulatesDelayAndHostJumpsToLiveEndingAnyWait()
    {
        var liveRoom = _rooms.CreateRoom(
            "test",
            new CreateRoomRequest(
                "test-admin-secret",
                "Phòng Live",
                "Host",
                null,
                false,
                null,
                null,
                null,
                null,
                null,
                SourceKinds.VirtualBrowser,
                null,
                PlayoutPriorities.Synchronized,
                "https://example.com",
                SyncPolicies.WaitForAll),
            null).Payload!;
        _playback.Join("h1", liveRoom.Room.InviteCode, "Host", liveRoom.HostToken);
        _playback.Join("g1", liveRoom.Room.InviteCode, "Bình", null);

        // Không phải live hoặc không phải Host hoặc không ở Wait for All đều bị từ chối rõ ràng.
        WatchingTogether();
        Assert.Equal(JumpToLiveResult.NotLive, _playback.JumpToLive("c1").Result);
        Assert.Equal(JumpToLiveResult.NotHost, _playback.JumpToLive("g1").Result);

        _playback.Play("h1");
        _clock.Advance(TimeSpan.FromSeconds(10));

        // Đợt chờ #1 dài 4 s -> cộng dồn 4 s, không tự đuổi về khi chạy tiếp.
        var wait1 = _playback.ReportViewerEvent("g1", StateChanged(ViewerStates.Lagging)).Update!;
        Assert.True(wait1.LiveState!.Paused);
        _clock.Advance(TimeSpan.FromSeconds(4));
        var resume1 = _playback.ReportViewerEvent("g1", StateChanged(ViewerStates.InSync)).Update!;
        Assert.False(resume1.LiveState!.Paused);
        Assert.Equal(4_000, resume1.LiveState.AccumulatedDelayMs);

        // Quá cửa sổ re-wait (20 s) vào đợt chờ #2 dài 3 s (vẫn đang chờ), tổng trễ = 7 s -> Host đưa cả phòng về gần live.
        _clock.Advance(TimeSpan.FromSeconds(25));
        var wait2 = _playback.ReportViewerEvent("g1", StateChanged(ViewerStates.Lagging)).Update!;
        Assert.True(wait2.Wait!.Active);
        _clock.Advance(TimeSpan.FromSeconds(3));
        _telemetry.Drain(0);

        var jump = _playback.JumpToLive("h1");
        Assert.Equal(JumpToLiveResult.Jumped, jump.Result);
        Assert.Equal(7_000, jump.SkippedDelayMs);
        Assert.Equal(PlaybackCommandKind.Seek, jump.Update!.Command!.Kind);
        Assert.True(jump.Update.Command.Anchor.Playing);
        Assert.Equal(0, jump.Update.LiveState!.AccumulatedDelayMs);
        Assert.False(jump.Update.LiveState.Paused);
        Assert.False(jump.Update.Wait!.Active);
        Assert.Equal(WaitEndReasons.Cancelled, jump.Update.Wait.EndReason);
        Assert.Equal(RoomNoticeKinds.ReturnedToLive, jump.Notice!.Kind);
        Assert.Contains(_telemetry.Drain(0), r => r.Kind == TelemetryKinds.JumpedToLive);

        // Khi đổi sang Degrade then Skip (hoặc Interactive) thì JumpToLive bị khoá theo rule.
        Assert.Equal(SyncPolicyResult.Changed, _playback.SetSyncPolicy("h1", SyncPolicies.DegradeThenSkip).Result);
        Assert.Equal(JumpToLiveResult.RequiresWaitForAll, _playback.JumpToLive("h1").Result);
    }

    private static PlaybackOffer Transcode(int height)
    {
        var variant = new VideoVariant(height, 0, height * 10, $"{height}p");
        return new PlaybackOffer(new StreamTracks(variant.Track("hevc"), null), variant.BitrateKbps / 1_000.0, variant);
    }

    private OpenedTicket Open(string connectionId, PlaybackOffer offer) => _playback.OpenTicket(
        connectionId, 1, new PlaybackFile("/media/a.mkv", "video/mp4", 1, 1), offer, [Transcode(1080), Transcode(720), Transcode(480)])!;

    private void FillAllSlots()
    {
        for (var i = 0; i < _rooms.GetOverview().Ceiling.MaxConcurrentEncodeSlots; i++)
        {
            _playback.Join($"s{i}", _inviteCode, $"S{i}", null);
            Assert.Equal(PlaybackGrantStatuses.Ready, Open($"s{i}", Transcode(700 + (i * 2))).Admission.Status);
        }
    }

    [Fact]
    public void AViewerRefusedAnotherLevelKeepsTheirTicketUnlessTheOriginalIsUnusable()
    {
        FillAllSlots();
        _playback.Join("late", _inviteCode, "Lan", null);
        var original = Open("late", new PlaybackOffer(null, 1)).Ticket;

        Assert.Equal(original, Open("late", Transcode(480)).Ticket);

        var file = new PlaybackFile("/media/a.mkv", "video/mp4", 1, 1);
        Assert.Null(_playback.OpenTicket("late", 1, file, Transcode(480), [Transcode(480)], mayKeepOriginal: false)!.Ticket);
    }

    [Fact]
    public void ViewersAtTheSameHeightUseOneSlotAndFullSlotsStillLetThemIn()
    {
        FillAllSlots();
        var max = _rooms.GetOverview().Ceiling.MaxConcurrentEncodeSlots;
        Assert.Equal(max, _rooms.GetOverview().Usage.UsedEncodeSlots);

        _playback.Join("late", _inviteCode, "Lan", null);
        Assert.Equal(PlaybackGrantStatuses.Ready, Open("late", Transcode(700)).Admission.Status);
        Assert.Equal(max, _rooms.GetOverview().Usage.UsedEncodeSlots);

        // Remux không tốn slot nên không bao giờ bị chặn vì hết slot.
        Assert.Equal(PlaybackGrantStatuses.Ready, Open("late", new PlaybackOffer(null, 1)).Admission.Status);
    }

    // Đổi mức khi hết slot: slot của chính người đó tính là trống, nếu không họ mắc kẹt ở mức cũ.
    [Fact]
    public void ViewerAloneOnAVariantCanSwitchWhenSlotsAreFull()
    {
        FillAllSlots();

        Assert.Equal(PlaybackGrantStatuses.Ready, Open("s0", Transcode(480)).Admission.Status);
        Assert.Equal(PlaybackGrantStatuses.SlotExhausted, OpenLate(1080).Admission.Status);
    }

    private OpenedTicket OpenLate(int height)
    {
        _playback.Join("late", _inviteCode, "Lan", null);
        return Open("late", Transcode(height));
    }

    [Fact]
    public void SlotOfAViewerWhoLeftIsFreedAfterItsOwnShortGrace()
    {
        FillAllSlots();
        _playback.Leave("s0");
        _clock.Advance(TimeSpan.FromMilliseconds(RoomPlaybackService.ResourceGraceAfterLeaveMs));
        Assert.Equal(PlaybackGrantStatuses.SlotExhausted, OpenLate(1080).Admission.Status);

        _clock.Advance(TimeSpan.FromMilliseconds(1));

        Assert.Equal(PlaybackGrantStatuses.Ready, OpenLate(1080).Admission.Status);
    }

    // Không cấp được và cũng không có gì để xem tạm: ticket cũ phải chết, nếu không bản cũ (có thể vượt trần) phát tiếp.
    [Fact]
    public void RefusedViewerHoldsNothing()
    {
        _playback.Join("c1", _inviteCode, "Host", _hostToken);
        var before = Open("c1", new PlaybackOffer(null, 1)).Ticket!;

        var refused = _playback.OpenTicket(
            "c1", 1, new PlaybackFile("/media/a.mkv", "video/mp4", 1, 1), Transcode(1_000_000), [], mayKeepOriginal: false)!;

        Assert.Equal(PlaybackGrantStatuses.UploadExhausted, refused.Admission.Status);
        Assert.Null(refused.Ticket);
        Assert.Null(_playback.FindTicket(before));
        Assert.Equal(0, _rooms.GetOverview().Usage.UsedUploadMbps);
    }

    [Fact]
    public void AskingForMoreNeverTakesAwayTheVariantBeingWatched()
    {
        _playback.Join("c1", _inviteCode, "Host", _hostToken);
        var watching = Open("c1", Transcode(720)).Ticket;

        var refused = Open("c1", new PlaybackOffer(null, 1_000));

        Assert.Equal((PlaybackGrantStatuses.UploadExhausted, watching), (refused.Admission.Status, refused.Ticket));
    }

    // Rớt mạng rồi vào lại: video vẫn đang tải bằng ticket cũ, nên upload chưa được đem cho người khác.
    [Fact]
    public void UploadOfADisconnectedViewerIsKeptBrieflyAndRejoiningKeepsThePicture()
    {
        var total = _rooms.GetOverview().Ceiling.TotalUploadMbps;
        var heavy = new PlaybackOffer(null, total * 0.7);
        _playback.Join("c1", _inviteCode, "Host", _hostToken);
        _playback.Join("c2", _inviteCode, "Lan", null);
        var ticket = Open("c1", heavy).Ticket;

        _playback.Leave("c1");
        Assert.Equal(PlaybackGrantStatuses.UploadExhausted, Open("c2", heavy).Admission.Status);

        _clock.Advance(TimeSpan.FromMilliseconds(RoomPlaybackService.ResourceGraceAfterLeaveMs + 1));
        Assert.Equal(PlaybackGrantStatuses.Ready, Open("c2", heavy).Admission.Status);

        _playback.Join("c3", _inviteCode, "Host", _hostToken);
        var again = Open("c3", heavy);
        Assert.Equal((PlaybackGrantStatuses.Ready, ticket), (again.Admission.Status, again.Ticket));
    }
}
