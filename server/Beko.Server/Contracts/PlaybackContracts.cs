namespace Beko.Server.Contracts;

// Contract web ↔ coordinator cho phát Media File từ server (#47, docs/adr/0003); đổi cùng web/src/lib/contracts.ts.
public static class PlaybackMethods
{
    public const string DirectPlay = "directPlay";
    public const string Remux = "remux";
    public const string TranscodeAudio = "transcodeAudio";
    public const string TranscodeVideo = "transcodeVideo";
    // Viewer tự chọn khi không có hình phát được hoặc server quá tải.
    public const string AudioOnly = "audioOnly";
}

public static class PlaybackVideoCodecs
{
    public const string Copy = "copy";
    public const string H264 = "h264";
}

public static class PlaybackAudioCodecs
{
    public const string Copy = "copy";
    public const string Flac = "flac";
    public const string Aac = "aac";
}

public sealed record OpenPlaybackRequest(
    int SourceSeq,
    string Method,
    int AudioTrackIndex = 0,
    string AudioCodec = PlaybackAudioCodecs.Copy,
    // Mức Transcode hình Viewer chọn; null: mức cao nhất server cho phép.
    int? VideoHeight = null,
    // Trần fps của mức đó, đúng như VariantOption.MaxFps; null hoặc 0: fps cao nhất ở chiều cao ấy.
    int? VideoMaxFps = null,
    // Degrade then Skip tự xin, không phải Viewer chọn: hết chỗ thì nhận mức thấp hơn còn chỗ hoặc giữ thứ đang phát, không
    // bao giờ bị lấy mất hình (quality.md mục 24).
    bool Automatic = false);

public static class PlaybackGrantStatuses
{
    public const string Ready = "ready";
    public const string SlotExhausted = "slot_exhausted";
    public const string UploadExhausted = "upload_exhausted";
    public const string Unavailable = "unavailable";
}

// Một mức trong hộp thoại chọn; không cấp được thì vẫn hiện, kèm LockedReason. Running: có người trong Room đang xem.
// MaxFps 0: giữ mọi frame. (Height, MaxFps) định danh một mức; danh sách xếp từ cao xuống thấp theo thứ tự hạ.
public sealed record VariantOption(int Height, int MaxFps, string Label, bool Available, bool Running, string? LockedReason);

// Remux và Transcode phát qua MSE. TimestampOffsetMs đưa PTS của file về thời gian media (media-delivery.md mục 7).
// AudioCodec: cách coordinator thật sự cấp, có thể khác yêu cầu; null: không có tiếng.
public sealed record PlaybackSegments(long DurationMs, long TimestampOffsetMs, bool HasVideo, string? AudioCodec);

// Ready: Url có playback ticket trong đó; là đường dẫn file khi Segments null, là gốc của các đoạn khi có Segments.
// Reason khác null khi cách phát không phải cách Viewer xin.
// SlotExhausted, UploadExhausted: Reason nói vì sao, Options là các mức; Url khác null là bản đang chạy để xem tạm.
// Unavailable: Code cho code, Reason cho người xem. Ready có Code: yêu cầu Automatic không được đúng mức vì server hết chỗ.
public sealed record PlaybackGrant(
    string Status,
    int SourceSeq,
    string? Url = null,
    string? Method = null,
    string? Code = null,
    string? Reason = null,
    PlaybackSegments? Segments = null,
    // Khác null khi hình được mã hoá lại.
    int? VideoHeight = null,
    int? VideoMaxFps = null,
    IReadOnlyList<VariantOption>? Options = null);
