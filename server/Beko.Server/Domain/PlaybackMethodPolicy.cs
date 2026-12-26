using System.Globalization;
using Beko.Server.Contracts;

namespace Beko.Server.Domain;

public sealed record PlaybackRefusal(string Code, string Reason);

// Track mà media server phải tạo cho một Viewer. Audio null: không có tiếng; Video null: Viewer chọn Chỉ âm thanh.
public sealed record StreamTracks(MediaPlaybackTrack? Video, MediaPlaybackTrack? Audio);

// Refusal null là phát được bằng Method, với Wanted nếu còn chỗ. Variants: mọi mức Transcode hình mà file cho phép.
public sealed record PlaybackDecision(
    PlaybackRefusal? Refusal,
    string Method = "",
    PlaybackOffer? Wanted = null,
    IReadOnlyList<PlaybackOffer>? Variants = null,
    // Khác null khi cách phát không phải cách Viewer xin.
    string? Why = null,
    // Hết chỗ thì được giữ bản gốc đang xem: không vượt trần, và Viewer đổi vì muốn chứ không phải vì máy không giải mã được.
    bool MayKeepOriginal = true);

// Coordinator kiểm lại Playback Method mà trình duyệt chọn (docs/research/media-delivery.md mục 5, 7). Hàm thuần.
public static class PlaybackMethodPolicy
{
    // Trần bitrate AAC đã chốt ở quality.md mục 15, cùng số với web/src/lib/playback/capability.ts.
    public const int AacMultichannelKbps = 640;
    public const int AacStereoKbps = 256;
    // Chrome từ chối AAC 7.1 (Channel Configuration 12) qua MSE: đo ở media-delivery.md mục 5.
    public const int AacMaxChannels = 6;

    // Ước tính để tính upload cho tiếng không có bitrate định trước: PCM 48 kHz 16 bit là 768 kbit/s mỗi kênh, FLAC và các
    // codec gốc nằm dưới số này.
    private const int UnknownAudioKbpsPerChannel = 768;

    // Codec chép nguyên vào fMP4 được. Trình duyệt có giải mã được không là việc của phía web.
    private static readonly HashSet<string> CopyableVideo = ["h264", "hevc", "av1", "vp9"];
    private static readonly HashSet<string> CopyableAudio = ["aac", "flac", "opus", "mp3", "ac3", "eac3"];
    // Tập Chrome và Edge đều nhận qua MSE (media-delivery.md mục 9), dùng khi trình duyệt chưa dò theo MSE.
    private static readonly HashSet<string> MseSafeAudio = ["aac", "flac", "opus"];

    // sizeBytes: để tính upload của bản gốc.
    public static PlaybackDecision Decide(
        RoomSourceSpec source, RoomQualityCeiling ceiling, OpenPlaybackRequest request, long sizeBytes)
    {
        if (source.Source != SourceKinds.MediaFile || source.DeliveryMode != DeliveryModes.ClientPlayback)
        {
            return Refuse("source_not_supported", "Source đang chọn không phát bằng Client Playback của Media File.");
        }

        if (source.Media is not { StartTimeMs: { } startTimeMs } media)
        {
            return Refuse("not_analyzed", "File chưa có Media Analysis mới nhất: Host phân tích file trong Library rồi chọn lại Source.");
        }

        // Phát theo đoạn cần biết phim dài bao nhiêu để seek; phát thẳng thì trình duyệt tự lo.
        var exceeds = VideoVariantPolicy.ExceedsCeiling(media, ceiling);
        if (media.DurationMs <= 0 && (exceeds || request.Method != PlaybackMethods.DirectPlay))
        {
            return Refuse("no_duration", "File không ghi thời lượng (thường là bản ghi dở): đổi vỏ lại file bằng ffmpeg -c copy rồi phân tích lại.");
        }

        if (request.Method == PlaybackMethods.AudioOnly)
        {
            var (only, problem) = AudioTrack(media, request);
            return problem is not null ? new PlaybackDecision(problem)
                : only is null ? Refuse("no_audio", "File này không có tiếng.")
                : new PlaybackDecision(null, request.Method, new PlaybackOffer(new StreamTracks(null, only), AudioMbps(media, only)), Variants(media, ceiling, request));
        }

        if (exceeds || request.Method == PlaybackMethods.TranscodeVideo)
        {
            return DecideTranscode(media, ceiling, request, exceeds);
        }

        var originalMbps = media.DurationMs > 0 ? sizeBytes * 8.0 / media.DurationMs / 1_000 : 0;
        return request.Method switch
        {
            PlaybackMethods.DirectPlay => DecideDirectPlay(media, startTimeMs, request, originalMbps, Variants(media, ceiling, request)),
            PlaybackMethods.Remux or PlaybackMethods.TranscodeAudio =>
                DecideStream(media, request, originalMbps, Variants(media, ceiling, request)),
            _ => Refuse("method_not_available", "Cách phát này không có."),
        };
    }

