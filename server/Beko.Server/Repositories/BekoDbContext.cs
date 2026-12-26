using Microsoft.EntityFrameworkCore;

namespace Beko.Server.Repositories;

// beko.db (ADR 0002). Mỗi story thêm bảng của mình bằng migration.
public sealed class BekoDbContext(DbContextOptions<BekoDbContext> options) : DbContext(options)
{
    public DbSet<TelemetryRow> Telemetry => Set<TelemetryRow>();
    public DbSet<MediaAnalysisRow> MediaAnalyses => Set<MediaAnalysisRow>();
    public DbSet<ViewerRow> Viewers => Set<ViewerRow>();
    public DbSet<RoomRow> Rooms => Set<RoomRow>();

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

        var viewers = modelBuilder.Entity<ViewerRow>();
        viewers.ToTable("viewers");
        viewers.HasKey(v => v.Id);
        viewers.Property(v => v.Id).HasColumnName("id");
        viewers.Property(v => v.RoomId).HasColumnName("room_id").IsRequired();
        viewers.Property(v => v.ViewerId).HasColumnName("viewer_id").IsRequired();
        viewers.Property(v => v.TokenHash).HasColumnName("token_hash").IsRequired();
        viewers.Property(v => v.DisplayName).HasColumnName("display_name").IsRequired();
        viewers.Property(v => v.JoinedAtMs).HasColumnName("joined_at_ms");
        viewers.Property(v => v.JoinSeq).HasColumnName("join_seq");
        viewers.HasIndex(v => new { v.RoomId, v.TokenHash })
            .IsUnique()
            .HasDatabaseName("ix_viewers_room_token_hash");
        viewers.HasIndex(v => new { v.RoomId, v.ViewerId }).HasDatabaseName("ix_viewers_room_viewer_id");

        // ADR 0002 / state-persistence.md: Room và playhead sống qua restart; Room hết hạn giữ tombstone qua expired_at_ms.
        var rooms = modelBuilder.Entity<RoomRow>();
        rooms.ToTable("rooms");
        rooms.HasKey(r => r.Id);
        rooms.Property(r => r.Id).HasColumnName("id");
        rooms.Property(r => r.InviteCode).HasColumnName("invite_code").IsRequired();
        rooms.Property(r => r.Name).HasColumnName("name").IsRequired();
        rooms.Property(r => r.HostViewerRowId).HasColumnName("host_viewer_row_id");
        rooms.Property(r => r.SourceKind).HasColumnName("source_kind").IsRequired();
        rooms.Property(r => r.SourceRef).HasColumnName("source_ref");
        rooms.Property(r => r.AnchorPositionMs).HasColumnName("anchor_position_ms");
        rooms.Property(r => r.AnchorAtServerMs).HasColumnName("anchor_at_server_ms");
        rooms.Property(r => r.Playing).HasColumnName("playing");
        rooms.Property(r => r.LastAliveMs).HasColumnName("last_alive_ms");
        rooms.Property(r => r.SettingsJson).HasColumnName("settings_json").IsRequired();
        rooms.Property(r => r.CreatedAtMs).HasColumnName("created_at_ms");
        rooms.Property(r => r.LastOccupiedAtMs).HasColumnName("last_occupied_at_ms");
        rooms.Property(r => r.ExpiredAtMs).HasColumnName("expired_at_ms");
        rooms.HasIndex(r => r.InviteCode).IsUnique().HasDatabaseName("ix_rooms_invite_code");
        rooms.HasIndex(r => r.ExpiredAtMs).HasDatabaseName("ix_rooms_expired_at_ms");
        rooms.HasOne(r => r.HostViewer)
            .WithMany()
            .HasForeignKey(r => r.HostViewerRowId)
            .OnDelete(DeleteBehavior.SetNull);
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

public sealed class ViewerRow
{
    public long Id { get; set; }
    public required string RoomId { get; init; }
    public required string ViewerId { get; set; }
    public required string TokenHash { get; init; }
    public required string DisplayName { get; set; }
    public long JoinedAtMs { get; set; }
    public long JoinSeq { get; set; }
}

public sealed class RoomRow
{
    public required string Id { get; init; }
    public required string InviteCode { get; set; }
    public required string Name { get; set; }
    public long? HostViewerRowId { get; set; }
    public ViewerRow? HostViewer { get; set; }
    public required string SourceKind { get; set; }
    public string? SourceRef { get; set; }
    public long AnchorPositionMs { get; set; }
    public long AnchorAtServerMs { get; set; }
    public bool Playing { get; set; }
    public long LastAliveMs { get; set; }
    public required string SettingsJson { get; set; }
    public long CreatedAtMs { get; set; }
    public long LastOccupiedAtMs { get; set; }
    public long? ExpiredAtMs { get; set; }
}
