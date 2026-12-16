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

// ViewerToken: danh tính của trình duyệt, gửi lại khi vào lại để giữ tên và vai trò (sync-policy.md mục 16). Rejoined:
// Viewer này đã ở trong Room trước đó (reconnect), không phải người mới.
public sealed record RoomSnapshot(
    string RoomId,
    string Name,
    Anchor Anchor,
    long Seq,
    string ViewerId,
    string DisplayName,
    bool IsHost,
    bool Rejoined,
    string ViewerToken,
    string SyncPolicy);

// Sync Policy của Room (CONTEXT.md, sync-policy.md mục 2). Free không chống spoil: chỉ để đo đối chứng.
public static class SyncPolicies
{
    public const string WaitForAll = "waitForAll";
    public const string DegradeThenSkip = "degradeThenSkip";
    public const string Free = "free";

    public static readonly IReadOnlySet<string> All =
        new HashSet<string>([WaitForAll, DegradeThenSkip, Free], StringComparer.Ordinal);
}

// Gửi cho cả Room khi Host đổi Sync Policy (sync-policy.md mục 5: cả phòng được báo).
public sealed record SyncPolicyChange(string Policy, string ChangedBy);

// Viewer báo mẫu clock đã lọc (RTT nhỏ nhất trong 16) và RTT lớn nhất gần đây (để chọn lead time của lệnh).
public sealed record ClockReport(double OffsetMs, double RttMs, double MaxRttMs, int SampleCount);

public static class RoomHubEvents
{
    public const string PlaybackCommand = "PlaybackCommand";

    // Danh sách Viewer của Room, gửi cho cả phòng mỗi khi có người vào, mất kết nối hoặc đổi trạng thái.
    public const string RoomViewers = "RoomViewers";

    public const string SyncPolicyChanged = "SyncPolicyChanged";
}

// Trạng thái của một Viewer cho cả phòng thấy (sync-policy.md mục 18). State: inSync, correcting, lagging, joining, away.
// Online = false khi mất kết nối; vào lại bằng token giữ nguyên ViewerId.
public sealed record RoomViewer(string ViewerId, string DisplayName, bool IsHost, string State, bool Online);

public sealed record CoordinatorHealth(MediaHealth? Media, double? MediaRttMs, string? MediaError);

// Một mẫu thời điểm frame lên màn hình (rVFC), giờ server. Gửi theo lô (skew-measurement.md, phương án B).
public sealed record FrameTiming(double MediaTimeMs, double PresentedAtMs);

// Sự kiện do Viewer báo cho timeline: StateChanged (state: inSync, correcting, lagging, joining, away) hoặc
// VariantChanged (variantId, reason: viewer, auto, degrade).
public sealed record ViewerEventReport(string Kind, long AtServerMs, string? State, string? VariantId, string? Reason);

public static class ViewerStates
{
    public const string InSync = "inSync";
    public const string Correcting = "correcting";
    public const string Lagging = "lagging";
    public const string Joining = "joining";
    public const string Away = "away";
}

public static class ViewerEventKinds
{
    public const string StateChanged = "stateChanged";
    public const string VariantChanged = "variantChanged";
}

// Tóm tắt Skew của một Room: phân bố trung bình cửa sổ của cặp Viewer xấu nhất (|ms|).
public sealed record RoomSkewSummary(
    string RoomId,
    long WindowMs,
    int Windows,
    double? WorstPairP50Ms,
    double? WorstPairP99Ms,
    double? WorstPairMaxMs,
    string? LastWorstPair,
    double? LastWorstPairMs);
