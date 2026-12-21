using Beko.Server.Contracts;

namespace Beko.Server.Domain;

// Mốc playhead của Room (ADR 0001). Mọi lệnh là một mốc mới có AtServerMs ở tương lai; vị trí lúc t ngoại suy từ mốc.
public static class Playhead
{
    public static Anchor Initial(long nowMs) => new(0, nowMs, Playing: false);

    public static long PositionAt(Anchor anchor, long serverMs) =>
        anchor.Playing ? anchor.PositionMs + (serverMs - anchor.AtServerMs) : anchor.PositionMs;

    public static Anchor? Play(Anchor current, long atServerMs) =>
        current.Playing ? null : new Anchor(PositionAt(current, atServerMs), atServerMs, Playing: true);

    // Vị trí dừng tính tại mốc, nên mọi Viewer dừng ở cùng một frame dù lệnh tới họ lúc nào.
    public static Anchor? Pause(Anchor current, long atServerMs) =>
        current.Playing ? new Anchor(PositionAt(current, atServerMs), atServerMs, Playing: false) : null;

    public static Anchor Seek(Anchor current, long atServerMs, long positionMs) =>
        new(Math.Max(0, positionMs), atServerMs, current.Playing);
}

// Lead time của lệnh hẹn giờ: lệnh phải tới Viewer chậm nhất trước mốc.
public static class CommandLead
{
    // service-boundary.md: CommandLeadTime = max(2 × RTT cao nhất, 500 ms), theo Jellyfin (2 × ping cao nhất).
    // 500 ms đủ cho preroll: seek lúc đang dừng ~200–265 ms trên Chrome 159 (client-playback-sync.md mục 3).
    public const long MinCommandLeadMs = 500;
    public const double CommandLeadRttFactor = 2;

    // Lựa chọn UX: bấm play không chờ quá 3 s vì một Viewer mạng rất tệ; Viewer đó nhận lệnh trễ và Drift Correction
    // kéo về (Host không đi trước, nhưng cả phòng cũng không bị một người kéo chậm vô hạn).
    public const long MaxCommandLeadMs = 3000;

    public static long LeadMs(IEnumerable<double> viewerRttsMs)
    {
        var worstRttMs = viewerRttsMs.DefaultIfEmpty(0).Max();
        var leadMs = (long)Math.Ceiling(CommandLeadRttFactor * worstRttMs);
        return Math.Clamp(leadMs, MinCommandLeadMs, MaxCommandLeadMs);
    }
}

// Sai số clock sync của một Viewer: offset ước lượng đúng trong θ ± δ/2 (RFC 5905 §8), δ là RTT của mẫu đã chọn.
public static class ClockQuality
{
    // Lựa chọn: nửa mục tiêu p99 Skew 90 ms của (Client Playback, Media File) (client-playback-sync.md). Trên mức này
    // riêng sai số đồng hồ đã có thể ăn hết ngân sách Skew, nên log cảnh báo.
    public const double ClockErrorBoundWarnMs = 45;

    public static double ErrorBoundMs(double rttMs) => Math.Max(0, rttMs) / 2;

    public static bool IsWithinBudget(double rttMs) => ErrorBoundMs(rttMs) <= ClockErrorBoundWarnMs;
}

public static class EpochMs
{
    // Giữ phần lẻ ms (độ phân giải tick 100 ns); ToUnixTimeMilliseconds cắt xuống số nguyên.
    public static double Precise(DateTimeOffset time) => (time - DateTimeOffset.UnixEpoch).TotalMilliseconds;
}
