using Beko.Server.Domain;

namespace Beko.Server.Tests.Domain;

// Tạo trước Variant (#57, quality.md mục 6): ước tính có nguồn, không upscale, hệ quả của lựa chọn luôn được nói ra.
public sealed class PreEncodePolicyTests
{
    private static PreEncodePlanRequest Request(
        string scope = PreEncodeScopes.File,
        int targetHeight = 720,
        int originalHeight = 1080,
        long durationMs = 7_200_000,
        bool hasGpu = true,
        bool allowPreEncode = true) =>
        new(scope, targetHeight, originalHeight, durationMs, hasGpu, allowPreEncode);

    [Fact]
    public void EstimatesMatchTheMeasuredMovieNumbersForTwoHoursAt720p()
    {
        var cpu = PreEncodePolicy.Plan(Request(hasGpu: false));
        var gpu = PreEncodePolicy.Plan(Request(hasGpu: true));

        Assert.True(cpu.Allowed);
        Assert.Equal("libx264", cpu.Backend);
        Assert.InRange(cpu.EstimatedOutputBytes / 1_000_000_000.0, 0.68, 0.78);
        Assert.InRange(cpu.EstimatedEncodeMs / 60_000.0, 8, 10);

        Assert.Equal("h264_nvenc", gpu.Backend);
        Assert.InRange(gpu.EstimatedOutputBytes / 1_000_000_000.0, 1.52, 1.72);
        Assert.True(gpu.EstimatedEncodeMs < cpu.EstimatedEncodeMs);
    }

    [Fact]
    public void NeverUpscalesAboveOriginalAndSaysSo()
    {
        var plan = PreEncodePolicy.Plan(Request(targetHeight: 2160, originalHeight: 1080));
        var atOriginal = PreEncodePolicy.Plan(Request(targetHeight: 1080, originalHeight: 1080));

        Assert.True(plan.Allowed);
        Assert.True(plan.Capped);
        Assert.Equal(1080, plan.TargetHeight);
        Assert.Equal(atOriginal.EstimatedOutputBytes, plan.EstimatedOutputBytes);
        Assert.False(atOriginal.Capped);
    }

    [Fact]
    public void DisabledPreEncodeIsLockedWithReasonRatherThanHidden()
    {
        var plan = PreEncodePolicy.Plan(Request(allowPreEncode: false));
        var consequence = PreEncodePolicy.Describe(allowPreEncode: false, hasGpu: true);

        Assert.False(plan.Allowed);
        Assert.Equal("pre_encode_disabled", plan.ErrorCode);
        Assert.False(consequence.CanPreEncode);
        Assert.False(string.IsNullOrWhiteSpace(consequence.LockedReason));
        Assert.Contains("Skip", plan.Consequence);
    }

    [Fact]
    public void WithoutGpuTheHostIsToldWeakViewersMayBeSkipped()
    {
        var consequence = PreEncodePolicy.Describe(allowPreEncode: true, hasGpu: false);
        var withGpu = PreEncodePolicy.Describe(allowPreEncode: true, hasGpu: true);

        Assert.True(consequence.CanPreEncode);
        Assert.Contains("không có GPU", consequence.Message);
        Assert.Contains("Skip", consequence.Message);
        Assert.Contains("GPU", withGpu.Message);
    }

    [Fact]
    public void RejectsUnknownScopeAndMissingDuration()
    {
        Assert.Equal("invalid_request", PreEncodePolicy.Plan(Request(scope: "room")).ErrorCode);
        Assert.Equal("invalid_request", PreEncodePolicy.Plan(Request(durationMs: 0)).ErrorCode);
        Assert.True(PreEncodePolicy.Plan(Request(scope: PreEncodeScopes.Library)).Allowed);
    }

    [Fact]
    public void DescribeEstimateUsesRealUnits()
    {
        Assert.Equal("~0.73 GB, ~9 phút", PreEncodePolicy.DescribeEstimate(730_000_000, 540_000));
    }
}
