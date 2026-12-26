using System.Net.Http.Json;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Hubs;

public sealed class RoomHubPlaybackTests(BekoAppFactory factory)
    : IClassFixture<BekoAppFactory>
{
    [Fact]
    public async Task EveryViewerIncludingTheIssuerReceivesTheSameScheduledCommand()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null),
            ct);
        var inviteCode = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!.Room.InviteCode;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var hostGot = new TaskCompletionSource<PlaybackCommand>();
        var guestGot = new TaskCompletionSource<PlaybackCommand>();
        host.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c => hostGot.TrySetResult(c));
        guest.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c => guestGot.TrySetResult(c));
        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Host", null, ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Khách", null, ct);

        var sentAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await host.InvokeAsync("Play", ct);
        var forHost = await hostGot.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        var forGuest = await guestGot.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        Assert.Equal(forHost, forGuest);
        Assert.True(forHost.Anchor.Playing);
        Assert.InRange(forHost.Anchor.AtServerMs - sentAtMs, CommandLead.MinCommandLeadMs, CommandLead.MinCommandLeadMs + 1_000);
    }

    [Fact]
    public async Task ZoneReportedByOneViewerReachesTheWholeRoom()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null),
            ct);
        var inviteCode = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!.Room.InviteCode;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var hostSees = new TaskCompletionSource<RoomViewer[]>();
        host.On<RoomViewer[]>(RoomHubEvents.RoomViewers, viewers =>
        {
            if (viewers.Any(v => v.DisplayName == "Khách" && v.State == ViewerStates.Correcting))
            {
                hostSees.TrySetResult(viewers);
            }
        });
        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Host", null, ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Khách", null, ct);

        await guest.InvokeAsync(
            "ReportViewerEvent",
            new ViewerEventReport(ViewerEventKinds.StateChanged, 0, ViewerStates.Correcting, null, null),
            ct);

        var viewers = await hostSees.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(2, viewers.Length);
        Assert.All(viewers, v => Assert.True(v.Online));
    }

    [Fact]
    public async Task WholeRoomSeesWhoItIsWaitingForAndThatViewerCanSayDoNotWait()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null),
            ct);
        var inviteCode = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!.Room.InviteCode;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var waits = new List<RoomWait>();
        var commands = new List<string>();
        var ended = new TaskCompletionSource();
        host.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c =>
        {
            lock (commands)
            {
                commands.Add($"{c.Kind}:{c.IssuedBy}");
            }
        });
        host.On<RoomWait>(RoomHubEvents.RoomWaitChanged, w =>
        {
            lock (waits)
            {
                waits.Add(w);
            }

            if (!w.Active)
            {
                ended.TrySetResult();
            }
        });
        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Host", null, ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", inviteCode, "Khách", null, ct);
        await host.InvokeAsync("Play", ct);

        await guest.InvokeAsync(
            "ReportViewerEvent",
            new ViewerEventReport(ViewerEventKinds.StateChanged, 0, ViewerStates.Lagging, null, null),
            ct);
        await guest.InvokeAsync("WithdrawFromWait", ct);
        await ended.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        Assert.Equal("Khách", Assert.Single(waits[0].Waiting).DisplayName);
        Assert.Equal(WaitEndReasons.Withdrawn, waits[1].EndReason);
        Assert.Equal(
            [$"play:{commands[0].Split(':')[1]}", $"pause:{PlaybackIssuers.WaitForAll}", $"play:{PlaybackIssuers.WaitForAll}"],
            commands);
    }

    [Fact]
    public async Task HostSwitchToFreeIsAnnouncedToTheWholeRoomAndGuestsCannotChangeIt()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var guestGot = new TaskCompletionSource<SyncPolicyChange>();
        guest.On<SyncPolicyChange>(RoomHubEvents.SyncPolicyChanged, c => guestGot.TrySetResult(c));
        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Host", room.HostToken, ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Khách", null, ct);

        var refused = await Assert.ThrowsAsync<HubException>(() => guest.InvokeAsync("SetSyncPolicy", SyncPolicies.Free, ct));
        await host.InvokeAsync("SetSyncPolicy", SyncPolicies.Free, ct);

        Assert.Contains("not_host", refused.Message, StringComparison.Ordinal);
        Assert.Equal(new SyncPolicyChange(SyncPolicies.Free, "Host"), await guestGot.Task.WaitAsync(TimeSpan.FromSeconds(5), ct));
    }

    [Fact]
    public async Task ChangingWaitTimeoutDuringAWaitBroadcastsUpdatedRoomWaitChanged()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var waits = new List<RoomWait>();
        var firstWait = new TaskCompletionSource<RoomWait>();
        var updatedWait = new TaskCompletionSource<RoomWait>();
        guest.On<RoomWait>(RoomHubEvents.RoomWaitChanged, w =>
        {
            lock (waits)
            {
                waits.Add(w);
                if (waits.Count == 1)
                {
                    firstWait.TrySetResult(w);
                }
                else
                {
                    updatedWait.TrySetResult(w);
                }
            }
        });
        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Host", room.HostToken, ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Khách", null, ct);
        await host.InvokeAsync("Play", ct);

        await guest.InvokeAsync(
            "ReportViewerEvent",
            new ViewerEventReport(ViewerEventKinds.StateChanged, 0, ViewerStates.Lagging, null, null),
            ct);
        var initial = await firstWait.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        await host.InvokeAsync("SetWaitTimeout", 45_000L, ct);
        var updated = await updatedWait.Task.WaitAsync(TimeSpan.FromSeconds(2), ct);

        Assert.True(updated.Active);
        Assert.Equal(initial.DeadlineAtServerMs + 30_000, updated.DeadlineAtServerMs);
    }

    [Fact]
    public async Task DisconnectingMidPlaybackBroadcastsPauseAndOfflineWaitBanner()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var offlineWait = new TaskCompletionSource<RoomWait>();
        var pauseCommand = new TaskCompletionSource<PlaybackCommand>();
        host.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c =>
        {
            if (c.Kind == PlaybackCommandKind.Pause && c.IssuedBy == PlaybackIssuers.WaitForAll)
            {
                pauseCommand.TrySetResult(c);
            }
        });
        host.On<RoomWait>(RoomHubEvents.RoomWaitChanged, w =>
        {
            if (w.Active && w.Waiting.Any(v => v.DisplayName == "Khách" && !v.Online))
            {
                offlineWait.TrySetResult(w);
            }
        });
        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Host", room.HostToken, ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Khách", null, ct);
        await guest.InvokeAsync(
            "ReportViewerEvent",
            new ViewerEventReport(ViewerEventKinds.StateChanged, 0, ViewerStates.InSync, null, null),
            ct);
        await host.InvokeAsync("Play", ct);

        await guest.StopAsync(ct);

        var pause = await pauseCommand.Task.WaitAsync(TimeSpan.FromSeconds(2), ct);
        var wait = await offlineWait.Task.WaitAsync(TimeSpan.FromSeconds(2), ct);
        Assert.False(pause.Anchor.Playing);
        var waited = Assert.Single(wait.Waiting);
        Assert.Equal(("Khách", false), (waited.DisplayName, waited.Online));
    }

    [Fact]
    public async Task HostOnlyRejectsGuestPlayPauseAndSeekOverHub()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null, null, PlaybackControls.HostOnly),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Host", room.HostToken, ct);
        var guestSnap = await guest.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Khách", null, ct);

        Assert.Equal(PlaybackControls.HostOnly, guestSnap.PlaybackControl);
        var playErr = await Assert.ThrowsAsync<HubException>(() => guest.InvokeAsync("Play", ct));
        var seekErr = await Assert.ThrowsAsync<HubException>(() => guest.InvokeAsync("Seek", 15_000L, ct));
        await host.InvokeAsync("Play", ct);
        var pauseErr = await Assert.ThrowsAsync<HubException>(() => guest.InvokeAsync("Pause", ct));

        Assert.Contains("not_allowed", playErr.Message, StringComparison.Ordinal);
        Assert.Contains("not_allowed", seekErr.Message, StringComparison.Ordinal);
        Assert.Contains("not_allowed", pauseErr.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task JoiningUnknownRoomIsRejected()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var connection = Connect(factory);
        await connection.StartAsync(ct);

        var error = await Assert.ThrowsAsync<HubException>(() =>
            connection.InvokeAsync<RoomSnapshot>("JoinRoom", "nope", "An", null, ct));
        Assert.Contains("room_not_found", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task HostRotatingInviteInvalidatesOldLinkWithoutDisconnectingCurrentViewers()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim tối", "Minh", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;
        var oldInviteCode = room.Room.InviteCode;

        await using var host = Connect(app);
        await using var guest1 = Connect(app);
        await using var guest2 = Connect(app);
        var inviteChangedTcs = new TaskCompletionSource<InviteChange>();
        var commandTcs = new TaskCompletionSource<PlaybackCommand>();
        guest1.On<InviteChange>(RoomHubEvents.InviteChanged, change => inviteChangedTcs.TrySetResult(change));
        guest1.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, cmd => commandTcs.TrySetResult(cmd));

        await host.StartAsync(ct);
        await guest1.StartAsync(ct);
        await guest2.StartAsync(ct);

        await host.InvokeAsync<RoomSnapshot>("JoinRoom", oldInviteCode, "Minh", room.HostToken, ct);
        var snap1 = await guest1.InvokeAsync<RoomSnapshot>("JoinRoom", oldInviteCode, "Lan", null, ct);
        var snap2 = await guest2.InvokeAsync<RoomSnapshot>("JoinRoom", oldInviteCode, "Lan", null, ct);
        Assert.Equal("Lan", snap1.DisplayName);
        Assert.Equal("Lan (2)", snap2.DisplayName);

        // Khách không được đổi link mời.
        var notHostErr = await Assert.ThrowsAsync<HubException>(() => guest1.InvokeAsync<string>("RotateInvite", ct));
        Assert.Contains("not_host", notHostErr.Message, StringComparison.Ordinal);

        // Host đổi link mời -> nhận link mới, cả phòng được báo.
        var newInviteCode = await host.InvokeAsync<string>("RotateInvite", ct);
        Assert.False(string.IsNullOrWhiteSpace(newInviteCode));
        Assert.NotEqual(oldInviteCode, newInviteCode);
        var notice = await inviteChangedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Minh", notice.ChangedBy);

        // Link cũ hết hiệu lực trên HTTP lookup lẫn SignalR JoinRoom.
        var oldLookup = await http.GetAsync(new Uri($"/api/rooms/{oldInviteCode}", UriKind.Relative), ct);
        Assert.Equal(System.Net.HttpStatusCode.NotFound, oldLookup.StatusCode);

        await using var lateOld = Connect(app);
        await lateOld.StartAsync(ct);
        var joinOldErr = await Assert.ThrowsAsync<HubException>(() =>
            lateOld.InvokeAsync<RoomSnapshot>("JoinRoom", oldInviteCode, "Chi", null, ct));
        Assert.Contains("room_not_found", joinOldErr.Message, StringComparison.Ordinal);

        // Người đang ở trong không bị đá và vẫn nhận lệnh phát từ Host.
        await host.InvokeAsync("Play", ct);
        var cmd = await commandTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.True(cmd.Anchor.Playing);

        // Link mới vào bình thường.
        await using var lateNew = Connect(app);
        await lateNew.StartAsync(ct);
        var joinedNew = await lateNew.InvokeAsync<RoomSnapshot>("JoinRoom", newInviteCode, "Chi", null, ct);
        Assert.Equal(room.Room.RoomId, joinedNew.RoomId);
    }

    [Fact]
    public async Task HostChangingSourceMidRoomNotifiesWholeRoomPutsViewersThroughJoiningAndHandlesInteractiveLock()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim tối", "Minh", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var sourceChangedTcs = new TaskCompletionSource<SourceChange>();
        var viewersJoiningTcs = new TaskCompletionSource<RoomViewer[]>();
        var policyChangedTcs = new TaskCompletionSource<SyncPolicyChange>();
        var capabilitiesTcs = new TaskCompletionSource<ViewerCapabilitySnapshot[]>();

        guest.On<SourceChange>(RoomHubEvents.SourceChanged, change => sourceChangedTcs.TrySetResult(change));
        guest.On<SyncPolicyChange>(RoomHubEvents.SyncPolicyChanged, change => policyChangedTcs.TrySetResult(change));
        host.On<ViewerCapabilitySnapshot[]>(RoomHubEvents.RoomCapabilitiesChanged, list =>
        {
            if (list.Any(c => c.DisplayName == "Lan"))
            {
                capabilitiesTcs.TrySetResult(list);
            }
        });

        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);
        var guestSnap = await guest.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Lan", null, ct);
        Assert.Equal(1, guestSnap.SourceSeq);

        // Viewer báo năng lực thiết bị lên phòng; Host nhận được trong RoomCapabilitiesChanged.
        await guest.InvokeAsync(
            "ReportViewerCapabilities",
            new ViewerCapabilityReportRequest(1, false, "transcodeAudio", "Transcode âm thanh → FLAC", "Chrome không giải mã được AC-3", false),
            ct);
        var reported = await capabilitiesTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        var lanCap = Assert.Single(reported);
        Assert.Equal("Lan", lanCap.DisplayName);
        Assert.False(lanCap.OriginalSupported);

        // Đưa mọi người về In sync trước khi Host đổi Source.
        await host.InvokeAsync("ReportViewerEvent", new ViewerEventReport(ViewerEventKinds.StateChanged, 0, ViewerStates.InSync, null, null), ct);
        await guest.InvokeAsync("ReportViewerEvent", new ViewerEventReport(ViewerEventKinds.StateChanged, 0, ViewerStates.InSync, null, null), ct);

        guest.On<RoomViewer[]>(RoomHubEvents.RoomViewers, viewers =>
        {
            if (viewers.Length == 2 && viewers.All(v => v.State == ViewerStates.Joining))
            {
                viewersJoiningTcs.TrySetResult(viewers);
            }
        });

        // Khách không được đổi Source.
        var notHostErr = await Assert.ThrowsAsync<HubException>(() =>
            guest.InvokeAsync("SetSource", new SetSourceRequest(SourceKinds.ExternalUrl, null, null, "https://youtu.be/test"), ct));
        Assert.Contains("not_host", notHostErr.Message, StringComparison.Ordinal);

        // Host đổi sang Virtual Browser Interactive -> cả phòng được báo, mọi Viewer chuyển sang Joining,
        // và Sync Policy tự chuyển từ Wait for All sang Degrade then Skip.
        await host.InvokeAsync(
            "SetSource",
            new SetSourceRequest(SourceKinds.VirtualBrowser, DeliveryModes.ServerStream, PlayoutPriorities.Interactive, "https://example.com"),
            ct);

        var sourceChange = await sourceChangedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Minh", sourceChange.ChangedBy);
        Assert.Equal(SourceKinds.VirtualBrowser, sourceChange.Source.Source);
        Assert.Equal(DeliveryModes.ServerStream, sourceChange.Source.DeliveryMode);
        Assert.Equal(PlayoutPriorities.Interactive, sourceChange.Source.PlayoutPriority);
        Assert.Equal(2, sourceChange.SourceSeq);

        var joiningViewers = await viewersJoiningTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.All(joiningViewers, v => Assert.Equal(ViewerStates.Joining, v.State));

        var policyChange = await policyChangedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(SyncPolicies.DegradeThenSkip, policyChange.Policy);

        // Ở chế độ Interactive, Wait for All bị khoá.
        var lockErr = await Assert.ThrowsAsync<HubException>(() =>
            host.InvokeAsync("SetSyncPolicy", SyncPolicies.WaitForAll, ct));
        Assert.Contains("wait_for_all_locked_interactive", lockErr.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task HostCanUpdateAllRoomSettingsMidRoomWithImmediateEffectAndWholeRoomNoticesWhileGuestsAreBlocked()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret",
                    ["BEKO_MAX_HEIGHT"] = "1080",
                    ["BEKO_MAX_FPS"] = "60",
                    ["BEKO_SERVER_UPLOAD_MBPS"] = "50",
                }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest(
                "test-admin-secret",
                "Phòng Live",
                "Minh",
                null,
                false,
                1080,
                60,
                10,
                null,
                null,
                SourceKinds.VirtualBrowser,
                null,
                PlayoutPriorities.Synchronized,
                null,
                SyncPolicies.WaitForAll),
            ct);
        Assert.Equal(System.Net.HttpStatusCode.Created, created.StatusCode);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var controlChangedTcs = new TaskCompletionSource<PlaybackControlChange>();
        var priorityChangedTcs = new TaskCompletionSource<PlayoutPriorityChange>();
        var policyFallbackTcs = new TaskCompletionSource<SyncPolicyChange>();
        var ceilingChangedTcs = new TaskCompletionSource<QualityCeilingChange>();

        guest.On<PlaybackControlChange>(RoomHubEvents.PlaybackControlChanged, c => controlChangedTcs.TrySetResult(c));
        guest.On<PlayoutPriorityChange>(RoomHubEvents.PlayoutPriorityChanged, p => priorityChangedTcs.TrySetResult(p));
        guest.On<SyncPolicyChange>(RoomHubEvents.SyncPolicyChanged, p => policyFallbackTcs.TrySetResult(p));
        guest.On<QualityCeilingChange>(RoomHubEvents.QualityCeilingChanged, q => ceilingChangedTcs.TrySetResult(q));

        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);
        var guestSnap = await guest.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Lan", null, ct);

        // Mặc định Playback Control = Everyone; Viewer thấy Room Settings hiện tại trong RoomSnapshot.
        Assert.Equal(PlaybackControls.Everyone, guestSnap.PlaybackControl);
        Assert.Equal(SyncPolicies.WaitForAll, guestSnap.SyncPolicy);
        Assert.Equal(PlayoutPriorities.Synchronized, guestSnap.SourceSpec.PlayoutPriority);
        Assert.Equal(new RoomQualityCeiling(1080, 60, 10), guestSnap.Ceiling);

        // Khách không được sửa bất kỳ nhóm Room Settings nào.
        await Assert.ThrowsAsync<HubException>(() => guest.InvokeAsync("SetPlaybackControl", PlaybackControls.HostOnly, ct));
        await Assert.ThrowsAsync<HubException>(() => guest.InvokeAsync("SetPlayoutPriority", PlayoutPriorities.Interactive, ct));
        await Assert.ThrowsAsync<HubException>(() => guest.InvokeAsync("SetQualityCeiling", new SetQualityCeilingRequest(720, 30, 5), ct));

        // 1. Đổi Playback Control -> có hiệu lực ngay (khách bị chặn Play ngay lập tức) và cả phòng được báo kèm ai đổi.
        await host.InvokeAsync("SetPlaybackControl", PlaybackControls.HostOnly, ct);
        var pcChange = await controlChangedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(new PlaybackControlChange(PlaybackControls.HostOnly, "Minh"), pcChange);
        var blockedPlay = await Assert.ThrowsAsync<HubException>(() => guest.InvokeAsync("Play", ct));
        Assert.Contains("not_allowed", blockedPlay.Message, StringComparison.Ordinal);

        // 2. Đổi Playout Priority sang Interactive -> báo cả phòng, đồng thời đẩy Sync Policy từ WaitForAll -> DegradeThenSkip.
        await host.InvokeAsync("SetPlayoutPriority", PlayoutPriorities.Interactive, ct);
        var ppChange = await priorityChangedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(new PlayoutPriorityChange(PlayoutPriorities.Interactive, "Minh"), ppChange);
        var fallbackPolicy = await policyFallbackTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(new SyncPolicyChange(SyncPolicies.DegradeThenSkip, "Minh"), fallbackPolicy);

        // 3. Đổi Quality Ceiling -> bị chặn nếu vượt instance ceiling (2160p > 1080p hoặc 80 > 50 Mbit/s); hợp lệ thì báo cả phòng.
        var overInstanceErr = await Assert.ThrowsAsync<HubException>(() =>
            host.InvokeAsync("SetQualityCeiling", new SetQualityCeilingRequest(2160, 60, 10), ct));
        Assert.Contains("invalid_quality_ceiling", overInstanceErr.Message, StringComparison.Ordinal);

        await host.InvokeAsync("SetQualityCeiling", new SetQualityCeilingRequest(720, 30, 25), ct);
        var qcChange = await ceilingChangedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(new QualityCeilingChange(new RoomQualityCeiling(720, 30, 25), "Minh"), qcChange);

        // Người vào sau thấy Room Settings đã cập nhật.
        await using var late = Connect(app);
        await late.StartAsync(ct);
        var lateSnap = await late.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Chi", null, ct);
        Assert.Equal(PlaybackControls.HostOnly, lateSnap.PlaybackControl);
        Assert.Equal(PlayoutPriorities.Interactive, lateSnap.SourceSpec.PlayoutPriority);
        Assert.Equal(SyncPolicies.DegradeThenSkip, lateSnap.SyncPolicy);
        Assert.Equal(new RoomQualityCeiling(720, 30, 25), lateSnap.Ceiling);
    }

    [Fact]
    public async Task SetPlayoutPriorityIsRejectedWhenSourceIsNotLive()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Minh", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await host.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);

        var err = await Assert.ThrowsAsync<HubException>(() =>
            host.InvokeAsync("SetPlayoutPriority", PlayoutPriorities.Interactive, ct));
        Assert.Contains("playout_priority_only_for_live_source", err.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task RoomBroadcastsEachViewersRealtimeStateAndActiveQualityToEveryone()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Minh", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var hostSeesLanQualityAndAway = new TaskCompletionSource<RoomViewer>();
        host.On<RoomViewer[]>(RoomHubEvents.RoomViewers, viewers =>
        {
            var lan = viewers.FirstOrDefault(v => v.DisplayName == "Lan");
            if (lan is { State: ViewerStates.Away, Quality: { Label: "Chỉ âm thanh (Away)" } })
            {
                hostSeesLanQualityAndAway.TrySetResult(lan);
            }
        });

        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);
        await guest.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Lan", null, ct);

        await guest.InvokeAsync(
            "ReportViewerEvent",
            new ViewerEventReport(ViewerEventKinds.StateChanged, 0, ViewerStates.Away, null, null),
            ct);
        await guest.InvokeAsync(
            "ReportViewerEvent",
            new ViewerEventReport(
                ViewerEventKinds.VariantChanged,
                0,
                null,
                "Chỉ âm thanh (Away)",
                "viewer",
                "1080p SDR · 23.976 fps · Direct Play",
                "Đang ẩn tab (Away): giữ âm thanh, tắt hình"),
            ct);

        var lanOnHost = await hostSeesLanQualityAndAway.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(ViewerStates.Away, lanOnHost.State);
        Assert.Equal("Chỉ âm thanh (Away)", lanOnHost.Quality!.Label);
        Assert.True(lanOnHost.Quality.Degraded);
        Assert.Equal("1080p SDR · 23.976 fps · Direct Play", lanOnHost.Quality.DegradedFrom);
    }

    [Fact]
    public async Task RoomBroadcastsJoinLeaveHostTransferBreakSkipAndServerDegradeNotices()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Minh", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var guest = Connect(app);
        var notices = new List<RoomNotice>();
        var noticesGate = new Lock();
        var gotBreak = new TaskCompletionSource<RoomNotice>();
        var gotSkip = new TaskCompletionSource<RoomNotice>();
        var gotServerDegrade = new TaskCompletionSource<RoomNotice>();
        var gotLeft = new TaskCompletionSource<RoomNotice>();
        var gotHostChanged = new TaskCompletionSource<HostChange>();

        host.On<RoomNotice>(RoomHubEvents.RoomNotice, n =>
        {
            lock (noticesGate)
            {
                notices.Add(n);
            }

            switch (n.Kind)
            {
                case RoomNoticeKinds.BreakRequested:
                    gotBreak.TrySetResult(n);
                    break;
                case RoomNoticeKinds.ViewerSkipped:
                    gotSkip.TrySetResult(n);
                    break;
                case RoomNoticeKinds.ServerDegraded:
                    gotServerDegrade.TrySetResult(n);
                    break;
                case RoomNoticeKinds.ViewerLeft when n.ActorName == "Lan":
                    gotLeft.TrySetResult(n);
                    break;
            }
        });
        host.On<HostChange>(RoomHubEvents.HostChanged, c => gotHostChanged.TrySetResult(c));

        await host.StartAsync(ct);
        await guest.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);
        var lan = await guest.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Lan", null, ct);

        await guest.InvokeAsync("RequestBreak", "nghi 1 phut", ct);
        await guest.InvokeAsync("ReportSkip", "lệch 1.5s", ct);
        await guest.InvokeAsync("ReportServerDegrade", "hết upload budget", ct);
        await host.InvokeAsync("TransferHost", lan.ViewerId, ct);

        var breakEvt = await gotBreak.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Lan", breakEvt.ActorName);
        Assert.Equal("nghi 1 phut", breakEvt.Detail);
        Assert.True(breakEvt.IsMajor);

        var skipEvt = await gotSkip.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Lan", skipEvt.ActorName);

        var degradeEvt = await gotServerDegrade.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Lan", degradeEvt.ActorName);
        Assert.True(degradeEvt.IsMajor);

        var hostChange = await gotHostChanged.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(lan.ViewerId, hostChange.NewHostViewerId);
        Assert.Equal("Lan", hostChange.NewHostDisplayName);
        Assert.Equal("Minh", hostChange.ChangedBy);

        await guest.DisposeAsync();
        var leftEvt = await gotLeft.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Lan", leftEvt.ActorName);

        lock (noticesGate)
        {
            Assert.Contains(notices, n => n.Kind == RoomNoticeKinds.ViewerJoined && n.ActorName == "Lan");
        }
    }

    [Fact]
    public async Task HostGraceAutoTransferAdminReclaimAndKickWorkEndToEndOverSignalR()
    {
        var ct = TestContext.Current.CancellationToken;
        var fakeClock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000));
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
            host.ConfigureServices(services => services.AddSingleton<TimeProvider>(fakeClock));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Minh", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var lan = Connect(app);
        await using var chi = Connect(app);

        var graceStarted = new TaskCompletionSource<HostGrace>();
        var graceReturned = new TaskCompletionSource<HostGrace>();
        var graceExpiredTransfer = new TaskCompletionSource<HostChange>();
        var adminReclaimed = new TaskCompletionSource<HostChange>();
        var chiKicked = new TaskCompletionSource<KickNotice>();
        var lanSawKickNotice = new TaskCompletionSource<RoomNotice>();
        var pausedOnHostLeave = false;

        lan.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c =>
        {
            if (c.Kind == PlaybackCommandKind.Pause && c.IssuedBy == PlaybackIssuers.WaitForAll)
            {
                pausedOnHostLeave = true;
            }
        });
        lan.On<HostGrace>(RoomHubEvents.HostGraceChanged, g =>
        {
            if (g.Active)
            {
                graceStarted.TrySetResult(g);
            }
            else if (g.EndReason == HostGraceEndReasons.Returned)
            {
                graceReturned.TrySetResult(g);
            }
        });
        lan.On<HostChange>(RoomHubEvents.HostChanged, c =>
        {
            if (c.Reason == "graceExpired")
            {
                graceExpiredTransfer.TrySetResult(c);
            }
            else if (c.Reason == "adminReclaim")
            {
                adminReclaimed.TrySetResult(c);
            }
        });
        lan.On<RoomNotice>(RoomHubEvents.RoomNotice, n =>
        {
            if (n.Kind == RoomNoticeKinds.ViewerKicked)
            {
                lanSawKickNotice.TrySetResult(n);
            }
        });
        chi.On<KickNotice>(RoomHubEvents.Kicked, k => chiKicked.TrySetResult(k));

        await host.StartAsync(ct);
        await lan.StartAsync(ct);
        await chi.StartAsync(ct);

        var minhSnap = await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);
        var lanSnap = await lan.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Lan", null, ct);
        var chiSnap = await chi.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Chi", null, ct);
        await lan.InvokeAsync("ReportViewerEvent", new ViewerEventReport(ViewerEventKinds.StateChanged, 0, ViewerStates.InSync, null, null), ct);
        await host.InvokeAsync("Play", ct);

        // 1. Host thoát: phòng vẫn phát (không Wait pause) và bắt đầu grace.
        await host.DisposeAsync();
        var grace = await graceStarted.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.True(grace.Active);
        Assert.Equal("Minh", grace.HostDisplayName);
        Assert.False(pausedOnHostLeave);

        // 2. Host quay lại trong grace -> giữ quyền Host.
        fakeClock.Advance(TimeSpan.FromSeconds(30));
        await using var hostReturned = Connect(app);
        await hostReturned.StartAsync(ct);
        var returnedSnap = await hostReturned.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", minhSnap.ViewerToken, ct);
        Assert.True(returnedSnap.IsHost);
        var returnedGrace = await graceReturned.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.False(returnedGrace.Active);

        // 3. Host thoát hẳn và hết grace -> WaitForAllWorker tự chuyển quyền cho Lan (ở trong Room lâu nhất).
        // Đồng hồ giả chỉ được đẩy sau khi server đã thấy Host rời, nếu không hạn grace tính từ sau cú đẩy và không bao giờ tới.
        graceStarted = new TaskCompletionSource<HostGrace>();
        await hostReturned.DisposeAsync();
        await graceStarted.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        fakeClock.Advance(TimeSpan.FromMilliseconds(HostGraceRules.DefaultGraceMs + 200));
        var autoChange = await graceExpiredTransfer.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(lanSnap.ViewerId, autoChange.NewHostViewerId);
        Assert.Equal("Lan", autoChange.NewHostDisplayName);

        // 4. Người có admin password lấy lại quyền Host.
        await using var adminRejoin = Connect(app);
        await adminRejoin.StartAsync(ct);
        var rejoinedAsGuest = await adminRejoin.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", minhSnap.ViewerToken, ct);
        Assert.False(rejoinedAsGuest.IsHost);
        var claimResult = await adminRejoin.InvokeAsync<ClaimHostResponse>(
            "ClaimHost",
            new ClaimHostRequest("test-admin-secret", null, RememberAdmin: false),
            ct);
        Assert.True(claimResult.Succeeded);
        var reclaimEvt = await adminReclaimed.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(rejoinedAsGuest.ViewerId, reclaimEvt.NewHostViewerId);

        // 5. Host mời Chi ra; Chi vẫn vào lại được bằng link cũ trừ khi Host đổi link.
        await adminRejoin.InvokeAsync("KickViewer", chiSnap.ViewerId, ct);
        var kickEvt = await chiKicked.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Minh", kickEvt.KickedByDisplayName);
        var notice = await lanSawKickNotice.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Chi", notice.TargetName);
        var deniedPlay = await Assert.ThrowsAsync<HubException>(() => chi.InvokeAsync("Play", ct));
        Assert.Contains("not_allowed", deniedPlay.Message, StringComparison.Ordinal);

        await using var chiRejoin = Connect(app);
        await chiRejoin.StartAsync(ct);
        var chiBack = await chiRejoin.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Chi", chiSnap.ViewerToken, ct);
        Assert.False(chiBack.IsHost);

        await adminRejoin.InvokeAsync("KickViewer", chiBack.ViewerId, ct);
        await adminRejoin.InvokeAsync<string>("RotateInvite", ct);
        await using var chiOldLink = Connect(app);
        await chiOldLink.StartAsync(ct);
        var refused = await Assert.ThrowsAsync<HubException>(() =>
            chiOldLink.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Chi", chiSnap.ViewerToken, ct));
        Assert.Contains("room_not_found", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task BreakRequestBroadcastsWorkflowCountdownAndAwayMissedTimeOverSignalR()
    {
        var ct = TestContext.Current.CancellationToken;
        var fakeClock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000));
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.UseSetting("BEKO_DB_PATH", factory.CreateTempDbPath());
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
            host.ConfigureServices(services => services.AddSingleton<TimeProvider>(fakeClock));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Minh", null, false, null, null, null, null, PlaybackControls.HostOnly),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var lan = Connect(app);
        await using var chi = Connect(app);

        var requested = new TaskCompletionSource<RoomBreakState>();
        var acknowledged = new TaskCompletionSource<RoomBreakState>();
        var pausedWaiting = new TaskCompletionSource<RoomBreakState>();
        var resuming = new TaskCompletionSource<RoomBreakState>();
        var awayView = new TaskCompletionSource<RoomViewer[]>();
        var pausedOrStoppedUnexpectedly = false;

        host.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c =>
        {
            if (c.Kind == PlaybackCommandKind.Pause && !requested.Task.IsCompleted)
            {
                // Chỉ trước Pause của Host; RequestBreak không được phát Pause.
            }
            else if (c.Kind == PlaybackCommandKind.Pause && requested.Task.IsCompleted && acknowledged.Task.IsCompleted == false)
            {
                pausedOrStoppedUnexpectedly = true;
            }
        });
        chi.On<RoomBreakState>(RoomHubEvents.BreakStateChanged, b =>
        {
            if (b.Phase == BreakPhases.Requested && b.WillingViewers.Count == 0)
            {
                requested.TrySetResult(b);
            }
            else if (b.Phase == BreakPhases.Requested && b.WillingViewers.Count > 0)
            {
                acknowledged.TrySetResult(b);
            }
            else if (b.Phase == BreakPhases.PausedWaiting)
            {
                pausedWaiting.TrySetResult(b);
            }
            else if (b.Phase == BreakPhases.Resuming)
            {
                resuming.TrySetResult(b);
            }
        });
        host.On<RoomViewer[]>(RoomHubEvents.RoomViewers, viewers =>
        {
            if (viewers.Any(v => v.DisplayName == "Lan" && v.State == ViewerStates.Away))
            {
                awayView.TrySetResult(viewers);
            }
        });

        await host.StartAsync(ct);
        await lan.StartAsync(ct);
        await chi.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);
        await lan.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Lan", null, ct);
        await chi.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Chi", null, ct);
        await host.InvokeAsync("Play", ct);

        // 1. Xin nghỉ: không tự dừng, cả phòng được báo, người khác bấm 👍 giữ nguyên HostOnly.
        await lan.InvokeAsync("RequestBreak", "nghe chuông cửa", ct);
        var reqState = await requested.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Lan", reqState.RequesterDisplayName);
        await chi.InvokeAsync("AcknowledgeBreak", ct);
        var ackState = await acknowledged.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Single(ackState.WillingViewers, v => v.DisplayName == "Chi");
        Assert.False(pausedOrStoppedUnexpectedly);

        // 2. Host dừng ở đoạn lắng -> PausedWaiting -> Lan báo quay lại -> đếm ngược >= 3 s.
        await host.InvokeAsync("Pause", ct);
        await pausedWaiting.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        var resumeResult = await lan.InvokeAsync<ReturnFromBreakResult>("ReturnFromBreak", ct);
        Assert.True(resumeResult.Succeeded);
        Assert.Equal("countdown", resumeResult.Mode);
        var resumingState = await resuming.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.True(resumingState.ResumeAtServerMs - fakeClock.GetUtcNow().ToUnixTimeMilliseconds() >= BreakRequestRules.ResumeCountdownMs);

        fakeClock.Advance(TimeSpan.FromSeconds(4));

        // 3. Lan xin rồi bấm Đi luôn -> sang Away, lỡ 2 phút 31 giây -> quay lại nhận đúng MissedMs.
        await lan.InvokeAsync("RequestBreak", "đi luôn", ct);
        await lan.InvokeAsync("StepAwayFromBreak", ct);
        await awayView.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        fakeClock.Advance(TimeSpan.FromMilliseconds(151_000));
        var backResult = await lan.InvokeAsync<ReturnFromBreakResult>("ReturnFromBreak", ct);
        Assert.True(backResult.Succeeded);
        Assert.Equal("awayReturn", backResult.Mode);
        Assert.Equal(151_000, backResult.MissedMs);
    }

    [Fact]
    public async Task MidRoomSyncPolicySwitchAppliesImmediatelyAcrossConnectedClients()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = factory.WithWebHostBuilder(host => host.ConfigureAppConfiguration((_, cfg) =>
            cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" })));
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phòng Policy", "Minh", null, false, null, null, null),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var lan = Connect(app);
        await using var chi = Connect(app);

        var waitStarted = new TaskCompletionSource<RoomWait>();
        var waitEnded = new TaskCompletionSource<RoomWait>();
        var resumedFromSwitch = new TaskCompletionSource<PlaybackCommand>();
        var switchedToDegrade = new TaskCompletionSource<SyncPolicyChange>();
        var switchedToFree = new TaskCompletionSource<SyncPolicyChange>();
        var switchedBackToWait = new TaskCompletionSource<SyncPolicyChange>();
        var waitPausedForChi = new TaskCompletionSource<RoomWait>();

        chi.On<RoomWait>(RoomHubEvents.RoomWaitChanged, w =>
        {
            if (w.Active && w.Waiting.Any(v => v.DisplayName == "Lan"))
            {
                waitStarted.TrySetResult(w);
            }
            else if (!w.Active && w.EndReason == WaitEndReasons.Cancelled)
            {
                waitEnded.TrySetResult(w);
            }
            else if (w.Active && w.Waiting.Any(v => v.DisplayName == "Chi"))
            {
                waitPausedForChi.TrySetResult(w);
            }
        });
        chi.On<SyncPolicyChange>(RoomHubEvents.SyncPolicyChanged, p =>
        {
            if (p.Policy == SyncPolicies.DegradeThenSkip)
            {
                switchedToDegrade.TrySetResult(p);
            }
            else if (p.Policy == SyncPolicies.Free)
            {
                switchedToFree.TrySetResult(p);
            }
            else if (p.Policy == SyncPolicies.WaitForAll)
            {
                switchedBackToWait.TrySetResult(p);
            }
        });
        lan.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c =>
        {
            if (waitStarted.Task.IsCompleted && c.Kind == PlaybackCommandKind.Play)
            {
                resumedFromSwitch.TrySetResult(c);
            }
        });

        await host.StartAsync(ct);
        await lan.StartAsync(ct);
        await chi.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);
        await lan.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Lan", null, ct);
        await chi.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Chi", null, ct);
        await host.InvokeAsync("Play", ct);

        var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await lan.InvokeAsync("ReportViewerEvent", new ViewerEventReport(ViewerEventKinds.StateChanged, ts, ViewerStates.Lagging, null, null), ct);
        await waitStarted.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        // Đổi sang Degrade then Skip khi đang chờ Lan -> đợt chờ kết thúc, phòng chạy tiếp, cả phòng được báo.
        await host.InvokeAsync("SetSyncPolicy", SyncPolicies.DegradeThenSkip, ct);
        var degradeNotice = await switchedToDegrade.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Minh", degradeNotice.ChangedBy);
        var closedWait = await waitEnded.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.False(closedWait.Active);
        await resumedFromSwitch.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        // Chi đang Lagging ở Free -> đổi sang Wait for All -> phòng chờ Chi ngay lập tức.
        await host.InvokeAsync("SetSyncPolicy", SyncPolicies.Free, ct);
        await switchedToFree.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        await lan.InvokeAsync("ReportViewerEvent", new ViewerEventReport(ViewerEventKinds.StateChanged, ts + 100, ViewerStates.InSync, null, null), ct);
        await chi.InvokeAsync("ReportViewerEvent", new ViewerEventReport(ViewerEventKinds.StateChanged, ts + 100, ViewerStates.Lagging, null, null), ct);

        await host.InvokeAsync("SetSyncPolicy", SyncPolicies.WaitForAll, ct);
        var backNotice = await switchedBackToWait.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Minh", backNotice.ChangedBy);
        var rewaited = await waitPausedForChi.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Single(rewaited.Waiting, w => w.DisplayName == "Chi");
    }

    [Fact]
    public async Task LiveWaitForAllAccumulatesDelayAndHostCanJumpAllClientsToLive()
    {
        var ct = TestContext.Current.CancellationToken;
        var fakeClock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000));
        await using var app = factory.WithWebHostBuilder(host =>
        {
            host.ConfigureAppConfiguration((_, cfg) =>
                cfg.AddInMemoryCollection(new Dictionary<string, string?> { ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret" }));
            host.ConfigureServices(services => services.AddSingleton<TimeProvider>(fakeClock));
        });
        using var http = app.CreateClient();
        var created = await http.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest(
                "test-admin-secret",
                "Phòng Live",
                "Minh",
                null,
                false,
                null,
                null,
                null,
                null,
                null,
                SourceKinds.HostScreen,
                null,
                PlayoutPriorities.Synchronized,
                null,
                SyncPolicies.WaitForAll),
            ct);
        var room = (await created.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;

        await using var host = Connect(app);
        await using var lan = Connect(app);
        var livePaused = new TaskCompletionSource<RoomLiveState>();
        var liveResumedWithDelay = new TaskCompletionSource<RoomLiveState>();
        var liveCleared = new TaskCompletionSource<RoomLiveState>();
        var lanSeekToLive = new TaskCompletionSource<PlaybackCommand>();
        var liveNotice = new TaskCompletionSource<RoomNotice>();

        lan.On<RoomLiveState>(RoomHubEvents.LiveStateChanged, ls =>
        {
            if (ls.IsLive && ls.Paused)
            {
                livePaused.TrySetResult(ls);
            }
            else if (ls.IsLive && !ls.Paused && ls.AccumulatedDelayMs > 0)
            {
                liveResumedWithDelay.TrySetResult(ls);
            }
            else if (ls.IsLive && !ls.Paused && ls.AccumulatedDelayMs == 0 && liveResumedWithDelay.Task.IsCompleted)
            {
                liveCleared.TrySetResult(ls);
            }
        });
        lan.On<PlaybackCommand>(RoomHubEvents.PlaybackCommand, c =>
        {
            if (c.Kind == PlaybackCommandKind.Seek)
            {
                lanSeekToLive.TrySetResult(c);
            }
        });
        lan.On<RoomNotice>(RoomHubEvents.RoomNotice, n =>
        {
            if (n.Kind == RoomNoticeKinds.ReturnedToLive)
            {
                liveNotice.TrySetResult(n);
            }
        });

        await host.StartAsync(ct);
        await lan.StartAsync(ct);
        await host.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Minh", room.HostToken, ct);
        var lanSnap = await lan.InvokeAsync<RoomSnapshot>("JoinRoom", room.Room.InviteCode, "Lan", null, ct);
        Assert.True(lanSnap.LiveState!.IsLive);

        await host.InvokeAsync("Play", ct);
        fakeClock.Advance(TimeSpan.FromSeconds(5));
        await lan.InvokeAsync(
            "ReportViewerEvent",
            new ViewerEventReport(ViewerEventKinds.StateChanged, fakeClock.GetUtcNow().ToUnixTimeMilliseconds(), ViewerStates.Lagging, null, null),
            ct);
        await livePaused.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);

        fakeClock.Advance(TimeSpan.FromSeconds(4));
        await lan.InvokeAsync(
            "ReportViewerEvent",
            new ViewerEventReport(ViewerEventKinds.StateChanged, fakeClock.GetUtcNow().ToUnixTimeMilliseconds(), ViewerStates.InSync, null, null),
            ct);
        var delayed = await liveResumedWithDelay.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(4_000, delayed.AccumulatedDelayMs);

        // Khách không được gọi JumpToLive.
        var notHost = await Assert.ThrowsAsync<HubException>(() => lan.InvokeAsync("JumpToLive", ct));
        Assert.Contains("not_host", notHost.Message, StringComparison.Ordinal);

        // Host đưa cả phòng về gần live -> cả phòng nhảy cóc, xoá độ trễ cộng dồn và nhận thông báo.
        fakeClock.Advance(TimeSpan.FromSeconds(5));
        await host.InvokeAsync("JumpToLive", ct);
        await lanSeekToLive.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        var cleared = await liveCleared.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal(0, cleared.AccumulatedDelayMs);
        var notice = await liveNotice.Task.WaitAsync(TimeSpan.FromSeconds(5), ct);
        Assert.Equal("Minh", notice.ActorName);
        Assert.Equal("4000", notice.Detail);
    }

    private static HubConnection Connect(WebApplicationFactory<Program> app) =>
        new HubConnectionBuilder()
            .WithUrl(new Uri(app.Server.BaseAddress, "/hubs/room"), options =>
            {
                options.HttpMessageHandlerFactory = _ => app.Server.CreateHandler();
                options.Transports = HttpTransportType.LongPolling;
            })
            .Build();
}
