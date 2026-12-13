# 0002. Coordinator lưu state vào một file SQLite

- Trạng thái: Chấp nhận
- Ngày: 2026-12-13
- Issue: [#30](https://github.com/vantai162/Beko/issues/30)
- Phân tích đầy đủ: [state-persistence](../research/state-persistence.md)

## Bối cảnh

Room đang dở phải sống qua restart server: đúng Source, vị trí (pause), Host và Room Settings
([user-journey](../product/user-journey.md) mục 17). Theo [ADR 0001](0001-coordinator-owns-room-state.md), chỉ coordinator
giữ state; media server không cần lưu gì. Ngoài Room còn có danh tính Viewer, library và kết quả Media Analysis,
Variant đã tạo trước, và timeline Skew cho báo cáo. Beko chạy bằng một `docker compose` cho nhóm 4–5 người; người tự
host càng ít thứ phải vận hành càng tốt.

## Quyết định

1. **Một file SQLite** (`beko.db`) trong một volume Docker. Chỉ coordinator mở file này.
2. **Năm bảng**: `rooms`, `viewers`, `media_files`, `variants`, `telemetry`. Mỗi bảng do story dùng nó tạo bằng migration;
   schema đổi qua migration của EF Core.
3. **Chỉ lưu thứ phải sống qua restart.** Kết nối, offset đồng hồ, trạng thái Viewer, ai đang ở phòng nào, đợt chờ,
   Break Request nằm trong RAM; sau restart mọi Room về pause và Viewer vào lại qua Joining.
4. **Mốc playhead được ghi ba lúc**: khi có lệnh (play, pause, seek, đổi Source, đổi Host, đổi Room Settings); theo
   chu kỳ `PlayheadCheckpointInterval` (ghi `last_alive_ms`); và khi nhận SIGTERM. Khôi phục: vị trí =
   `positionMs + (last_alive_ms − atServerMs)` nếu đang phát, rồi pause.
5. **Token Viewer chỉ lưu bản hash.** Cấu hình instance (admin password, Quality Ceiling instance, thời gian hết hạn)
   đọc từ env, không lưu. Viewer Settings nằm ở trình duyệt.
6. **Journal mặc định của SQLite (DELETE, `synchronous=FULL`)**, không bật WAL: một process, tốc độ ghi thấp, nên WAL
   không cần thiết.

## Hệ quả

- Không thêm container. Backup là chép một file (hoặc `VACUUM INTO` khi coordinator đang chạy).
- Server sập (không phải `docker stop`) giữa lúc phát thì Room khôi phục lùi tối đa một `PlayheadCheckpointInterval`;
  `docker stop` thì không lệch.
- Volume chứa `beko.db` phải nằm trên đĩa của máy, không trên ổ mạng (NFS, SMB).
- Một process ghi: coordinator không chạy được nhiều bản song song trên cùng file. Đúng với một `docker compose` một máy.
- Timeline Skew dùng chung file với state của Room nên `beko.db` lớn dần; `TelemetryRetentionDays` giới hạn khi cần.

## Phương án đã loại

- **Không DB (chỉ RAM)**: restart là mất Room, phá yêu cầu sống qua restart.
- **File JSON**: được cho riêng Room, nhưng phải tự viết ghi an toàn, khoá và truy vấn cho Media Analysis, telemetry.
- **Postgres**: thêm container, mật khẩu DB, nâng phiên bản lớn phải dump/restore hoặc `pg_upgrade`; quá tay cho 4–5 người.
- **Redis**: thêm container; lưu đĩa phải cấu hình (mặc định chỉ snapshot); hợp với pub/sub và nhiều server, thứ Beko
  không cần.
