using System.Globalization;
using Beko.Server.Contracts;

namespace Beko.Server.Domain;

public sealed record CeilingResolutionResult(
    bool Succeeded,
    RoomQualityCeiling? RoomCeiling,
    string? ErrorCode,
    string? ErrorMessage);

public sealed record ResourceAdmissionResult(
    bool Allowed,
    string? ErrorCode,
    string? ErrorMessage);

public static class InstanceQualityPolicy
{
    public static CeilingResolutionResult ResolveRoomCeiling(
        QualityCeilingSpec instanceCeiling,
        int? requestedMaxHeight,
        int? requestedMaxFps,
        double? requestedReservedUploadMbps)
    {
        var height = requestedMaxHeight ?? instanceCeiling.MaxHeight;
        if (height <= 0)
        {
            return new CeilingResolutionResult(false, null, "invalid_request", "Độ phân giải tối đa của Room phải lớn hơn 0.");
        }

        if (height > instanceCeiling.MaxHeight)
        {
            return new CeilingResolutionResult(
                false,
                null,
                "ceiling_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"Độ phân giải của Room ({height}p) vượt Quality Ceiling của instance ({instanceCeiling.MaxHeight}p)."));
        }

        var fps = requestedMaxFps ?? instanceCeiling.MaxFps;
        if (fps <= 0)
        {
            return new CeilingResolutionResult(false, null, "invalid_request", "Fps tối đa của Room phải lớn hơn 0.");
        }

        if (fps > instanceCeiling.MaxFps)
        {
            return new CeilingResolutionResult(
                false,
                null,
                "ceiling_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"Fps của Room ({fps} fps) vượt Quality Ceiling của instance ({instanceCeiling.MaxFps} fps)."));
        }

        var reservedUpload = requestedReservedUploadMbps ?? InstanceDefaults.DefaultRoomReservedUploadMbps;
        if (double.IsNaN(reservedUpload) || double.IsInfinity(reservedUpload) || reservedUpload < 0)
        {
            return new CeilingResolutionResult(false, null, "invalid_request", "Upload dự phòng của Room không hợp lệ.");
        }

        if (reservedUpload > instanceCeiling.TotalUploadMbps)
        {
            return new CeilingResolutionResult(
                false,
                null,
                "ceiling_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"Upload dự phòng của Room ({reservedUpload:0.##} Mbit/s) vượt tổng ngân sách upload của instance ({instanceCeiling.TotalUploadMbps:0.##} Mbit/s)."));
        }

        return new CeilingResolutionResult(
            true,
            new RoomQualityCeiling(height, fps, reservedUpload),
            null,
            null);
    }

    public static ResourceAdmissionResult CanCreateRoom(
        QualityCeilingSpec instanceCeiling,
        int maxConcurrentRooms,
        int activeRoomCount,
        double currentUsedUploadMbps,
        double newRoomReservedUploadMbps)
    {
        if (activeRoomCount >= maxConcurrentRooms)
        {
            return new ResourceAdmissionResult(
                false,
                "instance_capacity_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"Instance đã đạt giới hạn {maxConcurrentRooms} Room chạy đồng thời."));
        }

        return CanAllocateUpload(instanceCeiling.TotalUploadMbps, currentUsedUploadMbps, newRoomReservedUploadMbps);
    }

    public static ResourceAdmissionResult CanAllocateStreamResources(
        QualityCeilingSpec instanceCeiling,
        double currentUsedUploadMbps,
        int currentUsedEncodeSlots,
        double additionalUploadMbps,
        int additionalEncodeSlots)
    {
        if (double.IsNaN(additionalUploadMbps) || double.IsInfinity(additionalUploadMbps) || additionalUploadMbps < 0 || additionalEncodeSlots < 0)
        {
            return new ResourceAdmissionResult(false, "invalid_request", "Giá trị tài nguyên yêu cầu không hợp lệ.");
        }

        var uploadCheck = CanAllocateUpload(instanceCeiling.TotalUploadMbps, currentUsedUploadMbps, additionalUploadMbps);
        if (!uploadCheck.Allowed)
        {
            return uploadCheck;
        }

        if (currentUsedEncodeSlots + additionalEncodeSlots > instanceCeiling.MaxConcurrentEncodeSlots)
        {
            return new ResourceAdmissionResult(
                false,
                "instance_encode_slots_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"Instance đang dùng {currentUsedEncodeSlots}/{instanceCeiling.MaxConcurrentEncodeSlots} luồng mã hoá lại; không đủ chỗ cho {additionalEncodeSlots} luồng mới."));
        }

        return new ResourceAdmissionResult(true, null, null);
    }

    private static ResourceAdmissionResult CanAllocateUpload(
        double totalUploadMbps,
        double currentUsedUploadMbps,
        double additionalUploadMbps)
    {
        if (currentUsedUploadMbps + additionalUploadMbps > totalUploadMbps + 1e-9)
        {
            return new ResourceAdmissionResult(
                false,
                "instance_upload_budget_exceeded",
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"Ngân sách upload dùng chung đã hết: đang dùng {currentUsedUploadMbps:0.##}/{totalUploadMbps:0.##} Mbit/s, không thể cấp thêm {additionalUploadMbps:0.##} Mbit/s."));
        }

        return new ResourceAdmissionResult(true, null, null);
    }
}
