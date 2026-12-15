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
        _playback = new RoomPlaybackService(rooms, _telemetry, _clock, NullLogger<RoomPlaybackService>.Instance);
    }

    [Fact]
    public void JoiningUnknownRoomFails()
    {
        Assert.Null(_playback.Join("c1", "nope", "An"));
    }

    [Fact]
    public void NewRoomStartsPausedAtZero()
    {
        var snapshot = _playback.Join("c1", _inviteCode, "An")!;

        Assert.Equal(new Anchor(0, StartMs, Playing: false), snapshot.Anchor);
        Assert.Equal("Phim tối", snapshot.Name);
    }

    [Fact]
    public void CommandIsScheduledTwiceTheWorstReportedRttAhead()
    {
        _playback.Join("c1", _inviteCode, "An");
        _playback.Join("c2", _inviteCode, "Bình");
        _playback.ReportClock("c1", new ClockReport(0, 4, 12, 16));
        _playback.ReportClock("c2", new ClockReport(0, 150, 395.2, 16));

        var command = _playback.Play("c1")!.Command;

        Assert.Equal(791, command.LeadMs);
        Assert.Equal(new Anchor(0, StartMs + 791, Playing: true), command.Anchor);
    }

    [Fact]
    public void CommandsCarryIncreasingSeqAndIssuer()
    {
        var viewerId = _playback.Join("c1", _inviteCode, "An")!.ViewerId;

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
        _playback.Join("c1", _inviteCode, "An");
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
        _playback.Join("c1", _inviteCode, "An");

        Assert.Null(_playback.Pause("c1"));
    }

    [Fact]
    public void LeftViewerNoLongerSlowsCommands()
    {
        _playback.Join("c1", _inviteCode, "An");
        _playback.Join("c2", _inviteCode, "Bình");
        _playback.ReportClock("c2", new ClockReport(0, 150, 1_200, 16));
        _playback.Leave("c2");

        Assert.Equal(CommandLead.MinCommandLeadMs, _playback.Play("c1")!.Command.LeadMs);
    }
}
