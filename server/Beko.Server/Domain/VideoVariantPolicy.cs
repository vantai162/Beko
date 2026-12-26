using System.Globalization;
using Beko.Server.Contracts;

namespace Beko.Server.Domain;

// Một mức Transcode hình. MaxFps 0: giữ mọi frame của Original. BitrateKbps là trần, cũng là số tính vào ngân sách upload.
public sealed record VideoVariant(int Height, int MaxFps, int BitrateKbps, string Label)
{
    // Cùng khoá là cùng một EncodeRun trong Room, nên Viewer cùng mức dùng chung một ffmpeg.
    public MediaPlaybackTrack Track(string sourceCodec) => new(
        string.Create(CultureInfo.InvariantCulture, $"video-h264-{Height}p{MaxFps}"),
        MediaTrackKinds.Video,
        PlaybackVideoCodecs.H264,
        sourceCodec,
        BitrateKbps: BitrateKbps,
        Height: Height,
        MaxFps: MaxFps);
}

// Các mức suy từ Original (quality.md mục 4, 5): không upscale, không vượt Quality Ceiling. Hàm thuần.
public static class VideoVariantPolicy
{
    // Lựa chọn: mã hoá 1080p từ nguồn 4K còn nhanh hơn thời gian thực trên CPU (docs/research/media-delivery.md mục 9);
    // cao hơn thì chưa đo được là theo kịp.
    public const int LiveTranscodeMaxHeight = 1080;

    // fps đo được dao động quanh số danh nghĩa (60,002): không coi là vượt trần.
    public const double FpsTolerance = 0.05;

    private const double HighFps = 30;

    // Hạ fps là bỏ một nửa số frame, để nhịp vẫn đều. Không xuống dưới nhịp phim 24000/1001: phim 24–30 fps không có bậc này.
    // Lựa chọn UX.
    private const double MinReducedFps = 24_000.0 / 1_001;

    private static readonly int[] StandardHeights = [1440, 1080, 720, 480, 360];

    // Bitrate SDR YouTube khuyên cho 24–30 fps và 48–60 fps (support.google.com/youtube/answer/1722171).
    private static readonly (int Height, int Kbps, int HighFpsKbps)[] Bitrates =
        [(360, 1_000, 1_500), (480, 2_500, 4_000), (720, 5_000, 7_500), (1080, 8_000, 12_000)];

    public static bool ExceedsCeiling(SourceMediaSummary media, RoomQualityCeiling ceiling) =>
        media.Video is { } video && (video.Height > ceiling.MaxHeight || ExceedsFps(media, ceiling));

    // Cao nhất trước, đúng thứ tự hạ của Degrade then Skip (quality.md mục 17): hết bậc độ phân giải mới tới bậc fps.
    public static IReadOnlyList<VideoVariant> Ladder(SourceMediaSummary media, RoomQualityCeiling ceiling)
    {
        if (media.Video is not { } video)
        {
            return [];
        }

        // H.264 4:2:0 cần chiều cao chẵn.
        var top = Math.Min(Math.Min(video.Height, ceiling.MaxHeight), LiveTranscodeMaxHeight) / 2 * 2;
        var maxFps = ExceedsFps(media, ceiling) ? ceiling.MaxFps : 0;
        var fps = maxFps > 0 ? maxFps : media.Fps.TrueFps;
        var heights = StandardHeights.Where(h => h < top).Prepend(top).ToArray();
        var ladder = heights.Select(height => Variant(height, maxFps, fps));
        var halfFps = (int)Math.Round(fps / 2);
        return fps / 2 >= MinReducedFps - FpsTolerance
            ? [.. ladder, Variant(heights[^1], halfFps, halfFps)]
            : [.. ladder];
    }

    private static VideoVariant Variant(int height, int maxFps, double fps)
    {
        var rate = Bitrates.FirstOrDefault(b => b.Height >= height, Bitrates[^1]);
        return new VideoVariant(
            height,
            maxFps,
            fps > HighFps + FpsTolerance ? rate.HighFpsKbps : rate.Kbps,
            string.Create(CultureInfo.InvariantCulture, $"{height}p · {fps:0.###} fps · H.264"));
    }

    private static bool ExceedsFps(SourceMediaSummary media, RoomQualityCeiling ceiling) =>
        media.Fps.TrueFps > ceiling.MaxFps + FpsTolerance;
}
