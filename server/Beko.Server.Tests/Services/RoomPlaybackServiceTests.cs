using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Services;

public sealed class RoomPlaybackServiceTests
{
    private const long StartMs = 1_765_000_000_000;
    private readonly FakeTimeProvider _clock = new(DateTimeOffset.FromUnixTimeMilliseconds(StartMs));
    private readonly TelemetryService _telemetry = new();
    private readonly RoomPlaybackService _playback;
    private readonly string _inviteCode;
    private readonly string _hostToken;
    private readonly string _hostViewerId;

    public RoomPlaybackServiceTests()
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" })
            .Build();
        var rooms = new InstanceCoordinatorService(config, _clock);
        var created = rooms.CreateRoom(
            "test",
            new CreateRoomRequest("test-admin-secret", "Phim tối", "Host", null, false, null, null, null),
            null);
        _inviteCode = created.Payload!.Room.InviteCode;
        _hostToken = created.Payload.HostToken;
        _hostViewerId = created.Payload.Room.HostViewerId;
        _playback = new RoomPlaybackService(rooms, _telemetry, _clock, NullLogger<RoomPlaybackService>.Instance);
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

        var command = _playback.Play("c1")!.Command;

        Assert.Equal(791, command.LeadMs);
        Assert.Equal(new Anchor(0, StartMs + 791, Playing: true), command.Anchor);
    }

    [Fact]
    public void CommandsCarryIncreasingSeqAndIssuer()
    {
        var viewerId = _playback.Join("c1", _inviteCode, "An", null)!.ViewerId;

        var play = _playback.Play("c1")!.Command;
        _clock.Advance(TimeSpan.FromSeconds(10));
        var pause = _playback.Pause("c1")!.Command;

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
        var play = _playback.Play("c1")!.Command;

        _playback.ReportClock("c1", new ClockReport(0, 10, 10, 16));
        var seek = _playback.Seek("c1", 60_000)!.Command;

        Assert.Equal(StartMs + 2_000, play.Anchor.AtServerMs);
        Assert.Equal(play.Anchor.AtServerMs, seek.Anchor.AtServerMs);
        Assert.Equal(new Anchor(60_000, StartMs + 2_000, Playing: true), seek.Anchor);
    }

    [Fact]
    public void RedundantCommandIsNotBroadcast()
    {
        _playback.Join("c1", _inviteCode, "An", null);

        Assert.Null(_playback.Pause("c1"));
    }

    [Fact]
    public void LeftViewerNoLongerSlowsCommands()
    {
        _playback.Join("c1", _inviteCode, "An", null);
        _playback.Join("c2", _inviteCode, "Bình", null);
        _playback.ReportClock("c2", new ClockReport(0, 150, 1_200, 16));
        _playback.Leave("c2");

        Assert.Equal(CommandLead.MinCommandLeadMs, _playback.Play("c1")!.Command.LeadMs);
    }

    [Fact]
    public void LateJoinNeverPausesOrMovesTheRoom()
    {
        _playback.Join("c1", _inviteCode, "An", null);
        var play = _playback.Play("c1")!.Command;
        _clock.Advance(TimeSpan.FromMinutes(5));

        var late = _playback.Join("c2", _inviteCode, "Bình", null)!;

        Assert.Equal(play.Anchor, late.Anchor);
        Assert.Equal(play.Seq, late.Seq);
        Assert.False(late.Rejoined);
        Assert.Null(_playback.Play("c1"));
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

        Assert.Null(_playback.Play("c1"));
        Assert.NotNull(_playback.Play("c2"));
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
    public void DisconnectedViewerStaysListedAsOfflineAndComesBackThroughJoining()
    {
        var first = _playback.Join("c1", _inviteCode, "An", null)!;
        _playback.ReportViewerEvent("c1", StateChanged(ViewerStates.InSync));

        Assert.Equal(first.RoomId, _playback.Leave("c1"));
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
}
