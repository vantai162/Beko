using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Beko.Server.Repositories.Migrations
{
    /// <inheritdoc />
    public partial class AddTelemetry : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "telemetry",
                columns: table => new
                {
                    id = table.Column<long>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    room_id = table.Column<string>(type: "TEXT", nullable: false),
                    viewer_id = table.Column<string>(type: "TEXT", nullable: true),
                    at_server_ms = table.Column<long>(type: "INTEGER", nullable: false),
                    kind = table.Column<string>(type: "TEXT", nullable: false),
                    payload_json = table.Column<string>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_telemetry", x => x.id);
                });

            migrationBuilder.CreateIndex(
                name: "ix_telemetry_room_time",
                table: "telemetry",
                columns: new[] { "room_id", "at_server_ms" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "telemetry");
        }
    }
}
