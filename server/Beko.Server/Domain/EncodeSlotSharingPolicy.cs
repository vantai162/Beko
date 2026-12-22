using System.Globalization;

namespace Beko.Server.Domain;

// Cách xử lý khi server đã dùng hết slot mã hoá. Không bao giờ là "chờ": Viewer dùng chung Variant đang chạy hoặc
// Degrade then Skip (quality.md mục 24).
public static class EncodeSharingActions
{
    public const string None = "none";
    public const string ShareRunningVariant = "shareRunningVariant";
    public const string DegradeThenSkip = "degradeThenSkip";
    public const string Skip = "skip";
}

public sealed record EncodeSharingDecision(string Action, string Reason, string Message)
{
    public bool SharesExisting => Action == EncodeSharingActions.ShareRunningVariant;
}

// Quyết định của coordinator khi một Viewer xin thêm luồng mã hoá. Hàm thuần: không DI, không I/O.
public static class EncodeSlotSharingPolicy
{
    // Lý do gửi kèm QualityChanged (service-boundary.md): server quá tải.
    public const string ReasonServerLoad = "serverLoad";

    // remainingSlots: slot mã hoá còn trống của instance.
    // roomHasRunningVariant: Room đã có ít nhất một Variant đang mã hoá để chia sẻ.
    // viewerCanUseRunningVariant: máy Viewer phát được Variant đang chạy thấp nhất; null khi coordinator chưa biết
    // (media server kiểm lần cuối và trả lý do nếu không gắn được).
    // degradeAllowed: Viewer có cho tạm hạ khi lag không (quality.md mục 19).
    public static EncodeSharingDecision Resolve(
        int remainingSlots,
        bool roomHasRunningVariant,
        bool? viewerCanUseRunningVariant,
        bool degradeAllowed)
    {
        if (remainingSlots > 0)
        {
            return new EncodeSharingDecision(EncodeSharingActions.None, "", "");
        }

        if (roomHasRunningVariant && viewerCanUseRunningVariant != false)
        {
            var shareMessage = viewerCanUseRunningVariant == true
                ? "Server đang mã hoá tối đa; bạn dùng chung Variant đang chạy thấp hơn mức máy bạn xem được, không phải chờ."
                : "Server đang mã hoá tối đa; bạn dùng chung Variant đang chạy. Nếu máy bạn không phát được mức đó, bạn sẽ được báo kèm lý do, không phải chờ.";
            return new EncodeSharingDecision(EncodeSharingActions.ShareRunningVariant, ReasonServerLoad, shareMessage);
        }

        var fallbackMessage = degradeAllowed
            ? "Server đang mã hoá tối đa và không có Variant đang chạy nào máy bạn phát được: Degrade then Skip sẽ lo, không phải chờ."
            : "Server đang mã hoá tối đa và bạn đã tắt cho tạm hạ chất lượng: bạn bị bỏ qua thay vì phải chờ.";
        return new EncodeSharingDecision(
            degradeAllowed ? EncodeSharingActions.DegradeThenSkip : EncodeSharingActions.Skip,
            ReasonServerLoad,
            fallbackMessage);
    }

    // Tên Variant theo thông số thật, không dùng nhãn trừu tượng (quality.md mục 5).
    public static string DescribeVariant(int height, double fps, string codec) =>
        string.Create(
            CultureInfo.InvariantCulture,
            $"{height}p{fps:0.###} {codec}");
}
