namespace Beko.Server.Contracts;

// Contract web ↔ coordinator (docs/research/service-boundary.md); đổi cùng web/src/lib/contracts.ts.

// Số thực ms: cắt xuống số nguyên ms làm offset lệch trung bình −0,5 ms (client-playback-sync.md, câu hỏi mở 5).
public sealed record ClockPong(double ClientSendMs, double ServerReceiveMs, double ServerSendMs);

// Mốc playhead (ADR 0001): vị trí lúc t = PositionMs + (t − AtServerMs) khi Playing.
public sealed record Anchor(long PositionMs, long AtServerMs, bool Playing);

public static class PlaybackCommandKind
{
    public const string Play = "play";
    public const string Pause = "pause";
    public const string Seek = "seek";
}

// Seq tăng dần trong một Room: Viewer bỏ lệnh cũ tới sau lệnh mới.
public sealed record PlaybackCommand(string Kind, Anchor Anchor, string IssuedBy, long Seq, long LeadMs);

public sealed record RoomSnapshot(string RoomId, string Name, Anchor Anchor, long Seq, string ViewerId);

// Viewer báo mẫu clock đã lọc (RTT nhỏ nhất trong 16) và RTT lớn nhất gần đây (để chọn lead time của lệnh).
public sealed record ClockReport(double OffsetMs, double RttMs, double MaxRttMs, int SampleCount);

public static class RoomHubEvents
{
    public const string PlaybackCommand = "PlaybackCommand";
}

public sealed record CoordinatorHealth(MediaHealth? Media, double? MediaRttMs, string? MediaError);
