using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

public sealed class LivePlayoutTests
{
    [Fact]
    public void LiveDelayAccumulatesExactPausedTimeAcrossWaitsAndNeverCatchesUpAutomatically()
    {
        var tracker = new LiveDelayTracker();
        Assert.Equal(0, tracker.DelayAtMs(1_000));
        Assert.False(tracker.ToView(isLiveRoom: true, playing: false).Paused);

        // Bắt đầu phát lúc 10_000.
        tracker.OnResumed(10_000);
        Assert.Equal(0, tracker.DelayAtMs(20_000));

        // Wait #1 tạm dừng từ 20_000 -> 24_000 (4 s).
        tracker.OnPaused(20_000);
        Assert.Equal(2_500, tracker.DelayAtMs(22_500));
        Assert.True(tracker.ToView(isLiveRoom: true, playing: false).Paused);
        tracker.OnResumed(24_000);
        Assert.Equal(4_000, tracker.DelayAtMs(50_000));

        // Wait #2 tạm dừng từ 50_000 -> 56_000 (6 s) -> cộng dồn thành 10 s.
        tracker.OnPaused(50_000);
        Assert.Equal(7_000, tracker.DelayAtMs(53_000));
        tracker.OnResumed(56_000);
        Assert.Equal(10_000, tracker.DelayAtMs(100_000));
        Assert.Equal(new RoomLiveState(true, 10_000, false, null), tracker.ToView(isLiveRoom: true, playing: true));
    }

    [Fact]
    public void JumpToLiveSkipsAllAccumulatedDelayEvenDuringAnActivePause()
    {
        var tracker = new LiveDelayTracker();
        tracker.OnResumed(10_000);
        tracker.OnPaused(20_000);
        tracker.OnResumed(24_000);
        // Đang phát ở Position = 26_000 tại t = 40_000 (chậm live 4 s), rồi tạm dừng chờ tiếp từ 40_000 -> 45_000.
        tracker.OnPaused(40_000);
        var current = new Anchor(PositionMs: 26_000, AtServerMs: 40_000, Playing: false);

        var (next, skippedMs) = tracker.JumpToLive(current, 45_000);

        Assert.Equal(9_000, skippedMs);
        Assert.Equal(new Anchor(PositionMs: 35_000, AtServerMs: 45_000, Playing: true), next);
        Assert.Equal(0, tracker.DelayAtMs(45_000));
        Assert.Equal(new RoomLiveState(true, 0, false, null), tracker.ToView(isLiveRoom: true, playing: true));
    }

    [Fact]
    public void ClearDelayDropsBufferedWaitDelayWhenSwitchingToInteractive()
    {
        var tracker = new LiveDelayTracker();
        tracker.OnResumed(10_000);
        tracker.OnPaused(20_000);
        tracker.OnResumed(25_000);
        Assert.Equal(5_000, tracker.DelayAtMs(30_000));

        tracker.ClearDelay(isPlaying: true, 30_000);
        Assert.Equal(0, tracker.DelayAtMs(30_000));
        Assert.True(tracker.Started);
    }
}
