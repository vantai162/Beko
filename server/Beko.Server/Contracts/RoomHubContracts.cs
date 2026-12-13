namespace Beko.Server.Contracts;

// Contract web ↔ coordinator (docs/research/service-boundary.md); đổi cùng web/src/lib/contracts.ts.
public sealed record ClockPong(long ClientSendMs, long ServerReceiveMs, long ServerSendMs);

public sealed record CoordinatorHealth(MediaHealth? Media, double? MediaRttMs, string? MediaError);
