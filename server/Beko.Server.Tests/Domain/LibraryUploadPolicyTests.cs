using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class LibraryUploadPolicyTests
{
    [Theory]
    [InlineData("Phim tối thứ bảy.MKV", true)]
    [InlineData("../ngoai.mp4", false)]
    [InlineData("thu-muc/a.mp4", false)]
    [InlineData("..\\ngoai.mp4", false)]
    [InlineData(".an.mp4", false)]
    [InlineData("a.mp4 ", false)]
    [InlineData("a\n.mp4", false)]
    [InlineData("a.exe", false)]
    [InlineData("khong-duoi", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void OnlyPlainVideoFileNamesAreAccepted(string? name, bool accepted) =>
        Assert.Equal(accepted, LibraryUploadPolicy.NameError(name) is null);

    [Fact]
    public void NameLengthIsCountedInUtf8Bytes()
    {
        Assert.Null(LibraryUploadPolicy.NameError(new string('a', 251) + ".mp4"));
        Assert.NotNull(LibraryUploadPolicy.NameError(new string('ệ', 100) + ".mp4"));
    }

    [Fact]
    public void UploadKeepsReservedSpaceFree()
    {
        Assert.Equal(100, LibraryUploadPolicy.MaxUploadBytes(LibraryUploadPolicy.ReservedFreeBytes + 100));
        Assert.Equal(0, LibraryUploadPolicy.MaxUploadBytes(LibraryUploadPolicy.ReservedFreeBytes - 1));
    }
}
