namespace Beko.Server.Domain;

public static class InstanceDefaults
{
    // Lựa chọn UX: trần mặc định của instance cho phép tới 2160p @ 60 fps nếu admin không thu hẹp qua env.
    public const int DefaultMaxHeight = 2160;
    public const int DefaultMaxFps = 60;

    // Nguồn docs/research/transcode-variants.md §9 (MaxEncodeSlotsGpu = 4; CPU khuyến nghị đặt 2 qua env).
    public const int DefaultMaxConcurrentEncodeSlots = 4;

    // Lựa chọn UX: ngân sách upload mặc định 100 Mbit/s dùng chung giữa các Room khi chưa tự đo được.
    public const double DefaultTotalUploadMbps = 100.0;

    // Lựa chọn UX: giới hạn số Room chạy đồng thời trên một máy self-host nhóm nhỏ.
    public const int DefaultMaxConcurrentRooms = 8;

    // Lựa chọn UX: mỗi Room tự giữ một phần dự phòng upload tối thiểu nếu Host không khai báo cụ thể.
    public const double DefaultRoomReservedUploadMbps = 0.0;

    // Lựa chọn UX: khoá tạm caller sau 5 lần đoán sai trong 5 phút trong vòng 15 phút (user-journey.md mục 7).
    public const int AdminMaxFailedAttempts = 5;
    public const long AdminFailureWindowMs = 5 * 60 * 1_000L;
    public const long AdminLockoutDurationMs = 15 * 60 * 1_000L;

    // Lựa chọn UX: thời hạn token nhớ quyền admin trên trình duyệt trước khi cần xác thực lại.
    public const long AdminSessionTtlMs = 30L * 24 * 60 * 60 * 1_000;
}
