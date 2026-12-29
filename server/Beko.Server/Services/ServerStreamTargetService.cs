namespace Beko.Server.Services;

// Độ trễ đầu-cuối mục tiêu chung của Room cho Server Stream (#5, #73), state nóng trong RAM (ADR 0001).
// Mỗi Viewer báo mức sàn; target tăng ngay, giảm chậm theo ROOM_TARGET_FALL_HOLD_MS.
public sealed class ServerStreamTargetService(TimeProvider clock)
{
    // Số đo và nguồn ngưỡng: docs/research/server-stream-sync.md (Bảng 2).
    public const double MarginMs = 40;
    public const double MaxMs = 1000;
    public const long FallHoldMs = 10_000;
    public const double FallMsPerSec = 20;
    public const double FallSlackMs = 30;
    public const long FloorExpiryMs = 5000;

    private readonly Lock _gate = new();
    private readonly Dictionary<string, RoomTarget> _rooms = new(StringComparer.Ordinal);

    private sealed class RoomTarget
    {
        public readonly Dictionary<string, (double Ms, long AtMs)> Floors = new(StringComparer.Ordinal);
        public double CurrentMs;
        public long? FallSinceMs;
    }

    // Trả target mới nếu đổi (để Hub broadcast), null nếu giữ nguyên.
    public double? ReportFloor(string roomId, string viewerId, double floorMs)
    {
        if (!double.IsFinite(floorMs) || floorMs < 0 || floorMs > 4000)
        {
            return null;
        }

        var nowMs = clock.GetUtcNow().ToUnixTimeMilliseconds();
        lock (_gate)
        {
            if (!_rooms.TryGetValue(roomId, out var target))
            {
                target = new RoomTarget();
                _rooms[roomId] = target;
            }

            target.Floors[viewerId] = (floorMs, nowMs);
            var want = 0.0;
            foreach (var (id, floor) in target.Floors.ToList())
            {
                if (nowMs - floor.AtMs > FloorExpiryMs)
                {
                    target.Floors.Remove(id);
                    continue;
                }

                if (floor.Ms + MarginMs <= MaxMs)
                {
                    want = Math.Max(want, floor.Ms + MarginMs);
                }
            }

            var elapsedSec = target.FallSinceMs is { } since ? (nowMs - since) / 1000.0 : 0;
            var previous = target.CurrentMs;
            if (want >= target.CurrentMs)
            {
                target.CurrentMs = want;
                target.FallSinceMs = null;
            }
            else if (want > target.CurrentMs - FallSlackMs)
            {
                target.FallSinceMs = null;
            }
            else if (target.FallSinceMs is null)
            {
                target.FallSinceMs = nowMs;
            }
            else if (nowMs - target.FallSinceMs >= FallHoldMs)
            {
                target.CurrentMs = Math.Max(want, target.CurrentMs - FallMsPerSec * elapsedSec);
            }

            return Math.Abs(target.CurrentMs - previous) > 0.5 ? target.CurrentMs : null;
        }
    }

    public double Target(string roomId)
    {
        lock (_gate)
        {
            return _rooms.TryGetValue(roomId, out var target) ? target.CurrentMs : 0;
        }
    }

    public void Remove(string roomId)
    {
        lock (_gate)
        {
            _rooms.Remove(roomId);
        }
    }
}
