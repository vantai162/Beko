using System.Globalization;
using Beko.Server.Contracts;

namespace Beko.Server.Domain;

public sealed record PlaybackRefusal(string Code, string Reason);

// Track mà media server phải tạo cho một Viewer. Audio null: file không có tiếng.
public sealed record StreamTracks(MediaPlaybackTrack Video, MediaPlaybackTrack? Audio);

// Refusal null là phát được; Tracks null là Direct Play.
public sealed record PlaybackDecision(PlaybackRefusal? Refusal, StreamTracks? Tracks = null);

// Coordinator kiểm lại Playback Method mà trình duyệt chọn (docs/research/media-delivery.md mục 5, 7). Hàm thuần.
public static class PlaybackMethodPolicy
{
    // Trần bitrate AAC đã chốt ở quality.md mục 15, cùng số với web/src/lib/playback/capability.ts.
    public const int AacMultichannelKbps = 640;
    public const int AacStereoKbps = 256;
    // Chrome từ chối AAC 7.1 (Channel Configuration 12) qua MSE: đo ở media-delivery.md mục 5.
    public const int AacMaxChannels = 6;

    private const string NotBuiltYet = "Beko chưa phát được cách này.";

    // Codec chép nguyên vào fMP4 được. Trình duyệt có giải mã được không là việc của phía web.
    private static readonly HashSet<string> CopyableVideo = ["h264", "hevc", "av1", "vp9"];
    private static readonly HashSet<string> CopyableAudio = ["aac", "flac", "opus", "mp3", "ac3", "eac3"];

    public static PlaybackDecision Decide(RoomSourceSpec source, RoomQualityCeiling ceiling, OpenPlaybackRequest request)
    {
        if (source.Source != SourceKinds.MediaFile || source.DeliveryMode != DeliveryModes.ClientPlayback)
        {
            return Refuse("source_not_supported", "Source đang chọn không phát bằng Client Playback của Media File.");
        }

        if (source.Media is not { StartTimeMs: { } startTimeMs } media)
        {
            return Refuse("not_analyzed", "File chưa có Media Analysis mới nhất: Host phân tích file trong Library rồi chọn lại Source.");
        }

        if (media.Video is { } video && video.Height > ceiling.MaxHeight)
        {
            return Refuse(
                "ceiling_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"File {video.Height}p vượt Quality Ceiling {ceiling.MaxHeight}p của Room nên cần Transcode hình. {NotBuiltYet}"));
        }

        if (media.Fps.TrueFps > ceiling.MaxFps)
        {
            return Refuse(
                "ceiling_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"File {media.Fps.TrueFps:0.###} fps vượt Quality Ceiling {ceiling.MaxFps} fps của Room nên cần Transcode hình. {NotBuiltYet}"));
        }

        return request.Method switch
        {
            PlaybackMethods.DirectPlay => DecideDirectPlay(media, startTimeMs, request),
            PlaybackMethods.Remux or PlaybackMethods.TranscodeAudio => DecideStream(media, request),
            _ => Refuse("method_not_available", $"Máy bạn cần Transcode hình cho file này. {NotBuiltYet}"),
        };
    }

    private static PlaybackDecision DecideDirectPlay(SourceMediaSummary media, long startTimeMs, OpenPlaybackRequest request)
    {
        if (ContentType(media) is null)
        {
            return Refuse("needs_remux", "Chỉ MP4 và WebM phát thẳng được; file này cần Remux.");
        }

        // Không dựa vào cách trình duyệt tự xử lý start_time: lệch ở đây là lệch hình mà mediaTime không thấy.
        if (startTimeMs != 0)
        {
            return Refuse("needs_remux", "Mốc thời gian của file không bắt đầu từ 0 nên cần Remux để không lệch hình.");
        }

        return request.AudioTrackIndex == 0
            ? new PlaybackDecision(null)
            : Refuse("needs_remux", "Phát track âm thanh khác mặc định cần Remux.");
    }

    private static PlaybackDecision DecideStream(SourceMediaSummary media, OpenPlaybackRequest request)
    {
        if (media.Video is not { } video || !CopyableVideo.Contains(video.Codec))
        {
            return Refuse("method_not_available", $"Hình của file này phải mã hoá lại mới phát được. {NotBuiltYet}");
        }

        var videoTrack = new MediaPlaybackTrack("video-copy", MediaTrackKinds.Video, PlaybackAudioCodecs.Copy, video.Codec);
        if (media.Audio.Count == 0)
        {
            return new PlaybackDecision(null, new StreamTracks(videoTrack, null));
        }

        if (request.AudioTrackIndex < 0 || request.AudioTrackIndex >= media.Audio.Count)
        {
            return Refuse("audio_track_not_found", "File không có track âm thanh này.");
        }

        var audio = media.Audio[request.AudioTrackIndex];
        var copyable = CopyableAudio.Contains(audio.Codec) && !(audio.Codec == "aac" && audio.Channels > AacMaxChannels);
        var known = request.AudioCodec is PlaybackAudioCodecs.Flac or PlaybackAudioCodecs.Aac ||
                    (request.AudioCodec == PlaybackAudioCodecs.Copy && copyable);
        if (!known)
        {
            return Refuse("audio_not_copyable", "Âm thanh của file này phải mã hoá lại mới phát được.");
        }

        var bitrateKbps = request.AudioCodec != PlaybackAudioCodecs.Aac ? 0
            : audio.Channels > 2 ? AacMultichannelKbps
            : AacStereoKbps;
        return new PlaybackDecision(null, new StreamTracks(videoTrack, new MediaPlaybackTrack(
            string.Create(CultureInfo.InvariantCulture, $"audio-{request.AudioTrackIndex}-{request.AudioCodec}"),
            MediaTrackKinds.Audio,
            request.AudioCodec,
            audio.Codec,
            request.AudioTrackIndex,
            bitrateKbps)));
    }

    private static PlaybackDecision Refuse(string code, string reason) => new(new PlaybackRefusal(code, reason));

    // null: container không phát thẳng được. ffprobe gọi cả MKV lẫn WebM là "matroska,webm" nên phải xét đuôi file.
    public static string? ContentType(SourceMediaSummary media)
    {
        var formats = media.FormatName.Split(',');
        if (formats.Contains("mp4", StringComparer.OrdinalIgnoreCase))
        {
            return "video/mp4";
        }

        return formats.Contains("webm", StringComparer.OrdinalIgnoreCase) &&
               media.Path.EndsWith(".webm", StringComparison.OrdinalIgnoreCase)
            ? "video/webm"
            : null;
    }
}
