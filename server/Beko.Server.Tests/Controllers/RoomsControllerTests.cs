using System.Net;
using System.Net.Http.Json;
using Beko.Server.Contracts;
using Beko.Server.Controllers;
using Beko.Server.Domain;
using Beko.Server.Services;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;

namespace Beko.Server.Tests.Controllers;

public sealed class RoomsControllerTests(BekoAppFactory factory) : IClassFixture<BekoAppFactory>
{
    private WebApplicationFactory<Program> CreateConfiguredFactory(
        FakeTimeProvider? clock = null,
        IReadOnlyDictionary<string, string?>? settings = null)
    {
        var envValues = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["BEKO_ADMIN_PASSWORD"] = "test-admin-secret",
            ["BEKO_MAX_HEIGHT"] = "1080",
            ["BEKO_MAX_FPS"] = "60",
            ["BEKO_MAX_ENCODE_SLOTS"] = "4",
            ["BEKO_SERVER_UPLOAD_MBPS"] = "100",
            ["BEKO_MAX_ROOMS"] = "3",
        };
        if (settings is not null)
        {
            foreach (var kv in settings)
            {
                envValues[kv.Key] = kv.Value;
            }
        }

        return factory.WithWebHostBuilder(host =>
        {
            host.ConfigureAppConfiguration((_, cfg) => cfg.AddInMemoryCollection(envValues));
            if (clock is not null)
            {
                host.ConfigureTestServices(services =>
                {
                    services.RemoveAll<TimeProvider>();
                    services.AddSingleton<TimeProvider>(clock);
                });
            }
        });
    }

    [Fact]
    public async Task HostSetsTheWaitTimeoutWhenCreatingTheRoomWithinBounds()
    {
        var ct = TestContext.Current.CancellationToken;
        using var configuredFactory = CreateConfiguredFactory();
        using var client = configuredFactory.CreateClient();

        var tooShort = await client.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null, WaitForAllRules.MinTimeoutMs - 1),
            ct);
        var ok = await client.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null, 30_000),
            ct);
        var standard = await client.PostAsJsonAsync(
            "/api/rooms",
            new CreateRoomRequest("test-admin-secret", "Phim", "Host", null, false, null, null, null),
            ct);

        Assert.Equal(HttpStatusCode.BadRequest, tooShort.StatusCode);
        Assert.Equal("invalid_wait_timeout", (await tooShort.Content.ReadFromJsonAsync<ApiErrorResponse>(ct))!.Code);
        Assert.Equal(30_000, (await ok.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!.Room.WaitTimeoutMs);
        Assert.Equal(
            WaitForAllRules.DefaultTimeoutMs,
            (await standard.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!.Room.WaitTimeoutMs);
    }

    [Fact]
    public async Task RejectsRoomCreationWhenAdminPasswordIsMissingFromInstanceConfig()
    {
        using var configuredFactory = CreateConfiguredFactory(
            settings: new Dictionary<string, string?>(StringComparer.Ordinal) { ["BEKO_ADMIN_PASSWORD"] = "" });
        using var client = configuredFactory.CreateClient();
        var ct = TestContext.Current.CancellationToken;

        var overview = await client.GetFromJsonAsync<InstanceOverview>(new Uri("/api/instance", UriKind.Relative), ct);
        Assert.NotNull(overview);
        Assert.False(overview.AdminPasswordConfigured);

        var response = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest("anything", "Phòng A", "Minh", null, true, null, null, null),
            ct);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
    }

    [Fact]
    public async Task EnforcesRateLimitOnWrongAdminPasswordAndUnlocksAfterCooldown()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000));
        using var configuredFactory = CreateConfiguredFactory(clock);
        using var client = configuredFactory.CreateClient();
        var ct = TestContext.Current.CancellationToken;

        for (var i = 1; i <= InstanceDefaults.AdminMaxFailedAttempts; i++)
        {
            var fail = await client.PostAsJsonAsync(
                new Uri("/api/rooms", UriKind.Relative),
                new CreateRoomRequest("wrong-pass", "Phòng A", "Minh", null, true, null, null, null),
                ct);

            var expectedStatus = i < InstanceDefaults.AdminMaxFailedAttempts
                ? HttpStatusCode.Unauthorized
                : HttpStatusCode.TooManyRequests;
            Assert.Equal(expectedStatus, fail.StatusCode);

            var err = await fail.Content.ReadFromJsonAsync<ApiErrorResponse>(ct);
            Assert.NotNull(err);
            Assert.Equal(InstanceDefaults.AdminMaxFailedAttempts - i, err.RemainingAttempts);
        }

        // Trong thời gian khoá tạm, nhập đúng mật khẩu vẫn bị từ chối với 429 + Retry-After.
        clock.Advance(TimeSpan.FromMinutes(2));
        var blockedRightPass = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest("test-admin-secret", "Phòng A", "Minh", null, true, null, null, null),
            ct);
        Assert.Equal(HttpStatusCode.TooManyRequests, blockedRightPass.StatusCode);
        Assert.True(blockedRightPass.Headers.Contains("Retry-After"));

        // Hết thời gian khoá -> tạo phòng thành công và người tạo là Host.
        clock.Advance(TimeSpan.FromMilliseconds(InstanceDefaults.AdminLockoutDurationMs));
        var ok = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest("test-admin-secret", "Phòng A", "Minh", null, true, null, null, null),
            ct);
        Assert.Equal(HttpStatusCode.Created, ok.StatusCode);

        var created = await ok.Content.ReadFromJsonAsync<CreateRoomResponse>(ct);
        Assert.NotNull(created);
        Assert.Equal("Minh", created.Room.HostDisplayName);
        Assert.NotEmpty(created.Room.HostViewerId);
        Assert.NotEmpty(created.HostToken);
        Assert.NotNull(created.AdminSession);
    }

    [Fact]
    public async Task ReusesRememberedAdminSessionWithoutReenteringPasswordAndRejectsCorruptToken()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000));
        using var configuredFactory = CreateConfiguredFactory(clock);
        using var client = configuredFactory.CreateClient();
        var ct = TestContext.Current.CancellationToken;

        var firstResponse = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest("test-admin-secret", "Phòng 1", "Lan", null, RememberAdmin: true, null, null, null),
            ct);
        Assert.Equal(HttpStatusCode.Created, firstResponse.StatusCode);
        var first = await firstResponse.Content.ReadFromJsonAsync<CreateRoomResponse>(ct);
        Assert.NotNull(first?.AdminSession);

        // Kiểm tra endpoint verify session với token đã nhớ.
        using var sessionReq = new HttpRequestMessage(HttpMethod.Get, new Uri("/api/admin/session", UriKind.Relative));
        sessionReq.Headers.Add(InstanceController.AdminTokenHeaderName, first.AdminSession.Token);
        var sessionRes = await client.SendAsync(sessionReq, ct);
        Assert.Equal(HttpStatusCode.OK, sessionRes.StatusCode);

        // Dùng token đã nhớ để tạo phòng thứ 2 mà không cần nhập lại admin password.
        using var secondReq = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/rooms", UriKind.Relative));
        secondReq.Headers.Add(InstanceController.AdminTokenHeaderName, first.AdminSession.Token);
        secondReq.Content = JsonContent.Create(
            new CreateRoomRequest(null, "Phòng 2", "Lan", first.HostToken, RememberAdmin: true, 720, 30, 15));
        var secondResponse = await client.SendAsync(secondReq, ct);
        Assert.Equal(HttpStatusCode.Created, secondResponse.StatusCode);

        // Xoá hoặc giả mạo token -> bị từ chối.
        using var badReq = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/rooms", UriKind.Relative));
        badReq.Headers.Add(InstanceController.AdminTokenHeaderName, "tampered.token.value");
        badReq.Content = JsonContent.Create(
            new CreateRoomRequest(null, "Phòng 3", "Lan", null, RememberAdmin: false, null, null, null));
        var badRes = await client.SendAsync(badReq, ct);
        Assert.Equal(HttpStatusCode.Unauthorized, badRes.StatusCode);
    }

    [Fact]
    public async Task RunsMultipleConcurrentRoomsSharingInstanceQualityCeilingAndServerUploadBudget()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_765_000_000_000));
        using var configuredFactory = CreateConfiguredFactory(clock);
        using var client = configuredFactory.CreateClient();
        var ct = TestContext.Current.CancellationToken;

        // Room vượt Quality Ceiling của instance (1080p / 60 fps) phải bị từ chối kèm lý do.
        var overCeilingRes = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest("test-admin-secret", "Phòng 4K", "Minh", null, true, 2160, 60, 10),
            ct);
        Assert.Equal(HttpStatusCode.BadRequest, overCeilingRes.StatusCode);
        var ceilingErr = await overCeilingRes.Content.ReadFromJsonAsync<ApiErrorResponse>(ct);
        Assert.Equal("ceiling_exceeded", ceilingErr?.Code);

        // Mở Room 1 (1080p, giữ chỗ 45 Mbit/s) và Room 2 (720p, giữ chỗ 35 Mbit/s) chạy cùng lúc trên một instance.
        var room1Res = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest("test-admin-secret", "Phòng Phim", "Minh", null, true, 1080, 60, 45),
            ct);
        Assert.Equal(HttpStatusCode.Created, room1Res.StatusCode);
        var room1 = await room1Res.Content.ReadFromJsonAsync<CreateRoomResponse>(ct);
        Assert.NotNull(room1?.AdminSession);

        using var room2Req = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/rooms", UriKind.Relative));
        room2Req.Headers.Add(InstanceController.AdminTokenHeaderName, room1.AdminSession.Token);
        room2Req.Content = JsonContent.Create(
            new CreateRoomRequest(null, "Phòng Anime", "Hoa", null, true, 720, 24, 35));
        var room2Res = await client.SendAsync(room2Req, ct);
        Assert.Equal(HttpStatusCode.Created, room2Res.StatusCode);
        var room2 = await room2Res.Content.ReadFromJsonAsync<CreateRoomResponse>(ct);
        Assert.NotNull(room2);

        // Hai Room đang cùng dùng 45 + 35 = 80 / 100 Mbit/s upload của instance.
        var overviewAfterTwo = await client.GetFromJsonAsync<InstanceOverview>(new Uri("/api/instance", UriKind.Relative), ct);
        Assert.NotNull(overviewAfterTwo);
        Assert.Equal(2, overviewAfterTwo.Usage.ActiveRoomCount);
        Assert.Equal(80, overviewAfterTwo.Usage.UsedUploadMbps);
        Assert.Equal(20, overviewAfterTwo.Usage.RemainingUploadMbps);

        // Room 3 xin giữ 25 Mbit/s -> vượt phần upload còn lại (20 Mbit/s) của ngân sách chung.
        using var room3Req = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/rooms", UriKind.Relative));
        room3Req.Headers.Add(InstanceController.AdminTokenHeaderName, room1.AdminSession.Token);
        room3Req.Content = JsonContent.Create(
            new CreateRoomRequest(null, "Phòng Lỗi", "Tâm", null, false, 720, 24, 25));
        var room3Res = await client.SendAsync(room3Req, ct);
        Assert.Equal(HttpStatusCode.Conflict, room3Res.StatusCode);
        var uploadErr = await room3Res.Content.ReadFromJsonAsync<ApiErrorResponse>(ct);
        Assert.Equal("instance_upload_budget_exceeded", uploadErr?.Code);

        // Kiểm tra tài nguyên phát và encode slot dùng chung giữa Room 1 và Room 2 trực tiếp qua Coordinator service.
        var coordinator = configuredFactory.Services.GetRequiredService<InstanceCoordinatorService>();
        var allocRoom1 = coordinator.AllocateRoomResources(room1.Room.RoomId, additionalUploadMbps: 55, additionalEncodeSlots: 3);
        Assert.True(allocRoom1.Succeeded);

        // Đã dùng max(45,55)=55 + 35 = 90 Mbit/s upload và 3/4 encode slots.
        var allocRoom2TooManySlots = coordinator.AllocateRoomResources(room2.Room.RoomId, additionalUploadMbps: 10, additionalEncodeSlots: 2);
        Assert.False(allocRoom2TooManySlots.Succeeded);
        Assert.Equal("instance_encode_slots_exceeded", allocRoom2TooManySlots.Error?.Code);

        // Room 2 lấy đúng 1 slot và +5 Mbit/s còn lại -> thành công (tổng 95/100 Mbit/s, 4/4 slots).
        var allocRoom2Ok = coordinator.AllocateRoomResources(room2.Room.RoomId, additionalUploadMbps: 40, additionalEncodeSlots: 1);
        Assert.True(allocRoom2Ok.Succeeded);

        var overviewFull = coordinator.GetOverview();
        Assert.Equal(95, overviewFull.Usage.UsedUploadMbps);
        Assert.Equal(4, overviewFull.Usage.UsedEncodeSlots);

        // Đóng Room 1 -> giải phóng toàn bộ upload & encode slot cho Room 2 / Room 3.
        Assert.True(coordinator.CloseRoom(room1.Room.RoomId));
        var overviewAfterClose = coordinator.GetOverview();
        Assert.Equal(1, overviewAfterClose.Usage.ActiveRoomCount);
        Assert.Equal(40, overviewAfterClose.Usage.UsedUploadMbps);
        Assert.Equal(1, overviewAfterClose.Usage.UsedEncodeSlots);
    }

    [Fact]
    public async Task SingleExtraEncodeSlotSharesTheRunningVariantInsteadOfBlockingTheViewer()
    {
        var ct = TestContext.Current.CancellationToken;
        using var configuredFactory = CreateConfiguredFactory();
        using var client = configuredFactory.CreateClient();

        var roomRes = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest("test-admin-secret", "Phòng Phim", "Minh", null, false, 1080, 60, 10),
            ct);
        var room = await roomRes.Content.ReadFromJsonAsync<CreateRoomResponse>(ct);
        Assert.NotNull(room);

        var coordinator = configuredFactory.Services.GetRequiredService<InstanceCoordinatorService>();
        Assert.True(coordinator.AllocateRoomResources(room.Room.RoomId, additionalUploadMbps: 10, additionalEncodeSlots: 4).Succeeded);
        Assert.Equal(0, coordinator.GetOverview().Usage.RemainingEncodeSlots);

        // Hết slot: Viewer đến sau được dùng chung Variant đang chạy, không bị chặn, không phải chờ.
        var shared = coordinator.AllocateRoomResources(room.Room.RoomId, additionalUploadMbps: 0, additionalEncodeSlots: 1);

        Assert.True(shared.Succeeded);
        Assert.NotNull(shared.Sharing);
        Assert.Equal(EncodeSharingActions.ShareRunningVariant, shared.Sharing.Action);
        Assert.Equal(EncodeSlotSharingPolicy.ReasonServerLoad, shared.Sharing.Reason);
        Assert.Equal(4, coordinator.GetOverview().Usage.UsedEncodeSlots);
    }

    [Fact]
    public async Task BulkEncodeSlotRequestStillFailsButExplainsWhatHappensInstead()
    {
        var ct = TestContext.Current.CancellationToken;
        using var configuredFactory = CreateConfiguredFactory();
        using var client = configuredFactory.CreateClient();

        var roomRes = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest("test-admin-secret", "Phòng Phim", "Minh", null, false, 1080, 60, 10),
            ct);
        var room = await roomRes.Content.ReadFromJsonAsync<CreateRoomResponse>(ct);
        Assert.NotNull(room);

        var coordinator = configuredFactory.Services.GetRequiredService<InstanceCoordinatorService>();
        Assert.True(coordinator.AllocateRoomResources(room.Room.RoomId, additionalUploadMbps: 10, additionalEncodeSlots: 4).Succeeded);

        var tooMany = coordinator.AllocateRoomResources(room.Room.RoomId, additionalUploadMbps: 0, additionalEncodeSlots: 2);

        Assert.False(tooMany.Succeeded);
        Assert.Equal("instance_encode_slots_exceeded", tooMany.Error?.Code);
        Assert.NotNull(tooMany.Sharing);
        Assert.NotEqual(EncodeSharingActions.None, tooMany.Sharing.Action);
    }

    [Fact]
    public async Task CreatesRoomsWithValidSourceAndDeliveryModeAndRejectsFixedModeViolations()
    {
        var ct = TestContext.Current.CancellationToken;
        using var configuredFactory = CreateConfiguredFactory();
        using var client = configuredFactory.CreateClient();

        // Media File cho chọn cả Client Playback lẫn Server Stream.
        var mediaServerStream = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest(
                "test-admin-secret",
                "Phòng Server Stream",
                "Minh",
                null,
                true,
                null,
                null,
                null,
                null,
                null,
                SourceKinds.MediaFile,
                DeliveryModes.ServerStream,
                null,
                "phim/demo.mkv"),
            ct);
        Assert.Equal(HttpStatusCode.Created, mediaServerStream.StatusCode);
        var createdMedia = await mediaServerStream.Content.ReadFromJsonAsync<CreateRoomResponse>(ct);
        Assert.Equal(SourceKinds.MediaFile, createdMedia!.Room.SourceSpec!.Source);
        Assert.Equal(DeliveryModes.ServerStream, createdMedia.Room.SourceSpec.DeliveryMode);
        Assert.Null(createdMedia.Room.SourceSpec.PlayoutPriority);
        Assert.Equal("phim/demo.mkv", createdMedia.Room.SourceSpec.Target);

        // External URL cố định Client Playback; gửi Server Stream phải bị từ chối kèm lý do.
        using var badExtReq = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/rooms", UriKind.Relative));
        badExtReq.Headers.Add(InstanceController.AdminTokenHeaderName, createdMedia.AdminSession!.Token);
        badExtReq.Content = JsonContent.Create(new CreateRoomRequest(
            null,
            "Phòng URL lỗi",
            "Minh",
            null,
            false,
            null,
            null,
            null,
            null,
            null,
            SourceKinds.ExternalUrl,
            DeliveryModes.ServerStream,
            null,
            "https://youtu.be/abc"));
        var badExtRes = await client.SendAsync(badExtReq, ct);
        Assert.Equal(HttpStatusCode.BadRequest, badExtRes.StatusCode);
        var badExtErr = await badExtRes.Content.ReadFromJsonAsync<ApiErrorResponse>(ct);
        Assert.Equal("invalid_delivery_mode", badExtErr!.Code);

        // Virtual Browser tự cố định Server Stream và mặc định Playout Priority = Synchronized.
        using var vbReq = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/rooms", UriKind.Relative));
        vbReq.Headers.Add(InstanceController.AdminTokenHeaderName, createdMedia.AdminSession.Token);
        vbReq.Content = JsonContent.Create(new CreateRoomRequest(
            null,
            "Phòng VB",
            "Minh",
            null,
            false,
            null,
            null,
            null,
            null,
            null,
            SourceKinds.VirtualBrowser,
            null,
            PlayoutPriorities.Interactive,
            null));
        var vbRes = await client.SendAsync(vbReq, ct);
        Assert.Equal(HttpStatusCode.Created, vbRes.StatusCode);
        var vbRoom = await vbRes.Content.ReadFromJsonAsync<CreateRoomResponse>(ct);
        Assert.Equal(SourceKinds.VirtualBrowser, vbRoom!.Room.SourceSpec!.Source);
        Assert.Equal(DeliveryModes.ServerStream, vbRoom.Room.SourceSpec.DeliveryMode);
        Assert.Equal(PlayoutPriorities.Interactive, vbRoom.Room.SourceSpec.PlayoutPriority);
        Assert.Equal(SyncPolicies.DegradeThenSkip, vbRoom.Room.SyncPolicy);

        // Có thể đặt Sync Policy (gồm Free) và Playback Control lúc tạo Room; nhưng Interactive không cho chọn Wait for All.
        using var interactiveWaitErrReq = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/rooms", UriKind.Relative));
        interactiveWaitErrReq.Headers.Add(InstanceController.AdminTokenHeaderName, createdMedia.AdminSession.Token);
        interactiveWaitErrReq.Content = JsonContent.Create(new CreateRoomRequest(
            null,
            "Phòng Interactive Lỗi",
            "Minh",
            null,
            false,
            null,
            null,
            null,
            null,
            PlaybackControls.HostOnly,
            SourceKinds.HostScreen,
            null,
            PlayoutPriorities.Interactive,
            null,
            SyncPolicies.WaitForAll));
        var interactiveWaitErrRes = await client.SendAsync(interactiveWaitErrReq, ct);
        Assert.Equal(HttpStatusCode.BadRequest, interactiveWaitErrRes.StatusCode);
        Assert.Equal("wait_for_all_locked_interactive", (await interactiveWaitErrRes.Content.ReadFromJsonAsync<ApiErrorResponse>(ct))!.Code);

        using var customFreeReq = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/rooms", UriKind.Relative));
        customFreeReq.Headers.Add(InstanceController.AdminTokenHeaderName, createdMedia.AdminSession.Token);
        customFreeReq.Content = JsonContent.Create(new CreateRoomRequest(
            null,
            "Phòng Đối Chứng",
            "Minh",
            null,
            false,
            720,
            30,
            10,
            null,
            PlaybackControls.HostOnly,
            SourceKinds.MediaFile,
            DeliveryModes.ClientPlayback,
            null,
            null,
            SyncPolicies.Free));
        var customFreeRes = await client.SendAsync(customFreeReq, ct);
        Assert.Equal(HttpStatusCode.Created, customFreeRes.StatusCode);
        var customRoom = (await customFreeRes.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!.Room;
        Assert.Equal(SyncPolicies.Free, customRoom.SyncPolicy);
        Assert.Equal(PlaybackControls.HostOnly, customRoom.PlaybackControl);
        Assert.Equal(new RoomQualityCeiling(720, 30, 10), customRoom.Ceiling);
    }

    [Theory]
    [InlineData(SourceKinds.MediaFile, SyncPolicies.WaitForAll)]
    [InlineData(SourceKinds.ExternalUrl, SyncPolicies.WaitForAll)]
    [InlineData(SourceKinds.VirtualBrowser, SyncPolicies.DegradeThenSkip)]
    [InlineData(SourceKinds.HostScreen, SyncPolicies.DegradeThenSkip)]
    public async Task CreatesRoomsWithDefaultSyncPolicyMatchingEachSourceKind(string source, string expectedPolicy)
    {
        var ct = TestContext.Current.CancellationToken;
        using var configuredFactory = CreateConfiguredFactory();
        using var client = configuredFactory.CreateClient();

        var response = await client.PostAsJsonAsync(
            new Uri("/api/rooms", UriKind.Relative),
            new CreateRoomRequest(
                "test-admin-secret",
                $"Phòng {source}",
                "Minh",
                null,
                false,
                null,
                null,
                null,
                null,
                null,
                source,
                null,
                null,
                null),
            ct);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var created = (await response.Content.ReadFromJsonAsync<CreateRoomResponse>(ct))!;
        Assert.Equal(expectedPolicy, created.Room.SyncPolicy);
    }
}
