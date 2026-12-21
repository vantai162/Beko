using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class RoomIdentityTests
{
    [Fact]
    public void AddsNumericSuffixWhenDisplayNameCollidesCaseInsensitively()
    {
        Assert.Equal("Lan", RoomIdentity.ResolveUniqueDisplayName("  Lan ", []));
        Assert.Equal("lan (2)", RoomIdentity.ResolveUniqueDisplayName("lan", ["Lan"]));
        Assert.Equal("Lan (3)", RoomIdentity.ResolveUniqueDisplayName("Lan", ["Lan", "lan (2)"]));
        Assert.Equal("Viewer", RoomIdentity.ResolveUniqueDisplayName("   ", []));
        Assert.Equal("Viewer (2)", RoomIdentity.ResolveUniqueDisplayName(null, ["Viewer"]));
    }
}
