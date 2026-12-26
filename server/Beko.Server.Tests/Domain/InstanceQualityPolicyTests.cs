using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class InstanceQualityPolicyTests
{
    private static readonly QualityCeilingSpec DefaultInstanceCeiling = new(
        MaxHeight: 1080,
        MaxFps: 60,
        MaxConcurrentEncodeSlots: 4,
        TotalUploadMbps: 80,
        AllowPreEncode: true);

    [Fact]
    public void RejectsRoomCeilingAboveInstanceCeilingAndClampsOmittedFieldsToInstanceCeiling()
    {
        var defaulted = InstanceQualityPolicy.ResolveRoomCeiling(DefaultInstanceCeiling, null, null, null);
        Assert.True(defaulted.Succeeded);
        Assert.Equal(new RoomQualityCeiling(1080, 60, 0), defaulted.RoomCeiling);

        var narrowed = InstanceQualityPolicy.ResolveRoomCeiling(DefaultInstanceCeiling, 720, 30, 20);
        Assert.True(narrowed.Succeeded);
        Assert.Equal(new RoomQualityCeiling(720, 30, 20), narrowed.RoomCeiling);

        var overHeight = InstanceQualityPolicy.ResolveRoomCeiling(DefaultInstanceCeiling, 2160, 30, 10);
        Assert.False(overHeight.Succeeded);
        Assert.Equal("ceiling_exceeded", overHeight.ErrorCode);

        var overFps = InstanceQualityPolicy.ResolveRoomCeiling(DefaultInstanceCeiling, 720, 120, 10);
        Assert.False(overFps.Succeeded);
        Assert.Equal("ceiling_exceeded", overFps.ErrorCode);
    }

    [Fact]
    public void EnforcesSharedUploadBudgetAcrossConcurrentRooms()
    {
        var createRoom1 = InstanceQualityPolicy.CanCreateRoom(DefaultInstanceCeiling, 4, 0, 0, 50);
        Assert.True(createRoom1.Allowed);

        var createRoom2 = InstanceQualityPolicy.CanCreateRoom(DefaultInstanceCeiling, 4, 1, 50, 25);
        Assert.True(createRoom2.Allowed);

        var createRoom3ExceedsUpload = InstanceQualityPolicy.CanCreateRoom(DefaultInstanceCeiling, 4, 2, 75, 10);
        Assert.False(createRoom3ExceedsUpload.Allowed);
        Assert.Equal("instance_upload_budget_exceeded", createRoom3ExceedsUpload.ErrorCode);
    }
}
