using System.Security.Cryptography;
using Beko.Server.Contracts;

namespace Beko.Server.Services;

// File mà một playback ticket cho đọc. Kích thước và mtime lúc cấp: file đổi giữa chừng thì không trộn hai phiên bản.
public sealed record PlaybackFile(string Path, string ContentType, long SizeBytes, long ModifiedAtMs);

public sealed record PlaybackSource(RoomSourceSpec Spec, int SourceSeq, RoomQualityCeiling Ceiling);

// Playback ticket (docs/research/media-delivery.md mục 4): <video src> không gửi được header và viewer token không được
// nằm trong URL. Gắn với Viewer chứ không với kết nối: SignalR rớt rồi nối lại thì video đang phát không phải nạp lại.
public sealed partial class RoomPlaybackService
{
    private const int TicketRandomBytes = 16;

    // Rớt mạng rồi nối lại trong khoảng này thì video chạy tiếp; quá thì coi như đã rời. Lựa chọn UX.
    public const long TicketGraceAfterLeaveMs = 120_000;

    private readonly Dictionary<string, PlaybackTicket> _tickets = new(StringComparer.Ordinal);

    private sealed record PlaybackTicket(string RoomId, string ViewerId, PlaybackFile File)
    {
        // null: Viewer đang ở trong Room.
        public long? LeftAtMs { get; set; }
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

    // Mở lại cùng file thì trả lại ticket cũ. null: Viewer đã rời hoặc Source vừa đổi.
    public string? IssueTicket(string connectionId, int sourceSeq, PlaybackFile file)
    {
        lock (_gate)
        {
            if (!TryGetLocked(connectionId, out var viewer, out var room) || room.SourceSeq != sourceSeq)
            {
                return null;
            }

            var held = _tickets.FirstOrDefault(t => IsHeldBy(t.Value, viewer));
            if (held.Value?.File == file)
            {
                return held.Key;
            }

            RevokeTicketLocked(viewer);
            var ticket = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(TicketRandomBytes));
            _tickets[ticket] = new PlaybackTicket(viewer.RoomId, viewer.ViewerId, file);
            return ticket;
        }
    }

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

    public PlaybackFile? FindTicket(string ticket)
    {
        lock (_gate)
        {
            var nowMs = NowMs();
            RemoveTicketsLocked(t => nowMs - t.LeftAtMs > TicketGraceAfterLeaveMs);
            return _tickets.GetValueOrDefault(ticket)?.File;
        }
    }

    private static bool IsHeldBy(PlaybackTicket ticket, ViewerConnection viewer) =>
        ticket.RoomId == viewer.RoomId && ticket.ViewerId == viewer.ViewerId;

    private void MarkTicketLocked(ViewerConnection viewer, long? leftAtMs)
    {
        foreach (var ticket in _tickets.Values.Where(t => IsHeldBy(t, viewer)))
        {
            ticket.LeftAtMs = leftAtMs;
        }
    }

    private void RevokeTicketLocked(ViewerConnection viewer) =>
        RemoveTicketsLocked(t => IsHeldBy(t, viewer));

    private void RevokeRoomTicketsLocked(string roomId) =>
        RemoveTicketsLocked(t => t.RoomId == roomId);

    private void RemoveTicketsLocked(Func<PlaybackTicket, bool> match)
    {
        foreach (var ticket in _tickets.Where(t => match(t.Value)).Select(t => t.Key).ToList())
        {
            _tickets.Remove(ticket);
        }
    }
}
