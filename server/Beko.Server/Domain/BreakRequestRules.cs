namespace Beko.Server.Domain;

public static class BreakPhases
{
    public const string None = "none";
    public const string Requested = "requested";
    public const string PausedWaiting = "pausedWaiting";
    public const string Resuming = "resuming";
}

public static class BreakEndReasons
{
    public const string Returned = "returned";
    public const string Resumed = "resumed";
    public const string ResumedEarly = "resumedEarly";
    public const string Cancelled = "cancelled";
    public const string SteppedAway = "steppedAway";
}

public static class BreakRequestRules
{
    // Lựa chọn UX (sync-policy.md mục 22, Gợi ý cho team): "Tôi quay lại rồi" chạy lại bằng lệnh hẹn giờ có đếm ngược 3-2-1 (3 s).
    public const long ResumeCountdownMs = 3_000;

    // Lựa chọn UX: giới hạn độ dài lời nhắn xin nghỉ hiển thị gọn trên thanh Break Request.
    public const int MaxBreakNoteLength = 80;

    public static bool CanRunEarlyOrCancel(string playbackControl, bool isHost, bool isRequester, bool allowRequester) =>
        (allowRequester && isRequester) || WaitForAllRules.CanControlPlayback(playbackControl, isHost);
}

// State machine thuần cho Break Request trong một Room (sync-policy.md mục 20-23). Không I/O, nhận giờ server.
public sealed class RoomBreakTracker
{
    private readonly List<string> _willingViewerIds = [];
    private readonly Dictionary<string, SteppedAwaySession> _steppedAway = new(StringComparer.Ordinal);

    public sealed record SteppedAwaySession(long StartedAtMediaMs, long StartedAtServerMs);

    public bool Active => Phase is BreakPhases.Requested or BreakPhases.PausedWaiting or BreakPhases.Resuming;

    public string Phase { get; private set; } = BreakPhases.None;

    public string? RequesterViewerId { get; private set; }

    public string? Note { get; private set; }

    public long? RequestedAtMs { get; private set; }

    public long? PausedAtMs { get; private set; }

    public long? ResumeAtMs { get; private set; }

    public IReadOnlyList<string> WillingViewerIds => _willingViewerIds;

    public bool IsSteppedAway(string viewerId) => _steppedAway.ContainsKey(viewerId);

    public bool Start(string viewerId, string? note, long nowMs)
    {
        if (Active)
        {
            return false;
        }

        _steppedAway.Remove(viewerId);
        Phase = BreakPhases.Requested;
        RequesterViewerId = viewerId;
        var trimmed = note?.Trim();
        Note = string.IsNullOrEmpty(trimmed)
            ? null
            : trimmed.Length <= BreakRequestRules.MaxBreakNoteLength
                ? trimmed
                : trimmed[..BreakRequestRules.MaxBreakNoteLength].TrimEnd();
        RequestedAtMs = nowMs;
        PausedAtMs = null;
        ResumeAtMs = null;
        _willingViewerIds.Clear();
        return true;
    }

    // Tín hiệu sẵn sàng chờ ("👍 dừng ở đoạn lắng"): chỉ thêm người bấm vào danh sách, không đổi playhead hay Playback Control.
    public bool Acknowledge(string viewerId)
    {
        if (!Active || _willingViewerIds.Contains(viewerId))
        {
            return false;
        }

        _willingViewerIds.Add(viewerId);
        return true;
    }

    public bool OnRoomPaused(long pausedAtServerMs)
    {
        if (Phase != BreakPhases.Requested)
        {
            return false;
        }

        Phase = BreakPhases.PausedWaiting;
        PausedAtMs = pausedAtServerMs;
        ResumeAtMs = null;
        return true;
    }

    public bool BeginCountdown(long resumeAtServerMs)
    {
        if (Phase != BreakPhases.PausedWaiting)
        {
            return false;
        }

        Phase = BreakPhases.Resuming;
        ResumeAtMs = resumeAtServerMs;
        return true;
    }

    public bool ExpireCountdown(long nowMs)
    {
        if (Phase != BreakPhases.Resuming || ResumeAtMs is not { } resumeAt || nowMs < resumeAt)
        {
            return false;
        }

        Clear();
        return true;
    }

    public void RecordStepAway(string viewerId, long mediaPositionMs, long nowMs)
    {
        _steppedAway[viewerId] = new SteppedAwaySession(Math.Max(0, mediaPositionMs), nowMs);
        if (string.Equals(RequesterViewerId, viewerId, StringComparison.Ordinal))
        {
            Clear();
        }
    }

    public long? CompleteReturnFromAway(string viewerId, long currentMediaPositionMs)
    {
        if (!_steppedAway.Remove(viewerId, out var session))
        {
            return null;
        }

        return Math.Max(0, currentMediaPositionMs - session.StartedAtMediaMs);
    }

    public void RemoveViewer(string viewerId)
    {
        _steppedAway.Remove(viewerId);
        _willingViewerIds.RemoveAll(id => string.Equals(id, viewerId, StringComparison.Ordinal));
        if (string.Equals(RequesterViewerId, viewerId, StringComparison.Ordinal))
        {
            Clear();
        }
    }

    public void Clear()
    {
        Phase = BreakPhases.None;
        RequesterViewerId = null;
        Note = null;
        RequestedAtMs = null;
        PausedAtMs = null;
        ResumeAtMs = null;
        _willingViewerIds.Clear();
    }
}
