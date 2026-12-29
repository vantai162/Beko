using System.Security.Cryptography;
using System.Threading.Channels;
using Beko.Server.Contracts;
using Beko.Server.Domain;

namespace Beko.Server.Services;

// File mà một playback ticket cho đọc. Kích thước và mtime lúc cấp: file đổi giữa chừng thì không trộn hai phiên bản.
// Tracks khác null: phát bằng các đoạn từ media server, không đọc thẳng file.
public sealed record PlaybackFile(
    string Path,
    string ContentType,
    long SizeBytes,
    long ModifiedAtMs,
    StreamTracks? Tracks = null);

// Ticket null: không cấp được gì, kể cả bản xem tạm.
public sealed record OpenedTicket(PlaybackAdmission Admission, string? Ticket);

public sealed record PlaybackAccess(string RoomId, PlaybackFile File);

public sealed record PlaybackSource(RoomSourceSpec Spec, int SourceSeq, RoomQualityCeiling Ceiling);

// Playback ticket (docs/research/media-delivery.md mục 4): <video src> không gửi được header và viewer token không được
// nằm trong URL. Gắn với Viewer chứ không với kết nối: SignalR rớt rồi nối lại thì video đang phát không phải nạp lại.
public sealed partial class RoomPlaybackService
{
    private const int TicketRandomBytes = 16;

    // Rớt mạng rồi nối lại trong khoảng này thì video chạy tiếp; quá thì coi như đã rời. Lựa chọn UX.
    public const long TicketGraceAfterLeaveMs = 120_000;

    // Người rời đi thì Encode Slot và upload được nhả sớm hơn nhiều, để người khác không phải chờ chỗ của người vắng mặt (docs/research/transcode-variants.md: VariantGracePeriodMs).
    public const long ResourceGraceAfterLeaveMs = 15_000;

    private readonly Dictionary<string, PlaybackTicket> _tickets = new(StringComparer.Ordinal);

