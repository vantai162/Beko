using Beko.Server.Contracts;

namespace Beko.Server.Domain;

public enum WaitStepKind
{
    None,
    Started,
    Updated,
    Ended,
}

public enum WaitEndReason
{
    // Mọi người đang được chờ đã về In sync (hoặc Away, Joining: phòng không chờ họ).
    Ready,
    Timeout,
    Forced,
    Withdrawn,
    // Có lệnh khác thay chỗ (pause, seek) hoặc Host đổi Sync Policy.
    Cancelled,
}

// FallenBack: Viewer vừa rơi về Degrade then Skip (hết hạn, hoặc lag lại ngay sau đợt chờ trước); phòng thôi chờ họ.
public sealed record WaitStep(WaitStepKind Kind, WaitEndReason? EndReason, IReadOnlyList<string> FallenBack)
{
    public static readonly WaitStep None = new(WaitStepKind.None, null, []);
}

public static class WaitForAllRules
{
    // Lựa chọn UX (sync-policy.md, Gợi ý cho team): đủ cho một lần tải lại sau stall hay seek, chưa thành "chờ mãi".
    public const long DefaultTimeoutMs = 15_000;

    // Lựa chọn UX: dưới 5 s gần như không chờ được ai (Correcting sau resume đã dài tới 4,9 s, sync-zones.md); trên 2 phút
    // là cả phòng ngồi chờ một máy, việc của Break Request.
    public const long MinTimeoutMs = 5_000;
    public const long MaxTimeoutMs = 120_000;

    // Lag lại trong chừng này sau khi đợt chờ trước của chính họ kết thúc là lag mãn tính: rơi thẳng về Degrade then Skip
    // thay vì chờ tiếp (sync-policy.md mục 2). Bằng cửa sổ đếm đợt Lagging của Degrade then Skip
    // (CLIENT_PLAYBACK_DEGRADE.windowMs, sync-zones.md).
    public const long RewaitWindowMs = 20_000;

    // "Phát ổn định ở chất lượng đầy đủ" (sync-policy.md mục 7): không Lagging trong chừng này, bằng thời gian ổn định
    // trước khi Degrade then Skip lên lại một mức (CLIENT_PLAYBACK_DEGRADE.upgradeStableMs, sync-zones.md).
    public const long FallbackStableMs = 60_000;

    public static bool IsValidTimeout(long timeoutMs) => timeoutMs is >= MinTimeoutMs and <= MaxTimeoutMs;

    // CONTEXT.md — Playback Control: ai được điều khiển Play/Pause/Seek và bỏ chờ cho cả phòng (sync-policy.md mục 8).
    // Tự rút khỏi đợt chờ cho chính mình thì ai cũng được.
    public static bool CanControlPlayback(string playbackControl, bool isHost) =>
        playbackControl == PlaybackControls.Everyone || isHost;

    public static bool CanForceRun(string playbackControl, bool isHost) =>
        CanControlPlayback(playbackControl, isHost);
}

// Đợt chờ của Wait for All trong một Room (sync-policy.md mục 6–8). Thuần: nhận giờ server, không I/O; service gọi dưới
// khoá của nó và phát lệnh pause/play theo bước trả về.
public sealed class WaitForAll
{
    private sealed class ViewerRecord
    {
        public bool FallenBack { get; set; }
        public bool InSync { get; set; }
        public bool Degraded { get; set; }
        public long? StableSinceMs { get; set; }
        public long? LastWaitEndedAtMs { get; set; }

        // "Phát ổn định ở chất lượng đầy đủ" (sync-policy.md mục 7): liên tục In sync và không bị tạm hạ.
        public void TrackStability(long nowMs) => StableSinceMs = InSync && !Degraded ? StableSinceMs ?? nowMs : null;
    }

    private readonly Dictionary<string, ViewerRecord> _records = new(StringComparer.Ordinal);
    private readonly HashSet<string> _waiting = new(StringComparer.Ordinal);
    private readonly HashSet<string> _withdrawn = new(StringComparer.Ordinal);

    public long? StartedAtMs { get; private set; }

    // Deadline tính cho cả đợt: người vào đợt sau, hay stall đi stall lại, không đẩy lùi được (sync-policy.md mục 6).
    public long? DeadlineMs { get; private set; }

    public bool Active => StartedAtMs is not null;

    public IReadOnlyCollection<string> Waiting => _waiting;

    // Phòng thôi chờ người này, họ theo Degrade then Skip. Chỉ được xoá khi họ lag lại sau khi đã phát ổn định đủ lâu.
    public bool IsFallenBack(string viewerId) => _records.TryGetValue(viewerId, out var record) && record.FallenBack;

    // degraded: Viewer đang bị tạm hạ khỏi mức họ chọn.
    public void ReportQuality(string viewerId, bool degraded, long nowMs)
    {
        var record = Record(viewerId);
        record.Degraded = degraded;
        record.TrackStability(nowMs);
    }

