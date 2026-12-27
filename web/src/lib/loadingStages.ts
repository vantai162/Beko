import type { JoinPhase } from "./sync/joining";

// Danh mục tập trung mọi ghi chú giai đoạn ("thinking"-style) cho các trạng thái chờ của Beko (skew-targets.md).
export const WAITING_STAGE_NOTES = {
  serviceHealth: "Đang kiểm tra kết nối tới coordinator và media server…",
  instanceOverview: "Đang đọc cấu hình Quality Ceiling, upload server và danh sách Room…",
  libraryListing: "Đang đọc danh sách file trong thư mục media…",
  adminSignIn: "Đang kiểm tra admin password…",
  libraryAnalysis: "Đang phân tích Media File bằng ffprobe/ffmpeg (codec, fps thực, chi phí)…",
  preEncodeStatus: "Đang kiểm tra các Variant đã dựng sẵn trên server…",
  preEncodeSubmitting: "Đang gửi lệnh pre-encode Variant qua media server…",
  inviteLookup: "Đang kiểm tra link mời Room…",
  deviceBaselineProbe: "Đang dò khả năng giải mã (hình, âm thanh, HDR) của máy bạn…",
  trackCapabilities: "Đang đối chiếu khả năng máy với track của Source để chọn Playback Method…",
  "join.connecting": "Đang kết nối tới Room…",
  "join.reconnecting": "Mất kết nối, đang kết nối lại. Video vẫn chạy trên máy bạn.",
  "join.clock": "Đang đồng bộ đồng hồ với Room…",
  "join.waitingForFile": "Đang chờ Media File từ server…",
  "join.loading": "Đang nạp video tới vị trí của Room…",
  "join.merging": "Sắp vào cùng mọi người…",
  sourceSwitching: "Đang áp dụng Source mới cho cả phòng và đưa phòng qua Joining…",
  qualityCeilingApplying: "Đang cập nhật Quality Ceiling mới cho Room…",
  inviteRotating: "Đang tạo link mời mới…",
  waitForAll: "Đang chờ Viewer bị tụt bắt kịp đồng bộ chung…",
  "livePriority.interactive": "Đang giữ đệm cực ngắn cho chế độ Interactive (ưu tiên độ trễ thấp)…",
  "livePriority.synchronized": "Đang giữ đệm đồng bộ cho chế độ Synchronized (ưu tiên ít Skew)…",
  "away.returning": "Đang hiện lại hình và khớp nhịp sau khi quay lại tab…",
} as const;

export type LoadingStageId = keyof typeof WAITING_STAGE_NOTES;

export type JoinStageId = `join.${JoinPhase}`;

export const ALL_LOADING_STAGE_IDS = Object.keys(WAITING_STAGE_NOTES) as LoadingStageId[];

export function getJoinStageId(phase: JoinPhase): JoinStageId {
  return `join.${phase}`;
}

export function getLoadingStageNote(stage: LoadingStageId): string {
  return WAITING_STAGE_NOTES[stage];
}
