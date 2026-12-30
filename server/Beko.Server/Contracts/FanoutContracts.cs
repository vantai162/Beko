namespace Beko.Server.Contracts;

// Contract coordinator → media server cho Server Stream (#72, #73); đổi cùng
// media/internal/api/fanout.go. Mọi timestamp là UTC epoch milliseconds.

// Body của PUT /v1/fanout/{roomId}: trạng thái mong muốn của một Room, idempotent.
public sealed record MediaFanoutState(
    string SourcePath,
    int AudioIndex,
    int AudioBitrateKbps,
    IReadOnlyList<MediaFanoutLayer> Layers);

public sealed record MediaFanoutLayer(
    string Id,
    int Height,
    int MaxFps,
    int BitrateKbps,
    int KeyframeStep = 0);

// SDP offer do media server gom đủ ICE candidate trước khi trả (docs/research/service-boundary.md).
public sealed record ServerStreamOffer(string Sdp);

public sealed record ServerStreamAnswer(string Sdp);

public sealed record ServerStreamLayerRequest(
    int Height = 0,
    int MaxFps = 0,
    int OpusBitrateKbps = 0);

public sealed record ServerStreamLayerResponse(string LayerId);
