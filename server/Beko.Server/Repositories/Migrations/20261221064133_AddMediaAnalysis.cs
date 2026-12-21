using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Beko.Server.Repositories.Migrations
{
    /// <inheritdoc />
    public partial class AddMediaAnalysis : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "media_analysis",
                columns: table => new
                {
                    file_key = table.Column<string>(type: "TEXT", nullable: false),
                    path = table.Column<string>(type: "TEXT", nullable: false),
                    analyzed_at_ms = table.Column<long>(type: "INTEGER", nullable: false),
                    result_json = table.Column<string>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_media_analysis", x => x.file_key);
                });

            migrationBuilder.CreateIndex(
                name: "ix_media_analysis_path",
                table: "media_analysis",
                column: "path");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "media_analysis");
        }
    }
}
