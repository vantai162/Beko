using System.Text.Json;
using Beko.Server.Clients;
using Beko.Server.Contracts;

namespace Beko.Server.Services;

// Đưa trạng thái mong muốn của mọi Room xuống media server (docs/adr/0003). Mỗi vòng so trạng thái hiện tại với bản đã gửi,
// nên lệnh dồn dập chỉ gửi bản cuối, gửi hỏng thì vòng sau gửi lại, và không có sự kiện nào để quên.
public sealed partial class MediaPlaybackWorker(
    RoomPlaybackService rooms,
    MediaServerClient media,
    TimeProvider clock,
    ILogger<MediaPlaybackWorker> logger) : BackgroundService
{
    // Media server restart được phát hiện chậm nhất sau chừng này (docs/research/service-boundary.md).
    public static readonly TimeSpan MediaHealthInterval = TimeSpan.FromSeconds(2);

    private readonly Dictionary<string, MediaPlaybackState> _sent = new(StringComparer.Ordinal);
    private string? _bootId;
    // Room của lần chạy trước còn trên media server thì không ai xoá, và ffmpeg của chúng chạy tới hết phim.
    private bool _leftoversCleared;
    private bool _reachable = true;

    // Bắt đầu từ giờ hiện tại để coordinator restart vẫn lớn hơn mọi bản media server đang giữ.
    private long _revision = clock.GetUtcNow().ToUnixTimeMilliseconds();

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            var due = await rooms.WaitForMediaChangeAsync(MediaHealthInterval, stoppingToken) is false;
            await SyncAsync(checkHealth: due, stoppingToken);
        }
    }

    public async Task SyncAsync(bool checkHealth, CancellationToken ct)
    {
        var wanted = rooms.MediaStates();
        if (wanted.Count == 0 && _sent.Count == 0 && _leftoversCleared)
        {
            return;
        }

        try
        {
            if (!_leftoversCleared)
            {
                await media.ClearPlaybackAsync(ct);
                _leftoversCleared = true;
            }

            if (checkHealth || _bootId is null)
            {
                var bootId = (await media.GetHealthAsync(ct)).BootId;
                if (bootId != _bootId)
                {
                    _sent.Clear();
                    _bootId = bootId;
                }
            }

            foreach (var (roomId, state) in wanted)
            {
                if (!_sent.TryGetValue(roomId, out var sent) || !SameState(sent, state))
                {
                    await media.PutPlaybackAsync(roomId, state with { Revision = ++_revision }, ct);
                    _sent[roomId] = state;
                }
            }

            foreach (var roomId in _sent.Keys.Except(wanted.Keys).ToList())
            {
                await media.DeletePlaybackAsync(roomId, ct);
                _sent.Remove(roomId);
            }

            SetReachable(true, null);
        }
        catch (Exception ex) when (ex is HttpRequestException or MediaServerException or JsonException or NotSupportedException ||
                                   (ex is OperationCanceledException && !ct.IsCancellationRequested))
        {
            SetReachable(false, ex);
        }
    }

    private static bool SameState(MediaPlaybackState a, MediaPlaybackState b) =>
        a.Seq == b.Seq && a.Source == b.Source && a.Anchor == b.Anchor && a.Tracks.SequenceEqual(b.Tracks);

    // Chỉ log lúc đổi trạng thái: media server tắt thì vòng này chạy mỗi 2 s.
    private void SetReachable(bool reachable, Exception? ex)
    {
        if (reachable == _reachable)
        {
            return;
        }

        _reachable = reachable;
        if (reachable)
        {
            LogRecovered();
        }
        else
        {
            LogUnreachable(ex);
        }
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Media server nhận lại trạng thái các Room")]
    private partial void LogRecovered();

    [LoggerMessage(Level = LogLevel.Warning, Message = "Không gửi được trạng thái Room tới media server; thử lại mỗi vài giây")]
    private partial void LogUnreachable(Exception? ex);
}
