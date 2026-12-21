using Microsoft.EntityFrameworkCore;

namespace Beko.Server.Repositories;

// beko.db (ADR 0002). Mỗi story thêm bảng của mình bằng migration.
public sealed class BekoDbContext(DbContextOptions<BekoDbContext> options) : DbContext(options)
{
    public DbSet<TelemetryRow> Telemetry => Set<TelemetryRow>();
    public DbSet<MediaAnalysisRow> MediaAnalyses => Set<MediaAnalysisRow>();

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

        // Media Analysis (#55): một dòng cho mỗi phiên bản nội dung file, khoá là file_key (đường dẫn + kích thước +
        // mtime). File không đổi thì đọc lại dòng này thay vì chạy ffprobe lần nữa.
        var analyses = modelBuilder.Entity<MediaAnalysisRow>();
        analyses.ToTable("media_analysis");
        analyses.HasKey(a => a.FileKey);
        analyses.Property(a => a.FileKey).HasColumnName("file_key");
        analyses.Property(a => a.Path).HasColumnName("path").IsRequired();
        analyses.Property(a => a.ResultJson).HasColumnName("result_json").IsRequired();
        analyses.Property(a => a.AnalyzedAtMs).HasColumnName("analyzed_at_ms");
        analyses.HasIndex(a => a.Path).HasDatabaseName("ix_media_analysis_path");
    }
}

// Kết quả Media Analysis đã lưu. ResultJson giữ nguyên contract trả cho web để thêm trường không phải migration.
public sealed class MediaAnalysisRow
{
    public required string FileKey { get; init; }
    public required string Path { get; set; }
    public long AnalyzedAtMs { get; set; }
    public required string ResultJson { get; set; }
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
