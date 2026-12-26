using System.Text.Json;
using Beko.Server.Contracts;
using Beko.Server.Domain;
using Beko.Server.Repositories;

namespace Beko.Server.Services;

public static class TelemetryKinds
{
    public const string FrameTiming = "frameTiming";
    public const string SkewWindow = "skewWindow";
    public const string Command = "command";
    public const string Clock = "clock";
    public const string ViewerJoined = "viewerJoined";
    public const string ViewerLeft = "viewerLeft";
    public const string StateChanged = ViewerEventKinds.StateChanged;
    public const string VariantChanged = ViewerEventKinds.VariantChanged;
    public const string SyncPolicy = "syncPolicy";
    public const string Wait = "wait";
    public const string InviteRotated = "inviteRotated";
    public const string SourceChanged = "sourceChanged";
    public const string PlaybackControl = "playbackControl";
    public const string PlayoutPriority = "playoutPriority";
    public const string QualityCeiling = "qualityCeiling";
    public const string HostChanged = "hostChanged";
    public const string HostGraceStarted = "hostGraceStarted";
    public const string HostGraceCancelled = "hostGraceCancelled";
    public const string ViewerKicked = "viewerKicked";
    public const string BreakRequested = "breakRequested";
    public const string BreakStateChanged = "breakStateChanged";
    public const string ViewerSkipped = "viewerSkipped";
    public const string ServerDegraded = "serverDegraded";
    public const string JumpedToLive = "jumpedToLive";
    public const string EmptyRoomPaused = "emptyRoomPaused";
    public const string MediaEnded = "mediaEnded";
    public const string RoomExpired = "roomExpired";
}

// Timeline Skew và sự kiện của mỗi Room (#20). Giữ trong RAM rồi TelemetryWriter ghi xuống bảng telemetry theo lô, để
// đường xử lý lệnh không chạm đĩa (AGENTS.md, Coordinator).
public sealed class TelemetryService
{
    // Lô mẫu frame tới mỗi ~1 s (FRAME_TIMING_BATCH_MS phía web) cộng độ trễ mạng; lead lệnh tối đa 3 s là trần độ trễ
    // mạng Beko chấp nhận (CommandLead.MaxCommandLeadMs). Cửa sổ chỉ được tính khi đã qua chừng này sau khi kết thúc.
    public const long SkewWindowLatenessMs = CommandLead.MaxCommandLeadMs + 1000;

    // Chặn lô quá lớn từ một kết nối (10 Hz × 1 s = 10 mẫu; cho dư khi tab bị trễ).
    public const int MaxFrameTimingsPerBatch = 200;

    private static readonly JsonSerializerOptions Json = JsonSerializerOptions.Web;

    private readonly Lock _gate = new();
    private readonly List<TelemetryRow> _pending = [];
    private readonly Dictionary<string, RoomSkewState> _rooms = new(StringComparer.Ordinal);

    private sealed class RoomSkewState
    {
        public Dictionary<string, List<FrameTimingSample>> Samples { get; } = new(StringComparer.Ordinal);
        public long? NextWindowStartMs { get; set; }
        public List<double> WorstPairAbsMs { get; } = [];
        public PairSkew? LastWorstPair { get; set; }
    }

    public void Record(string roomId, string? viewerId, long atServerMs, string kind, object payload)
    {
        var row = new TelemetryRow
        {
            RoomId = roomId,
            ViewerId = viewerId,
            AtServerMs = atServerMs,
            Kind = kind,
            PayloadJson = JsonSerializer.Serialize(payload, Json),
        };
        lock (_gate)
        {
            _pending.Add(row);
        }
    }

