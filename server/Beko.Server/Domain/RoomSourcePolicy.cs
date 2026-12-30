using Beko.Server.Contracts;

namespace Beko.Server.Domain;

// CONTEXT.md — Source, theo đúng thứ tự ưu tiên trong docs/product/overview.md.
public static class SourceKinds
{
    public const string MediaFile = "mediaFile";
    public const string ExternalUrl = "externalUrl";
    public const string VirtualBrowser = "virtualBrowser";
    public const string HostScreen = "hostScreen";

    public static readonly IReadOnlyList<string> Ordered =
    [
        MediaFile,
        ExternalUrl,
        VirtualBrowser,
        HostScreen,
    ];

    public static readonly IReadOnlySet<string> All =
        new HashSet<string>(Ordered, StringComparer.Ordinal);
}

// CONTEXT.md — Delivery Mode: cố định theo Source, trừ Media File do Host chọn.
public static class DeliveryModes
{
    public const string ClientPlayback = "clientPlayback";
    public const string ServerStream = "serverStream";

    public static readonly IReadOnlySet<string> All =
        new HashSet<string>([ClientPlayback, ServerStream], StringComparer.Ordinal);
}

// CONTEXT.md & skew-targets.md — Playout Priority cho Source live (Virtual Browser, Host Screen).
public static class PlayoutPriorities
{
    public const string Synchronized = "synchronized";
    public const string Interactive = "interactive";

    public static readonly IReadOnlySet<string> All =
        new HashSet<string>([Synchronized, Interactive], StringComparer.Ordinal);
}

public sealed record SourceResolutionResult(
    bool Succeeded,
    RoomSourceSpec? Spec,
    string? ErrorCode,
    string? ErrorMessage);

public static class RoomSourcePolicy
{
    public const int MaxTargetLength = 512;

    public static bool IsLive(string source) =>
        source is SourceKinds.VirtualBrowser or SourceKinds.HostScreen;

    public static bool CanChooseDeliveryMode(string source) =>
        source == SourceKinds.MediaFile;

    public static string DefaultDeliveryMode(string source) => source switch
    {
        SourceKinds.MediaFile or SourceKinds.ExternalUrl => DeliveryModes.ClientPlayback,
        SourceKinds.VirtualBrowser or SourceKinds.HostScreen => DeliveryModes.ServerStream,
        _ => DeliveryModes.ClientPlayback,
    };

    public static string? FixedDeliveryModeReason(string source) => source switch
    {
        SourceKinds.ExternalUrl =>
            "Cố định Client Playback: video nằm ở bên thứ ba nên server không nhận hay mã hoá lại luồng.",
        SourceKinds.VirtualBrowser =>
            "Cố định Server Stream: Virtual Browser chạy trên server nên phát tới Viewer qua WebRTC.",
        SourceKinds.HostScreen =>
            "Cố định Server Stream: Host Screen capture từ máy Host và đi qua SFU tới mọi Viewer.",
        _ => null,
    };

    // Mặc định theo sync-policy.md mục 5: Media File / External URL -> Wait for All; Source live -> Degrade then Skip.
    public static string DefaultSyncPolicy(string source) =>
        IsLive(source) ? SyncPolicies.DegradeThenSkip : SyncPolicies.WaitForAll;

    // Wait for All với Source live bị khoá khi Playout Priority là Interactive (sync-policy.md mục 4).
    public static bool IsSyncPolicyAllowed(string source, string? playoutPriority, string syncPolicy) =>
        !(IsLive(source) &&
          playoutPriority == PlayoutPriorities.Interactive &&
          syncPolicy == SyncPolicies.WaitForAll);

    public static SourceResolutionResult ResolveSelection(
        string? source,
        string? deliveryMode,
        string? playoutPriority,
        string? target,
        SourceMediaSummary? media = null)
    {
        var resolvedSource = string.IsNullOrWhiteSpace(source) ? SourceKinds.MediaFile : source.Trim();
        if (!SourceKinds.All.Contains(resolvedSource))
        {
            return new SourceResolutionResult(
                false,
                null,
                "invalid_source",
                "Source không hợp lệ (chấp nhận mediaFile, externalUrl, virtualBrowser, hostScreen).");
        }

        string resolvedMode;
        if (string.IsNullOrWhiteSpace(deliveryMode))
        {
            resolvedMode = DefaultDeliveryMode(resolvedSource);
        }
        else
        {
            var trimmedMode = deliveryMode.Trim();
            if (!DeliveryModes.All.Contains(trimmedMode))
            {
                return new SourceResolutionResult(
                    false,
                    null,
                    "invalid_delivery_mode",
                    "Delivery Mode chỉ chấp nhận clientPlayback hoặc serverStream.");
            }

            if (!CanChooseDeliveryMode(resolvedSource) && trimmedMode != DefaultDeliveryMode(resolvedSource))
            {
                return new SourceResolutionResult(
                    false,
                    null,
                    "invalid_delivery_mode",
                    FixedDeliveryModeReason(resolvedSource) ?? "Source này cố định Delivery Mode.");
            }

            resolvedMode = trimmedMode;
        }

        string? resolvedPriority = null;
        if (IsLive(resolvedSource))
        {
            if (string.IsNullOrWhiteSpace(playoutPriority))
            {
                resolvedPriority = PlayoutPriorities.Synchronized;
            }
            else
            {
                var trimmedPriority = playoutPriority.Trim();
                if (!PlayoutPriorities.All.Contains(trimmedPriority))
                {
                    return new SourceResolutionResult(
                        false,
                        null,
                        "invalid_playout_priority",
                        "Playout Priority chỉ chấp nhận synchronized hoặc interactive.");
                }

                resolvedPriority = trimmedPriority;
            }
        }

        var normalizedTarget = string.IsNullOrWhiteSpace(target) ? null : target.Trim();
        if (normalizedTarget is { Length: > MaxTargetLength })
        {
            normalizedTarget = normalizedTarget[..MaxTargetLength];
        }

        if (resolvedSource == SourceKinds.ExternalUrl && normalizedTarget is not null && !IsValidExternalHttpUrl(normalizedTarget))
        {
            return new SourceResolutionResult(
                false,
                null,
                "invalid_source_target",
                "External URL phải là đường dẫn http:// hoặc https:// hợp lệ.");
        }

        var attachedMedia = resolvedSource == SourceKinds.MediaFile ? media : null;
        return new SourceResolutionResult(
            true,
            new RoomSourceSpec(resolvedSource, resolvedMode, resolvedPriority, normalizedTarget, attachedMedia),
            null,
            null);
    }

    public static bool IsValidExternalHttpUrl(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
        (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps) &&
        !string.IsNullOrWhiteSpace(uri.Host);

    public static SourceMediaSummary? SummaryFromAnalysis(MediaAnalysis? analysis)
    {
        if (analysis is null)
        {
            return null;
        }

        return new SourceMediaSummary(
            analysis.Path,
            analysis.FormatName,
            analysis.DurationMs,
            analysis.Fps,
            analysis.Video,
            analysis.Audio,
            analysis.Warnings,
            analysis.StartTimeMs,
            analysis.Subtitles);
    }
}
