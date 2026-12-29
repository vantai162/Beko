using System.Runtime.InteropServices;
using System.Text;

namespace Beko.Server.Services;

// DriveInfo của .NET nhân số khối với f_bsize thay vì f_frsize. Trên thư mục mount của Docker Desktop hai số này khác nhau
// (1 MiB và 4 KiB), nên nó báo chỗ trống gấp 256 lần thật.
public static class DiskSpace
{
    // Đầu struct statvfs của Linux 64-bit; Size chừa đủ cho phần còn lại (112 byte ở glibc và musl).
    [StructLayout(LayoutKind.Sequential, Size = 256)]
    private struct LinuxStatvfs
    {
        public ulong BlockSize;
        public ulong FragmentSize;
        public ulong Blocks;
        public ulong FreeBlocks;
        public ulong AvailableBlocks;
    }

    [DllImport("libc", EntryPoint = "statvfs", SetLastError = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.SafeDirectories)]
    private static extern int Statvfs(byte[] path, out LinuxStatvfs result);

    public static long AvailableBytes(string path)
    {
        if (!OperatingSystem.IsLinux() || !Environment.Is64BitProcess)
        {
            return new DriveInfo(path).AvailableFreeSpace;
        }

        return Statvfs(Encoding.UTF8.GetBytes(path + '\0'), out var stat) == 0
            ? (long)(stat.AvailableBlocks * stat.FragmentSize)
            : throw new IOException($"statvfs lỗi {Marshal.GetLastPInvokeError()}");
    }
}
