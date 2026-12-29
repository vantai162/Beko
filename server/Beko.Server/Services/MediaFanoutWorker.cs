using System.Text.Json;
using Beko.Server.Clients;
using Beko.Server.Contracts;
using Beko.Server.Services;

namespace Beko.Server.Services;

// Đưa mốc playhead và danh sách Variant của mọi Room Server Stream xuống media server (ADR 0001, #73).
// Cùng mẫu MediaPlaybackWorker: so trạng thái mong muốn với bản đã gửi, gửi lại khi bootId đổi hoặc lỗi.
public sealed partial class MediaFanoutWorker(
    RoomPlaybackService rooms,
    MediaServerClient media,
    MediaAnalysisService analysis,
    IConfiguration configuration,
    ILogger<MediaFanoutWorker> logger) : BackgroundService
{
    public static readonly TimeSpan HealthInterval = MediaPlaybackWorker.MediaHealthInterval;

    private readonly Dictionary<string, MediaFanoutState> _sent = new(StringComparer.Ordinal);
    private string? _bootId;
    private bool _leftoversCleared;
    private bool _reachable = true;

    // Mức Opus stereo mặc định High 256 kbit/s (#71); Degrade then Skip đổi layer sẽ gửi mức thấp hơn.
    private int AudioBitrateKbps => int.TryParse(configuration["BEKO_OPUS_BITRATE_KBPS"], out var kbps) ? kbps : 0;

    private string OutputRoot
    {
        get
        {
            var root = configuration["BEKO_FANOUT_ROOT"];
            if (root is { Length: > 0 })
            {
                return Path.GetFullPath(root);
            }

            return Path.Combine(Path.GetFullPath(configuration["BEKO_MEDIA_ROOT"] ?? "/media"), ".fanout");
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            var due = await rooms.WaitForMediaChangeAsync(HealthInterval, stoppingToken) is false;
            await SyncAsync(checkHealth: due, stoppingToken);
        }
    }

    public async Task SyncAsync(bool checkHealth, CancellationToken ct)
    {
        var wanted = rooms.FanoutStates(analysis.ResolveInsideRoot, OutputRoot, AudioBitrateKbps);
        if (wanted.Count == 0 && _sent.Count == 0 && _leftoversCleared)
        {
            return;
        }

        try
        {
            if (!_leftoversCleared)
            {
                await media.ClearFanoutAsync(ct);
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
                    await media.PutFanoutAsync(roomId, state, ct);
                    _sent[roomId] = state;
                }
            }

            foreach (var roomId in _sent.Keys.Except(wanted.Keys).ToList())
            {
                await media.DeleteFanoutAsync(roomId, ct);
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

    private static bool SameState(MediaFanoutState a, MediaFanoutState b) =>
        a.SourcePath == b.SourcePath &&
        a.OutputDir == b.OutputDir &&
        a.StartTimeMs == b.StartTimeMs &&
        a.DurationMs == b.DurationMs &&
        a.Anchor == b.Anchor &&
        a.Layers.SequenceEqual(b.Layers);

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

    [LoggerMessage(Level = LogLevel.Information, Message = "Media server nhận lại fanout Server Stream")]
    private partial void LogRecovered();

    [LoggerMessage(Level = LogLevel.Warning, Message = "Không gửi được fanout Server Stream tới media server; thử lại mỗi vài giây")]
    private partial void LogUnreachable(Exception? ex);
}
