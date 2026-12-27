using Beko.Server.Contracts;

namespace Beko.Server.Domain;

// Luật thuần cho vòng đời Room qua idle, hết hạn và server restart (ADR 0002; state-persistence.md; user-journey.md mục 16-18).
public static class RoomLifecycleRules
{
    // Nguồn: docs/research/state-persistence.md — mốc checkpoint playhead định kỳ khi Room đang phát để giới hạn sai lệch khi SIGKILL.
    public const long PlayheadCheckpointIntervalMs = 5_000L;

    // Lựa chọn UX (user-journey.md mục 17): Room không ai vào quá 24 giờ mặc định hết hạn (admin đổi qua BEKO_ROOM_EXPIRY_MS).
    public const long DefaultRoomExpiryMs = 24L * 60 * 60 * 1_000;

    // Nguồn: docs/research/state-persistence.md — chu kỳ quét Room hết hạn và đánh dấu tombstone.
    public const long RoomExpirySweepIntervalMs = 60_000L;

    // Lựa chọn UX: cho phép trình duyệt báo onEnded sớm nhẹ quanh cuối file (buffer/rounded frame) khi không quá xa DurationMs.
    public const long MediaEndToleranceMs = 2_000L;

    public static Anchor RestoreAnchorOnStartup(
        long anchorPositionMs,
        long anchorAtServerMs,
        bool playing,
        long lastAliveMs,
        long? durationMs,
        long nowMs)
    {
        var elapsedMs = playing && lastAliveMs > anchorAtServerMs
            ? lastAliveMs - anchorAtServerMs
            : 0L;
        var positionMs = Math.Max(0L, anchorPositionMs + elapsedMs);
        if (durationMs is { } dur && dur > 0)
        {
            positionMs = Math.Min(positionMs, dur);
        }

        // Sau restart luôn khôi phục ở trạng thái paused (user-journey.md mục 16; state-persistence.md).
        return new Anchor(positionMs, nowMs, Playing: false);
    }

    // Room trống tự pause tại vị trí hiện tại (user-journey.md mục 16); nếu lệnh hẹn trước còn ở tương lai thì giữ mốc cũ.
    public static Anchor? PauseEmptyRoomAnchor(Anchor current, long? durationMs, long nowMs)
    {
        ArgumentNullException.ThrowIfNull(current);
        if (!current.Playing)
        {
            return null;
        }

        var rawPos = nowMs >= current.AtServerMs ? Playhead.PositionAt(current, nowMs) : current.PositionMs;
        var clampedPos = Math.Max(0L, rawPos);
        if (durationMs is { } dur && dur > 0)
        {
            clampedPos = Math.Min(clampedPos, dur);
        }

        return new Anchor(clampedPos, nowMs, Playing: false);
    }

    public static bool ShouldExpireRoom(long lastOccupiedAtMs, int onlineViewerCount, long expiryMs, long nowMs) =>
        onlineViewerCount == 0 && expiryMs > 0 && nowMs - lastOccupiedAtMs >= expiryMs;

    public static bool ShouldEndMediaAt(Anchor anchor, string sourceKind, long? durationMs, long nowMs) =>
        anchor.Playing &&
        string.Equals(sourceKind, SourceKinds.MediaFile, StringComparison.Ordinal) &&
        durationMs is { } dur &&
        dur > 0 &&
        Playhead.PositionAt(anchor, nowMs) >= dur;

    public static bool CanAcceptMediaEndedReport(Anchor anchor, string sourceKind, long? durationMs, long nowMs)
    {
        if (!string.Equals(sourceKind, SourceKinds.MediaFile, StringComparison.Ordinal) &&
            !string.Equals(sourceKind, SourceKinds.ExternalUrl, StringComparison.Ordinal))
        {
            return false;
        }

        if (durationMs is not { } dur || dur <= 0)
        {
            return anchor.Playing;
        }

        var currentPos = Playhead.PositionAt(anchor, nowMs);
        return currentPos >= Math.Max(0L, dur - MediaEndToleranceMs);
    }

    public static RoomSourceSpec SanitizeSourceForRestart(RoomSourceSpec spec)
    {
        ArgumentNullException.ThrowIfNull(spec);
        if (string.Equals(spec.Source, SourceKinds.MediaFile, StringComparison.Ordinal) ||
            string.Equals(spec.Source, SourceKinds.ExternalUrl, StringComparison.Ordinal))
        {
            return spec;
        }

        // Live Source (Virtual Browser / Host Screen) không giữ tiến trình qua restart; reset Target để Host chọn lại.
        return spec with { Target = null, Media = null };
    }
}
