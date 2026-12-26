using System.Globalization;
using Beko.Server.Contracts;

namespace Beko.Server.Domain;

// Một cách phát có thể cấp cho Viewer. Variant khác null: cần Transcode hình. Tracks null: Direct Play.
public sealed record PlaybackOffer(StreamTracks? Tracks, double UploadMbps, VideoVariant? Variant = null)
{
    public bool IsAudioOnly => Tracks is { Video: null };

    public bool IsOriginal => Variant is null && !IsAudioOnly;

    public string Method =>
        Variant is not null ? PlaybackMethods.TranscodeVideo
        : IsAudioOnly ? PlaybackMethods.AudioOnly
        : Tracks is null ? PlaybackMethods.DirectPlay
        : Tracks.Audio is null or { Codec: PlaybackAudioCodecs.Copy } ? PlaybackMethods.Remux
        : PlaybackMethods.TranscodeAudio;

    public string? EncodeTrackId => Variant is null ? null : Tracks?.Video?.Id;
}

// Phần còn trống khi không tính chính Viewer đang xin. RunningTrackIds: bản Transcode hình Viewer khác trong Room đang xem.
// Held: thứ chính họ đang phát; không bao giờ bị lấy lại chỉ vì họ hỏi lại hay vì ngân sách vừa giảm.
public sealed record PlaybackCapacity(
    int FreeEncodeSlots,
    int MaxEncodeSlots,
    double FreeUploadMbps,
    double TotalUploadMbps,
    IReadOnlySet<string> RunningTrackIds,
    PlaybackOffer? Held = null);

// Granted khác Wanted khi hết slot hoặc hết upload: bản xem tạm (null là không có gì để xem tạm), hoặc thứ thay thế cho một
// yêu cầu tự động, khi đó Status là Ready và Shortage nói vì sao.
public sealed record PlaybackAdmission(
    string Status,
    PlaybackOffer? Granted,
    string? Reason,
    IReadOnlyList<VariantOption> Options,
    string? Shortage = null);

// Hết Encode Slot hoặc hết upload thì không chặn cả phòng và không bắt chờ (quality.md mục 18, 21, 24): cho xem tạm bản đang
// chạy và để Viewer chọn. Hàm thuần.
public static class PlaybackAdmissionPolicy
{
    private const double Epsilon = 1e-9;

    // variants xếp từ cao xuống thấp. automatic: Degrade then Skip xin, không phải Viewer chọn, nên không bao giờ lấy mất hình
    // đang phát và không hiện hộp thoại chọn (quality.md mục 24).
    public static PlaybackAdmission Decide(
        PlaybackOffer wanted, IReadOnlyList<PlaybackOffer> variants, PlaybackCapacity capacity, bool automatic = false)
    {
        var options = variants.Select(v => Option(v, capacity)).ToArray();
        var problem = Problem(wanted, capacity);
        if (problem is null)
        {
            return new PlaybackAdmission(PlaybackGrantStatuses.Ready, wanted, null, options);
        }

        var held = StillAllowed(capacity.Held, variants);
        var fitting = variants
            .SkipWhile(v => wanted.Variant is not null && v.Variant != wanted.Variant)
            .Where(v => Problem(v, capacity) is null)
            .ToList();
        if (automatic && (fitting.FirstOrDefault() ?? held) is { } substitute)
        {
            return new PlaybackAdmission(PlaybackGrantStatuses.Ready, substitute, problem.Reason, options, problem.Code);
        }

        var running = fitting.FirstOrDefault(v => IsRunning(v, capacity));
        return new PlaybackAdmission(problem.Code, Better(held, running), problem.Reason, options);
    }

    // Trần của Room vừa hạ thì mức cũ không còn trong danh sách. Bản gốc thì nơi gọi đã xét.
    private static PlaybackOffer? StillAllowed(PlaybackOffer? held, IReadOnlyList<PlaybackOffer> variants) =>
        held?.Variant is null || variants.Contains(held) ? held : null;

    // Có hình hơn chỉ có tiếng, bản gốc hơn bản mã hoá lại, còn lại thì mức cao hơn.
    private static PlaybackOffer? Better(PlaybackOffer? held, PlaybackOffer? running) =>
        held is null || (running is not null && Rank(running) > Rank(held)) ? running : held;

    private static int Rank(PlaybackOffer offer) => offer.IsAudioOnly ? 0 : offer.Variant?.Height ?? int.MaxValue;

    private static VariantOption Option(PlaybackOffer offer, PlaybackCapacity capacity)
    {
        var problem = Problem(offer, capacity);
        return new VariantOption(
            offer.Variant!.Height, offer.Variant.MaxFps, offer.Variant.Label, problem is null, IsRunning(offer, capacity), problem?.Reason);
    }

    private static PlaybackRefusal? Problem(PlaybackOffer offer, PlaybackCapacity capacity)
    {
        // Chỉ âm thanh là lối thoát cuối cùng nên luôn được, dù hơi quá ngân sách.
        if (offer == capacity.Held || offer.IsAudioOnly)
        {
            return null;
        }

        if (offer.UploadMbps > capacity.FreeUploadMbps + Epsilon)
        {
            return new PlaybackRefusal(
                PlaybackGrantStatuses.UploadExhausted,
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"Server quá tải: cần {offer.UploadMbps:0.#} Mbit/s nhưng upload chỉ còn {Math.Max(0, capacity.FreeUploadMbps):0.#}/{capacity.TotalUploadMbps:0.#} Mbit/s."));
        }

        return offer.EncodeTrackId is not null && !IsRunning(offer, capacity) && capacity.FreeEncodeSlots <= 0
            ? new PlaybackRefusal(
                PlaybackGrantStatuses.SlotExhausted,
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"Server quá tải: đã dùng hết {capacity.MaxEncodeSlots} Encode Slot nên không mở thêm mức mới được."))
            : null;
    }

    private static bool IsRunning(PlaybackOffer offer, PlaybackCapacity capacity) =>
        offer.EncodeTrackId is { } id && capacity.RunningTrackIds.Contains(id);
}
