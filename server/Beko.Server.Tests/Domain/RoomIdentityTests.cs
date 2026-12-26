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

    [Fact]
    public void HashesViewerTokenToLowercaseSha256Hex()
    {
        var hash1 = RoomIdentity.HashViewerToken("secret-viewer-token");
        var hash2 = RoomIdentity.HashViewerToken("secret-viewer-token");
        var other = RoomIdentity.HashViewerToken("other-viewer-token");

        Assert.Equal(64, hash1.Length);
        Assert.Equal(hash1, hash1.ToLowerInvariant());
        Assert.Equal(hash1, hash2);
        Assert.NotEqual(hash1, other);
        Assert.True(RoomIdentity.FixedTimeHashEquals(hash1, hash2));
        Assert.False(RoomIdentity.FixedTimeHashEquals(hash1, other));
    }
}