    // Báo MediaPlaybackWorker có gì đó đổi. Một chỗ là đủ: worker luôn đọc trạng thái mới nhất.
    private readonly Channel<bool> _mediaChanges =
        Channel.CreateBounded<bool>(new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite });

    private sealed record PlaybackTicket(string RoomId, string ViewerId, PlaybackFile File, PlaybackOffer Offer)
    {
        // null: Viewer đang ở trong Room.
        public long? LeftAtMs { get; set; }
        public bool UploadReleased { get; set; }
    }

    public PlaybackSource? CurrentSource(string connectionId)
    {
        lock (_gate)
        {
            return TryGetLocked(connectionId, out _, out var room)
                ? new PlaybackSource(room.SourceSpec, room.SourceSeq, room.Ceiling)
                : null;
        }
    }

    // Danh tính Viewer + Room đang kết nối; dùng cho signaling WebRTC qua Hub (#73).
    public (string RoomId, string ViewerId)? ViewerIdentity(string connectionId)
    {
        lock (_gate)
        {
            return _viewers.TryGetValue(connectionId, out var viewer)
                ? (viewer.RoomId, viewer.ViewerId)
                : null;
        }
    }

    // Kiểm chỗ trống và cấp ticket trong cùng một khoá, để hai Viewer xin cùng lúc không cùng lấy slot cuối. Mở lại đúng thứ
    // đang có thì trả lại ticket cũ. null: Viewer đã rời hoặc Source vừa đổi.
    public OpenedTicket? OpenTicket(
        string connectionId, int sourceSeq, PlaybackFile file, PlaybackOffer wanted, IReadOnlyList<PlaybackOffer> variants,
        bool mayKeepOriginal = true, bool automatic = false)
    {
        lock (_gate)
        {
            RemoveExpiredTicketsLocked();
            if (!TryGetLocked(connectionId, out var viewer, out var room) || room.SourceSeq != sourceSeq)
            {
                return null;
            }

            var capacity = CapacityWithoutLocked(viewer, file);
            var admission = PlaybackAdmissionPolicy.Decide(
                wanted,
                variants,
                capacity.Held is { IsOriginal: true } && !mayKeepOriginal ? capacity with { Held = null } : capacity,
                automatic);
            return new OpenedTicket(
                admission,
                admission.Granted is { } granted ? IssueTicketLocked(viewer, file with { Tracks = granted.Tracks }, granted) : Drop());

            string? Drop()
            {
                RevokeTicketLocked(viewer);
                return null;
            }
        }
    }

    private string IssueTicketLocked(ViewerConnection viewer, PlaybackFile file, PlaybackOffer offer)
    {
        var held = _tickets.FirstOrDefault(t => IsHeldBy(t.Value, viewer));
        if (held.Value?.File == file)
        {
            return held.Key;
        }

        RevokeTicketLocked(viewer);
        var ticket = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(TicketRandomBytes));
        _tickets[ticket] = new PlaybackTicket(viewer.RoomId, viewer.ViewerId, file, offer);
        TicketsChangedLocked(viewer.RoomId);
        return ticket;
    }

    private PlaybackCapacity CapacityWithoutLocked(ViewerConnection viewer, PlaybackFile file)
    {
        var capacity = rooms.CapacityFor(viewer.RoomId);
        var others = _tickets.Values.Where(t => t.RoomId == viewer.RoomId && t.ViewerId != viewer.ViewerId).ToList();
        var running = EncodeTrackIds(others);
        var held = _tickets.Values.FirstOrDefault(t => IsHeldBy(t, viewer) && t.File == file with { Tracks = t.File.Tracks });
        return new PlaybackCapacity(
            capacity.EncodeSlots - running.Count,
            capacity.MaxEncodeSlots,
            capacity.UploadMbps - UploadMbps(others),
            capacity.TotalUploadMbps,
            running,
            held?.Offer);
    }

    // Slot tính theo EncodeRun: mỗi Room × mỗi bản Transcode hình một slot, bao nhiêu Viewer xem cũng vậy.
    private static HashSet<string> EncodeTrackIds(IEnumerable<PlaybackTicket> tickets) =>
        tickets.Select(t => t.Offer.EncodeTrackId).OfType<string>().ToHashSet(StringComparer.Ordinal);

    private static double UploadMbps(IEnumerable<PlaybackTicket> tickets) =>
        tickets.Where(t => !t.UploadReleased).Sum(t => t.Offer.UploadMbps);

    public void RevokeTicket(string connectionId)
    {
        lock (_gate)
        {
            if (_viewers.TryGetValue(connectionId, out var viewer))
            {
                RevokeTicketLocked(viewer);
            }
        }
    }

    public PlaybackAccess? FindTicket(string ticket)
    {
        lock (_gate)
        {
            RemoveExpiredTicketsLocked();
            return _tickets.GetValueOrDefault(ticket) is { } found ? new PlaybackAccess(found.RoomId, found.File) : null;
        }
    }

    // Trạng thái media server cần có, theo Room (docs/adr/0003): gộp track của mọi ticket còn hiệu lực. Revision do nơi gửi đặt.
    public IReadOnlyDictionary<string, MediaPlaybackState> MediaStates()
    {
        lock (_gate)
        {
            RemoveExpiredTicketsLocked();
            var states = new Dictionary<string, MediaPlaybackState>(StringComparer.Ordinal);
            foreach (var group in _tickets.Values.Where(t => t.File.Tracks is not null).GroupBy(t => t.RoomId, StringComparer.Ordinal))
            {
                if (!_rooms.TryGetValue(group.Key, out var room) || room.SourceSpec.Media is not { StartTimeMs: { } startTimeMs } media)
                {
                    continue;
                }

                var file = group.Last().File;
                var tracks = group
                    .SelectMany(t => new[] { t.File.Tracks!.Video, t.File.Tracks.Audio })
                    .OfType<MediaPlaybackTrack>()
                    .DistinctBy(t => t.Id, StringComparer.Ordinal)
                    .OrderBy(t => t.Id, StringComparer.Ordinal)
                    .ToList();
                states[group.Key] = new MediaPlaybackState(
                    Revision: 0,
                    room.Seq,
                    new MediaPlaybackSource(
                        file.Path,
                        MediaAnalysisService.FileKeyOf(file.Path, file.SizeBytes, file.ModifiedAtMs),
                        startTimeMs,
                        media.DurationMs),
                    room.Anchor,
                    tracks);
            }

            return states;
        }
    }

    // Trạng thái Server Stream cho mọi Room đang chọn (mediaFile, serverStream) (ADR 0001, #73).
    // Revision do worker gán; media server là idempotent theo (sourcePath, layers, anchor).
    public IReadOnlyDictionary<string, MediaFanoutState> FanoutStates(
        Func<string, string?> resolveMediaPath,
        string outputRoot,
        int audioBitrateKbps)
    {
        lock (_gate)
        {
            var states = new Dictionary<string, MediaFanoutState>(StringComparer.Ordinal);
            foreach (var (roomId, room) in _rooms)
            {
                if (room.SourceSpec.Source != SourceKinds.MediaFile ||
                    room.SourceSpec.DeliveryMode != DeliveryModes.ServerStream ||
                    room.SourceSpec.Media is not { } media)
                {
                    continue;
                }

                var path = resolveMediaPath(media.Path);
                if (path is null)
                {
                    continue;
                }

                var height = room.Ceiling.MaxHeight;
                var fps = room.Ceiling.MaxFps;
                var layers = new List<MediaFanoutLayer>
                {
                    new("v-" + height, height, fps, 0),
                    new("v-720", Math.Min(720, height), Math.Min(30, fps), 2500),
                    new("v-360", Math.Min(360, height), Math.Min(30, fps), 800),
                };
                states[roomId] = new MediaFanoutState(
                    path,
                    Path.Combine(outputRoot, roomId),
                    media.StartTimeMs ?? 0,
                    media.DurationMs,
                    room.SourceSpec.Media.Audio.Count > 0 ? 0 : -1,
                    audioBitrateKbps,
                    layers,
                    room.Anchor);
            }

            return states;
        }
    }

    // true: có thay đổi; false: hết giờ.
    public async Task<bool> WaitForMediaChangeAsync(TimeSpan timeout, CancellationToken ct)
    {
        using var waiting = CancellationTokenSource.CreateLinkedTokenSource(ct);
        waiting.CancelAfter(timeout);
        try
        {
            return await _mediaChanges.Reader.ReadAsync(waiting.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return false;
        }
    }

    private void NotifyMediaChanged() => _mediaChanges.Writer.TryWrite(true);

    private void TicketsChangedLocked(string roomId)
    {
        PushUsageLocked(roomId);
        NotifyMediaChanged();
    }

    private void PushUsageLocked(string roomId)
    {
        var tickets = _tickets.Values.Where(t => t.RoomId == roomId).ToList();
        rooms.SetRoomUsage(roomId, UploadMbps(tickets), EncodeTrackIds(tickets).Count);
    }

    private void RemoveExpiredTicketsLocked()
    {
        var nowMs = NowMs();
        RemoveTicketsLocked(t =>
            nowMs - t.LeftAtMs > (t.Offer.EncodeTrackId is null ? TicketGraceAfterLeaveMs : ResourceGraceAfterLeaveMs));
        foreach (var ticket in _tickets.Values.Where(t => !t.UploadReleased && nowMs - t.LeftAtMs > ResourceGraceAfterLeaveMs))
        {
            ticket.UploadReleased = true;
            PushUsageLocked(ticket.RoomId);
        }
    }

    private static bool IsHeldBy(PlaybackTicket ticket, ViewerConnection viewer) =>
        ticket.RoomId == viewer.RoomId && ticket.ViewerId == viewer.ViewerId;

    private void MarkTicketLocked(ViewerConnection viewer, long? leftAtMs)
    {
        foreach (var ticket in _tickets.Values.Where(t => IsHeldBy(t, viewer)))
        {
            ticket.LeftAtMs = leftAtMs;
            ticket.UploadReleased = false;
        }

        PushUsageLocked(viewer.RoomId);
    }

    private void RevokeTicketLocked(ViewerConnection viewer) =>
        RemoveTicketsLocked(t => IsHeldBy(t, viewer));

    private void RevokeRoomTicketsLocked(string roomId) =>
        RemoveTicketsLocked(t => t.RoomId == roomId);

    private void RevokeViewerTicketsLocked(string roomId, string viewerId) =>
        RemoveTicketsLocked(t => t.RoomId == roomId && t.ViewerId == viewerId);

    private void RemoveTicketsLocked(Func<PlaybackTicket, bool> match)
    {
        foreach (var (key, ticket) in _tickets.Where(t => match(t.Value)).ToList())
        {
            _tickets.Remove(key);
            TicketsChangedLocked(ticket.RoomId);
        }
    }
}
