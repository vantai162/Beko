using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Beko.Server.Repositories.Migrations
{
    /// <inheritdoc />
    public partial class AddRoomsAndViewers : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "viewers",
                columns: table => new
                {
                    id = table.Column<long>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    room_id = table.Column<string>(type: "TEXT", nullable: false),
                    viewer_id = table.Column<string>(type: "TEXT", nullable: false),
                    token_hash = table.Column<string>(type: "TEXT", nullable: false),
                    display_name = table.Column<string>(type: "TEXT", nullable: false),
                    joined_at_ms = table.Column<long>(type: "INTEGER", nullable: false),
                    join_seq = table.Column<long>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_viewers", x => x.id);
                });

            migrationBuilder.CreateTable(
                name: "rooms",
                columns: table => new
                {
                    id = table.Column<string>(type: "TEXT", nullable: false),
                    invite_code = table.Column<string>(type: "TEXT", nullable: false),
                    name = table.Column<string>(type: "TEXT", nullable: false),
                    host_viewer_row_id = table.Column<long>(type: "INTEGER", nullable: true),
                    source_kind = table.Column<string>(type: "TEXT", nullable: false),
                    source_ref = table.Column<string>(type: "TEXT", nullable: true),
                    anchor_position_ms = table.Column<long>(type: "INTEGER", nullable: false),
                    anchor_at_server_ms = table.Column<long>(type: "INTEGER", nullable: false),
                    playing = table.Column<bool>(type: "INTEGER", nullable: false),
                    last_alive_ms = table.Column<long>(type: "INTEGER", nullable: false),
                    settings_json = table.Column<string>(type: "TEXT", nullable: false),
                    created_at_ms = table.Column<long>(type: "INTEGER", nullable: false),
                    last_occupied_at_ms = table.Column<long>(type: "INTEGER", nullable: false),
                    expired_at_ms = table.Column<long>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_rooms", x => x.id);
                    table.ForeignKey(
                        name: "FK_rooms_viewers_host_viewer_row_id",
                        column: x => x.host_viewer_row_id,
                        principalTable: "viewers",
                        principalColumn: "id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateIndex(
                name: "ix_rooms_expired_at_ms",
                table: "rooms",
                column: "expired_at_ms");

            migrationBuilder.CreateIndex(
                name: "IX_rooms_host_viewer_row_id",
                table: "rooms",
                column: "host_viewer_row_id");

            migrationBuilder.CreateIndex(
                name: "ix_rooms_invite_code",
                table: "rooms",
                column: "invite_code",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_viewers_room_token_hash",
                table: "viewers",
                columns: new[] { "room_id", "token_hash" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_viewers_room_viewer_id",
                table: "viewers",
                columns: new[] { "room_id", "viewer_id" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "rooms");

            migrationBuilder.DropTable(
                name: "viewers");
        }
    }
}
