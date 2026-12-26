// Đọc từ timeline: Viewer cuối đã hạ, lên, nhảy theo thứ tự nào (#11, quality.md mục 17).
const levelOf = (variantId) => {
  const m = /^(\d+)p.*?([\d.]+) fps/.exec(variantId);
  return m ? { height: Number(m[1]), fps: Number(m[2]) } : null;
};
const isBelow = (a, b) => a.height < b.height || (a.height === b.height && a.fps < b.fps - 0.5);
const isSkip = (r) => r.kind === "viewerSkipped" && r.payload.detail !== "nhảy tới vị trí chung";

function laggingViewer(rows) {
  const row = rows.find((r) => (r.kind === "variantChanged" && r.payload.degradedFrom) || isSkip(r));
  return row?.viewerId ?? null;
}

export function degradeLog(rows) {
  const viewerId = laggingViewer(rows);
  const startMs = rows.find((r) => r.kind === "command")?.atServerMs ?? 0;
  return rows
    .filter((r) => r.kind === "command" || (r.viewerId === viewerId && (r.kind === "variantChanged" || isSkip(r))))
    .map((r) => ({
      atS: (r.atServerMs - startMs) / 1000,
      kind: r.kind,
      what:
        r.kind === "command"
          ? `lệnh ${r.payload.kind} (${r.payload.issuedBy === "waitForAll" ? "waitForAll" : "Host"})`
          : r.kind === "viewerSkipped"
            ? `nhảy: ${r.payload.detail}`
            : `${r.payload.variantId} [${r.payload.reason}] ${r.payload.detail ?? ""}`,
    }));
}

export function degradeProblems(rows, { ladder, mayWait }) {
  const problems = [];
  const viewerId = laggingViewer(rows);
  const commands = rows.filter((r) => r.kind === "command");
  if (!mayWait && commands.length !== 1) problems.push(`Room có ${commands.length} lệnh, chỉ được có lệnh Play đầu`);
  const firstDegradeMs = rows.find((r) => r.kind === "variantChanged" && r.payload.degradedFrom)?.atServerMs ?? Infinity;
  if (commands.some((r) => r.payload.kind === "pause" && r.atServerMs > firstDegradeMs)) problems.push("Room dừng sau khi đã thôi chờ");
  const others = rows.filter((r) => r.kind === "variantChanged" && r.viewerId !== viewerId && r.payload.degradedFrom);
  if (others.length) problems.push("Viewer không lag cũng bị hạ");

  const events = rows.filter((r) => r.viewerId === viewerId && (r.kind === "variantChanged" || isSkip(r)));
  const skipAt = events.findIndex(isSkip);
  if (skipAt < 0) return [...problems, "không có lần nhảy nào"];
  const levels = events.map((r) => (r.kind === "variantChanged" ? levelOf(r.payload.variantId) : null));
  const down = levels.slice(0, skipAt).filter(Boolean);
  if (!ladder) return down.some((l, i) => i > 0 && isBelow(l, down[0])) ? [...problems, "đã tắt tạm hạ mà vẫn bị hạ"] : problems;

  const lowest = Math.min(...down.map((l) => l.height));
  down.forEach((l, i) => {
    if (i > 0 && !isBelow(l, down[i - 1])) problems.push(`bước hạ thứ ${i} không thấp hơn bước trước`);
    if (l.fps < down[0].fps - 0.5 && l.height !== lowest) problems.push("hạ fps trước khi hết bậc độ phân giải");
  });
  if (down.at(-1).fps > down[0].fps - 0.5) problems.push("nhảy khi chưa hạ tới bậc fps");
  const up = levels.slice(skipAt).filter(Boolean);
  up.forEach((l, i) => {
    if (i > 0 && !isBelow(up[i - 1], l)) problems.push("lên lại không theo từng mức");
  });
  const before = events.find((r, i) => levels[i]);
  const after = events.findLast((r) => r.kind === "variantChanged");
  if (before.payload.variantId !== after.payload.variantId || after.payload.degradedFrom)
    problems.push(`không về đúng mức đã chọn: ${after.payload.variantId}`);
  return problems;
}
