// Ước tính tạo trước Variant (#57) hiện cho Host: dung lượng và thời gian theo đơn vị đọc được.

// Dung lượng ước tính, dùng đơn vị thập phân như ffmpeg in ra trong transcode-variants.md [M1].
export function formatPreEncodeSize(bytes: number): string {
  const gb = bytes / 1_000_000_000;
  if (gb >= 1) {
    return `${gb.toFixed(2)} GB`;
  }
  return `${(bytes / 1_000_000).toFixed(0)} MB`;
}

// Thời gian mã hoá ước tính: dưới một phút thì hiện giây, còn lại hiện phút.
export function formatPreEncodeTime(ms: number): string {
  if (ms < 60_000) {
    return `${Math.max(1, Math.round(ms / 1000))} giây`;
  }
  return `${(ms / 60_000).toFixed(1)} phút`;
}

// Một việc tạo trước đã xong chưa (để biết còn phải làm mới trạng thái hay không).
export function isPreEncodeFinished(state: string): boolean {
  return state === "done" || state === "failed" || state === "cancelled";
}