    public void AddFrameTimings(string roomId, string viewerId, IReadOnlyList<FrameTiming> batch)
    {
        var samples = batch
            .Take(MaxFrameTimingsPerBatch)
            .Where(f => double.IsFinite(f.MediaTimeMs) && double.IsFinite(f.PresentedAtMs))
            .Select(f => new FrameTimingSample(f.MediaTimeMs, f.PresentedAtMs))
            .ToArray();
        if (samples.Length == 0)
        {
            return;
        }

        Record(
            roomId,
            viewerId,
            (long)samples[0].PresentedAtMs,
            TelemetryKinds.FrameTiming,
            new { samples = samples.Select(s => new[] { s.MediaTimeMs, s.PresentedAtMs }) });
        lock (_gate)
        {
            if (!_rooms.TryGetValue(roomId, out var room))
            {
                room = new RoomSkewState();
                _rooms[roomId] = room;
            }

            if (!room.Samples.TryGetValue(viewerId, out var list))
            {
                list = [];
                room.Samples[viewerId] = list;
            }

            list.AddRange(samples);
        }
    }

    // Tính mọi cửa sổ Skew đã đủ muộn, rồi trả các dòng chờ ghi.
    public IReadOnlyList<TelemetryRow> Drain(long nowMs)
    {
        lock (_gate)
        {
            foreach (var (roomId, room) in _rooms)
            {
                ComputeWindowsLocked(roomId, room, nowMs);
            }

            var rows = _pending.ToArray();
            _pending.Clear();
            return rows;
        }
    }

    public RoomSkewSummary Summary(string roomId)
    {
        lock (_gate)
        {
            if (!_rooms.TryGetValue(roomId, out var room) || room.WorstPairAbsMs.Count == 0)
            {
                return new RoomSkewSummary(roomId, Skew.SkewWindowMs, 0, null, null, null, null, null);
            }

            var stats = Skew.Summarize(room.WorstPairAbsMs);
            var last = room.LastWorstPair;
            return new RoomSkewSummary(
                roomId,
                Skew.SkewWindowMs,
                stats.Count,
                stats.P50,
                stats.P99,
                stats.MaxAbs,
                last is null ? null : $"{last.ReferenceViewerId}-{last.OtherViewerId}",
                last?.MeanMs);
        }
    }

    private void ComputeWindowsLocked(string roomId, RoomSkewState room, long nowMs)
    {
        var earliest = room.Samples.Values.SelectMany(s => s).Select(s => s.PresentedAtMs).DefaultIfEmpty(double.NaN).Min();
        if (double.IsNaN(earliest))
        {
            return;
        }

        var firstWithData = (long)Math.Floor(earliest / Skew.SkewWindowMs) * Skew.SkewWindowMs;
        var start = Math.Max(room.NextWindowStartMs ?? firstWithData, firstWithData);
        for (; start + Skew.SkewWindowMs + SkewWindowLatenessMs <= nowMs; start += Skew.SkewWindowMs)
        {
            var snapshot = room.Samples.ToDictionary(
                kv => kv.Key,
                kv => (IReadOnlyList<FrameTimingSample>)kv.Value,
                StringComparer.Ordinal);
            var window = Skew.Window(start, Skew.SkewWindowMs, snapshot);
            var worst = window.WorstPair;
            if (worst is null)
            {
                continue;
            }

            room.WorstPairAbsMs.Add(Math.Abs(worst.MeanMs));
            room.LastWorstPair = worst;
            _pending.Add(new TelemetryRow
            {
                RoomId = roomId,
                AtServerMs = start,
                Kind = TelemetryKinds.SkewWindow,
                PayloadJson = JsonSerializer.Serialize(
                    new { windowMs = window.LengthMs, pairs = window.Pairs, worstPair = worst },
                    Json),
            });
        }

        room.NextWindowStartMs = start;
        // Giữ mẫu đủ trước cửa sổ kế tiếp để nội suy qua mép cửa sổ.
        var keepFromMs = start - (2 * Skew.MaxInterpolationGapMs);
        foreach (var list in room.Samples.Values)
        {
            list.RemoveAll(s => s.PresentedAtMs < keepFromMs);
        }
    }
}