    // roomPlaying: chỉ mở đợt mới khi Room đang phát; lúc phòng đang chờ (đã dừng) thì người lag thêm vào đợt hiện tại.
    public WaitStep Report(string viewerId, string state, long nowMs, long timeoutMs, bool roomPlaying)
    {
        var record = Record(viewerId);
        record.InSync = state == ViewerStates.InSync;
        if (state == ViewerStates.Lagging)
        {
            return Lagging(viewerId, record, nowMs, timeoutMs, roomPlaying);
        }

        record.TrackStability(nowMs);

        // Correcting chưa xong; In sync thì xong; Away và Joining thì phòng không chờ (sync-policy.md mục 10, 12).
        if (state == ViewerStates.Correcting || !_waiting.Remove(viewerId))
        {
            return WaitStep.None;
        }

        record.LastWaitEndedAtMs = nowMs;
        return _waiting.Count == 0 ? Finish(WaitEndReason.Ready, []) : new WaitStep(WaitStepKind.Updated, null, []);
    }

    public WaitStep Withdraw(string viewerId, long nowMs)
    {
        if (!_waiting.Remove(viewerId))
        {
            return WaitStep.None;
        }

        _withdrawn.Add(viewerId);
        Record(viewerId).LastWaitEndedAtMs = nowMs;
        return _waiting.Count == 0 ? Finish(WaitEndReason.Withdrawn, []) : new WaitStep(WaitStepKind.Updated, null, []);
    }

    public WaitStep End(WaitEndReason reason, long nowMs)
    {
        if (!Active)
        {
            return WaitStep.None;
        }

        foreach (var viewerId in _waiting)
        {
            Record(viewerId).LastWaitEndedAtMs = nowMs;
        }

        return Finish(reason, []);
    }

    // Hết hạn: riêng những người còn đang được chờ rơi về Degrade then Skip (sync-policy.md mục 2, 7).
    public WaitStep Expire(long nowMs)
    {
        if (DeadlineMs is not { } deadline || nowMs < deadline)
        {
            return WaitStep.None;
        }

        var fallen = _waiting.ToList();
        foreach (var viewerId in fallen)
        {
            FallBack(Record(viewerId), nowMs);
        }

        return Finish(WaitEndReason.Timeout, fallen);
    }

    // Host đổi timeout giữa chừng: áp dụng ngay cho đợt đang chờ, vẫn tính từ lúc đợt bắt đầu.
    public void SetTimeout(long timeoutMs)
    {
        if (StartedAtMs is { } started)
        {
            DeadlineMs = started + timeoutMs;
        }
    }

    // Rời khỏi Wait for All khi đổi policy giữa chừng: xoá lịch sử timeout/rewait cũ để nếu Host bật lại Wait for All
    // sau đó, Viewer đang lag được đánh giá lại theo policy mới thay vì giữ cờ fallback cũ (sync-policy.md mục 5).
    public void ResetForPolicySwitch()
    {
        StartedAtMs = null;
        DeadlineMs = null;
        _waiting.Clear();
        _withdrawn.Clear();
        _records.Clear();
    }

    private WaitStep Lagging(string viewerId, ViewerRecord record, long nowMs, long timeoutMs, bool roomPlaying)
    {
        if (record.FallenBack)
        {
            if (record.StableSinceMs is not { } stable || nowMs - stable < WaitForAllRules.FallbackStableMs)
            {
                record.StableSinceMs = null;
                return WaitStep.None;
            }

            record.FallenBack = false;
        }

        record.StableSinceMs = null;
        if (_waiting.Contains(viewerId) || _withdrawn.Contains(viewerId))
        {
            return WaitStep.None;
        }

        if (Active)
        {
            _waiting.Add(viewerId);
            return new WaitStep(WaitStepKind.Updated, null, []);
        }

        if (!roomPlaying)
        {
            return WaitStep.None;
        }

        if (record.LastWaitEndedAtMs is { } ended && nowMs - ended < WaitForAllRules.RewaitWindowMs)
        {
            FallBack(record, nowMs);
            return new WaitStep(WaitStepKind.Updated, null, [viewerId]);
        }

        StartedAtMs = nowMs;
        DeadlineMs = nowMs + timeoutMs;
        _waiting.Add(viewerId);
        return new WaitStep(WaitStepKind.Started, null, []);
    }

    private static void FallBack(ViewerRecord record, long nowMs)
    {
        record.FallenBack = true;
        record.StableSinceMs = null;
        record.LastWaitEndedAtMs = nowMs;
    }

    private WaitStep Finish(WaitEndReason reason, IReadOnlyList<string> fallen)
    {
        StartedAtMs = null;
        DeadlineMs = null;
        _waiting.Clear();
        _withdrawn.Clear();
        return new WaitStep(WaitStepKind.Ended, reason, fallen);
    }

    private ViewerRecord Record(string viewerId)
    {
        if (!_records.TryGetValue(viewerId, out var record))
        {
            record = new ViewerRecord();
            _records[viewerId] = record;
        }

        return record;
    }
}