    private static PlaybackDecision DecideDirectPlay(
        SourceMediaSummary media, long startTimeMs, OpenPlaybackRequest request, double originalMbps, IReadOnlyList<PlaybackOffer> variants)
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
            ? new PlaybackDecision(null, request.Method, new PlaybackOffer(null, originalMbps), variants)
            : Refuse("needs_remux", "Phát track âm thanh khác mặc định cần Remux.");
    }

    private static PlaybackDecision DecideStream(
        SourceMediaSummary media, OpenPlaybackRequest request, double originalMbps, IReadOnlyList<PlaybackOffer> variants)
    {
        if (media.Video is not { } video || !CopyableVideo.Contains(video.Codec))
        {
            return Refuse("needs_video_transcode", "Hình của file này phải mã hoá lại mới phát được.");
        }

        var (audio, problem) = AudioTrack(media, request);
        var copy = new MediaPlaybackTrack("video-copy", MediaTrackKinds.Video, PlaybackVideoCodecs.Copy, video.Codec);
        return problem is not null
            ? new PlaybackDecision(problem)
            : new PlaybackDecision(null, request.Method, new PlaybackOffer(new StreamTracks(copy, audio), originalMbps), variants);
    }

    private static PlaybackDecision DecideTranscode(
        SourceMediaSummary media, RoomQualityCeiling ceiling, OpenPlaybackRequest request, bool exceeds)
    {
        var why = exceeds
            ? string.Create(
                CultureInfo.InvariantCulture,
                $"File {media.Video!.Height}p {media.Fps.TrueFps:0.###} fps vượt Quality Ceiling {ceiling.MaxHeight}p {ceiling.MaxFps} fps của Room nên phải mã hoá lại hình.")
            : "Máy bạn cần server mã hoá lại hình.";
        if (media.Video is not { } video)
        {
            return Refuse("no_video", "File này không có hình.");
        }

        if (video.Hdr != "sdr")
        {
            return Refuse(
                "hdr_needs_gpu",
                $"{why} Hình là HDR: đổi sang SDR theo thời gian thực cần GPU trên server, hiện chưa có.");
        }

        var (_, problem) = AudioTrack(media, request);
        if (problem is not null)
        {
            return new PlaybackDecision(problem);
        }

        var variants = Variants(media, ceiling, request);
        var wanted = variants.FirstOrDefault(v =>
            v.Variant!.Height <= (request.VideoHeight ?? int.MaxValue) &&
            (request.VideoMaxFps is null or 0 || (v.Variant.MaxFps > 0 && v.Variant.MaxFps <= request.VideoMaxFps))) ?? variants[^1];
        return new PlaybackDecision(null, PlaybackMethods.TranscodeVideo, wanted, variants, exceeds ? why : null,
            MayKeepOriginal: !exceeds && request.VideoHeight is not null);
    }

    private static PlaybackOffer[] Variants(SourceMediaSummary media, RoomQualityCeiling ceiling, OpenPlaybackRequest request)
    {
        var (audio, problem) = AudioTrack(media, request);
        return media.Video is not { Hdr: "sdr" } video || problem is not null || media.DurationMs <= 0
            ? []
            : [.. VideoVariantPolicy.Ladder(media, ceiling).Select(variant => new PlaybackOffer(
                new StreamTracks(variant.Track(video.Codec), audio),
                (variant.BitrateKbps / 1_000.0) + AudioMbps(media, audio),
                variant))];
    }

    // Track null và không có Problem: file không có tiếng.
    private static (MediaPlaybackTrack? Track, PlaybackRefusal? Problem) AudioTrack(SourceMediaSummary media, OpenPlaybackRequest request)
    {
        if (media.Audio.Count == 0)
        {
            return (null, null);
        }

        if (request.AudioTrackIndex < 0 || request.AudioTrackIndex >= media.Audio.Count)
        {
            return (null, new PlaybackRefusal("audio_track_not_found", "File không có track âm thanh này."));
        }

        var audio = media.Audio[request.AudioTrackIndex];
        var tooManyChannels = audio.Codec == "aac" && audio.Channels > AacMaxChannels;
        var codec = request.AudioCodec;
        // Viewer xin phát thẳng file mà server phải đổi cách: họ chưa dò tiếng theo MSE.
        if (request.Method == PlaybackMethods.DirectPlay && (tooManyChannels || !MseSafeAudio.Contains(audio.Codec)))
        {
            codec = PlaybackAudioCodecs.Aac;
        }

        var copyable = CopyableAudio.Contains(audio.Codec) && !tooManyChannels;
        if (codec is not (PlaybackAudioCodecs.Flac or PlaybackAudioCodecs.Aac) && !(codec == PlaybackAudioCodecs.Copy && copyable))
        {
            return (null, new PlaybackRefusal("audio_not_copyable", "Âm thanh của file này phải mã hoá lại mới phát được."));
        }

        var bitrateKbps = codec != PlaybackAudioCodecs.Aac ? 0
            : audio.Channels > 2 ? AacMultichannelKbps
            : AacStereoKbps;
        return (new MediaPlaybackTrack(
            string.Create(CultureInfo.InvariantCulture, $"audio-{request.AudioTrackIndex}-{codec}"),
            MediaTrackKinds.Audio,
            codec,
            audio.Codec,
            request.AudioTrackIndex,
            bitrateKbps), null);
    }

    private static double AudioMbps(SourceMediaSummary media, MediaPlaybackTrack? audio) =>
        audio is null ? 0
        : audio.BitrateKbps > 0 ? audio.BitrateKbps / 1_000.0
        : media.Audio[audio.AudioTrackIndex].Channels * UnknownAudioKbpsPerChannel / 1_000.0;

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
