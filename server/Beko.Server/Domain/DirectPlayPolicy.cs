using System.Globalization;
using Beko.Server.Contracts;

namespace Beko.Server.Domain;

public sealed record PlaybackRefusal(string Code, string Reason);

// Khi nào coordinator phát thẳng file gốc (docs/research/media-delivery.md mục 5, 7). Hàm thuần: không DI, không I/O.
public static class DirectPlayPolicy
{
    private const string NotBuiltYet = "Beko chưa phát được cách này.";

    // null: Direct Play được.
    public static PlaybackRefusal? Refuse(
        RoomSourceSpec source,
        RoomQualityCeiling ceiling,
        OpenPlaybackRequest request)
    {
        if (source.Source != SourceKinds.MediaFile || source.DeliveryMode != DeliveryModes.ClientPlayback)
        {
            return new PlaybackRefusal("source_not_supported", "Source đang chọn không phát bằng Client Playback của Media File.");
        }

        if (source.Media is not { StartTimeMs: { } startTimeMs } media)
        {
            return new PlaybackRefusal("not_analyzed", "File chưa có Media Analysis mới nhất: Host phân tích file trong Library rồi chọn lại Source.");
        }

        if (media.Video is { } video && video.Height > ceiling.MaxHeight)
        {
            return new PlaybackRefusal(
                "ceiling_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"File {video.Height}p vượt Quality Ceiling {ceiling.MaxHeight}p của Room nên cần Transcode hình. {NotBuiltYet}"));
        }

        if (media.Fps.TrueFps > ceiling.MaxFps)
        {
            return new PlaybackRefusal(
                "ceiling_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"File {media.Fps.TrueFps:0.###} fps vượt Quality Ceiling {ceiling.MaxFps} fps của Room nên cần Transcode hình. {NotBuiltYet}"));
        }

        if (request.Method != PlaybackMethods.DirectPlay)
        {
            return new PlaybackRefusal("method_not_available", $"Máy bạn cần Remux hoặc Transcode cho file này. {NotBuiltYet}");
        }

        if (ContentType(media) is null)
        {
            return new PlaybackRefusal("needs_remux", $"Chỉ MP4 và WebM phát thẳng được; file này cần Remux. {NotBuiltYet}");
        }

        // Không dựa vào cách trình duyệt tự xử lý start_time: lệch ở đây là lệch hình mà mediaTime không thấy.
        if (startTimeMs != 0)
        {
            return new PlaybackRefusal("needs_remux", $"Mốc thời gian của file không bắt đầu từ 0 nên cần Remux để không lệch hình. {NotBuiltYet}");
        }

        return request.AudioTrackIndex == 0
            ? null
            : new PlaybackRefusal("needs_remux", $"Phát track âm thanh khác mặc định cần Remux. {NotBuiltYet}");
    }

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
