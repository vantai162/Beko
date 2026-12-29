namespace Beko.Server.Contracts;

// Contract web ↔ coordinator và coordinator → media server cho Media Analysis (#55); đổi cùng
// media/internal/api/analysis_contract.go và web/src/lib/contracts.ts.

// FpsVerdict là kết luận về nhịp frame của Media Analysis: fps thật so với fps file khai (quality.md mục 12).
public sealed record FpsVerdict(
    double TrueFps,
    double ClaimedFps,
    string Kind,
    string Tier,
    string FieldOrder,
    int FramesAnalyzed,
    int TelecineFrames)
{
    // ClaimMismatchRatio = 1% (media-analysis-fps.md §8): lệch quá ngưỡng này thì Host được báo.
    public const double ClaimMismatchRatio = 0.01;

    public bool ClaimedDiffersFromTrue =>
        TrueFps > 0 && Math.Abs(ClaimedFps - TrueFps) / TrueFps > ClaimMismatchRatio;
}

public sealed record VideoTrackInfo(
    string Codec,
    int Width,
    int Height,
    string PixFmt,
    string Hdr,
    bool Interlaced,
    long BitrateBps,
    string? Profile = null,
    int Level = 0);

public sealed record AudioTrackInfo(string Codec, int Channels, string Language);

public sealed record SubtitleTrackInfo(string Codec, string Language);

// CostWarning là cảnh báo chi phí hiện cạnh file trong library; Detail nói vì sao, không ẩn.
public sealed record CostWarning(string Kind, string Detail);

// MediaAnalysis là kết quả phân tích một Media File, lưu lại theo nội dung file. StartTimeMs null: kết quả lưu từ trước khi
// có trường này, phải phân tích lại mới phát được (docs/research/media-delivery.md mục 7).
public sealed record MediaAnalysis(
    string FileKey,
    string Path,
    string FormatName,
    long DurationMs,
    FpsVerdict Fps,
    VideoTrackInfo? Video,
    IReadOnlyList<AudioTrackInfo> Audio,
    IReadOnlyList<SubtitleTrackInfo> Subtitles,
    IReadOnlyList<CostWarning> Warnings,
    long AnalyzedAtMs,
    long SizeBytes,
    long ModifiedAtMs,
    long? StartTimeMs = null);

// POST /api/library/analysis: phân tích một file trong thư mục media của instance.
public sealed record AnalyzeMediaFileRequest(string Path, bool ForceIdet = false);

// GET /api/library/media-files: file video trong thư mục media của instance. Path là đường dẫn dùng làm Source, Name là
// đường dẫn tính từ thư mục media để hiện cho người đọc. Truncated: thư mục có nhiều file hơn số trả về.
public sealed record LibraryFolder(
    IReadOnlyList<LibraryFolderFile> Files,
    bool Truncated,
    LibraryUploadLimits? Upload = null);

// Giới hạn của PUT /api/library/media-files/{name}, để giao diện khoá kèm lý do và báo ngay lúc chọn file: trình duyệt
// thường chỉ thấy lỗi của server sau khi đã gửi một phần phim. LockedReason null là tải được.
public sealed record LibraryUploadLimits(string? LockedReason, long MaxBytes);

public sealed record LibraryFolderFile(string Path, string Name, long SizeBytes, long ModifiedAtMs);

// Kết quả trả về kèm cờ cho biết có phải đọc lại từ kết quả đã lưu không.
public sealed record AnalyzeMediaFileResponse(MediaAnalysis Analysis, bool FromCache);

// POST /v1/analysis (media server) và kết quả trả về.
public sealed record MediaAnalyzeRequest(string Path, bool ForceIdet, long BitrateHeavyBps);

public sealed record MediaAnalyzeResponse(
    string Path,
    string FormatName,
    long DurationMs,
    FpsVerdict Fps,
    VideoTrackInfo? Video,
    IReadOnlyList<AudioTrackInfo> Audio,
    IReadOnlyList<SubtitleTrackInfo> Subtitles,
    IReadOnlyList<CostWarning> Warnings,
    long AnalyzedAtMs,
    bool ForceIdet,
    long BitrateHeavyBps,
    long StartTimeMs = 0);
