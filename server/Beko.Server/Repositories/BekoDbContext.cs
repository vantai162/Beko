using Microsoft.EntityFrameworkCore;

namespace Beko.Server.Repositories;

// beko.db (ADR 0002). Mỗi story thêm bảng của mình bằng migration.
public sealed class BekoDbContext(DbContextOptions<BekoDbContext> options) : DbContext(options)
{
    public DbSet<TelemetryRow> Telemetry => Set<TelemetryRow>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        var telemetry = modelBuilder.Entity<TelemetryRow>();
        telemetry.ToTable("telemetry");
        telemetry.HasKey(t => t.Id);
        telemetry.Property(t => t.Id).HasColumnName("id");
        telemetry.Property(t => t.RoomId).HasColumnName("room_id").IsRequired();
        telemetry.Property(t => t.ViewerId).HasColumnName("viewer_id");
        telemetry.Property(t => t.AtServerMs).HasColumnName("at_server_ms");
        telemetry.Property(t => t.Kind).HasColumnName("kind").IsRequired();
        telemetry.Property(t => t.PayloadJson).HasColumnName("payload_json").IsRequired();
        telemetry.HasIndex(t => new { t.RoomId, t.AtServerMs }).HasDatabaseName("ix_telemetry_room_time");
    }
}

// Không khoá ngoại: Room hết hạn thì số đo vẫn giữ cho báo cáo (state-persistence.md). viewer_id là id Viewer của
// phiên (v-xxxx) vì bảng viewers chưa có; đổi khi story persistence thêm danh tính Viewer.
public sealed class TelemetryRow
{
    public long Id { get; set; }
    public required string RoomId { get; init; }
    public string? ViewerId { get; init; }
    public long AtServerMs { get; init; }
    public required string Kind { get; init; }
    public required string PayloadJson { get; init; }
}
