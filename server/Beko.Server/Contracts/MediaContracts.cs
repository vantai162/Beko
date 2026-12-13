namespace Beko.Server.Contracts;

// Contract coordinator → media server (docs/research/service-boundary.md); đổi cùng media/internal/api/contract.go.
public sealed record MediaHealth(string BootId, string Version);
