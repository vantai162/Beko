import type { VariantOption } from "~/lib/contracts";

// Một mức Transcode hình; maxFps 0 là giữ mọi frame. Cùng định danh với VariantOption.
export type VariantStep = Pick<VariantOption, "height" | "maxFps">;

export const isSameStep = (a: VariantStep | null, b: VariantStep | null) =>
  a === null || b === null ? a === b : a.height === b.height && a.maxFps === b.maxFps;

export const stepKey = ({ height, maxFps }: VariantStep) => (maxFps > 0 ? `${height}-${maxFps}` : `${height}`);

// Các mức Degrade then Skip đi qua, từ nhẹ tay nhất: độ phân giải rồi fps (quality.md mục 17), đúng thứ tự server xếp. Hết
// danh sách là Skip. Không có mức nào thì chỉ còn Skip. "Chỉ âm thanh" không bao giờ nằm trong đây (mục 18). from: mức
// Viewer đang xem lúc chưa bị hạ, null là bản gốc. Mức server không còn chỗ thì bỏ qua, trừ mức đang phát.
export function degradeSteps(
  from: VariantStep | null,
  current: VariantStep | null,
  sourceHeight: number,
  options: readonly VariantOption[],
): VariantStep[] {
  const below =
    from === null
      ? options.filter((o) => o.height < sourceHeight || o.maxFps > 0 || isSameStep(o, current))
      : options.slice(options.findIndex((o) => isSameStep(o, from)) + 1);
  return below.filter((o) => o.available || isSameStep(o, current)).map(({ height, maxFps }) => ({ height, maxFps }));
}
