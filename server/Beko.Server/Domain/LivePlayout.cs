using Beko.Server.Contracts;

namespace Beko.Server.Domain;

// Độ trễ cộng dồn so với live của Source live (Virtual Browser / Host Screen) khi Synchronized + Wait for All tạm dừng
// chờ Viewer (sync-policy.md mục 4): chỉ tăng bằng thời gian đã dừng và không tự kéo về tới khi Host đưa phòng về gần live.
// Thuần: nhận serverMs, không DI, không I/O.
public sealed class LiveDelayTracker
{
    public bool Started { get; private set; }

    public long AccumulatedDelayMs { get; private set; }

    public long? PausedAtServerMs { get; private set; }

    public void OnResumed(long anchorAtServerMs)
    {
        if (PausedAtServerMs is { } pausedAt)
        {
            AccumulatedDelayMs += Math.Max(0, anchorAtServerMs - pausedAt);
            PausedAtServerMs = null;
        }

        Started = true;
    }

    public void OnPaused(long anchorAtServerMs)
    {
        if (Started && PausedAtServerMs is null)
        {
            PausedAtServerMs = anchorAtServerMs;
        }
    }

    public long DelayAtMs(long serverMs)
    {
        if (!Started)
        {
            return 0;
        }

        var currentPauseMs = PausedAtServerMs is { } pausedAt ? Math.Max(0, serverMs - pausedAt) : 0;
        return AccumulatedDelayMs + currentPauseMs;
    }

    // Host đưa cả phòng về gần live (sync-policy.md mục 4): nhảy cóc qua toàn bộ độ trễ đã cộng dồn khi chờ.
    public (Anchor NextAnchor, long SkippedDelayMs) JumpToLive(Anchor current, long atServerMs)
    {
        var skippedMs = DelayAtMs(atServerMs);
        AccumulatedDelayMs = 0;
        PausedAtServerMs = null;
        Started = true;
        var livePositionMs = Playhead.PositionAt(current, atServerMs) + skippedMs;
        return (new Anchor(livePositionMs, atServerMs, Playing: true), skippedMs);
    }

    // Chuyển sang Interactive: bỏ phần trễ đệm đồng bộ đã tích luỹ, giữ trạng thái đã phát nếu Room đang chạy.
    public void ClearDelay(bool isPlaying, long nowMs)
    {
        AccumulatedDelayMs = 0;
        PausedAtServerMs = Started && !isPlaying ? nowMs : null;
    }

    public void Reset()
    {
        AccumulatedDelayMs = 0;
        PausedAtServerMs = null;
        Started = false;
    }

    public RoomLiveState ToView(bool isLiveRoom, bool playing) =>
        isLiveRoom
            ? new RoomLiveState(true, AccumulatedDelayMs, Started && !playing, PausedAtServerMs)
            : RoomLiveState.Inactive;
}
