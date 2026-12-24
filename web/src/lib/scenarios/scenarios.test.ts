/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { SCENARIOS_CATALOG } from "~/lib/scenarios/catalog";
import {
  SCENARIO_FIELD_SPECS,
  SPOIL_CEILING_IS_SLO,
  SPOIL_CEILING_P99_MS,
  SPOIL_CEILING_SOURCE,
  buildProsConsView,
  lookupScenarioSelection,
  parseForecastGuidance,
  parseScenariosMarkdown,
  sourceFixedDeliveryReason,
  type ScenarioDeliveryMode,
  type ScenarioSource,
} from "~/lib/scenarios/scenarios";

const SCENARIOS_DOC_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../docs/scenarios.md");

function loadScenariosDoc() {
  const markdown = readFileSync(SCENARIOS_DOC_PATH, "utf8");
  return parseScenariosMarkdown(markdown);
}

describe("docs/scenarios.md machine-readable matrix", () => {
  it("declares the ~100 ms p99 spoil ceiling as a non-SLO reference with primary source", () => {
    const doc = loadScenariosDoc();

    expect(doc.schemaVersion).toBe(1);
    expect(doc.spoilCeiling.p99Ms).toBe(SPOIL_CEILING_P99_MS);
    expect(doc.spoilCeiling.isSlo).toBe(SPOIL_CEILING_IS_SLO);
    expect(doc.spoilCeiling.source).toBe(SPOIL_CEILING_SOURCE);
    expect(doc.spoilCeiling.note.toLowerCase()).toContain("tham khảo");
    expect(doc.spoilCeiling.note.toLowerCase()).toContain("không phải slo");
    expect(doc.fieldOrder).toEqual(SCENARIO_FIELD_SPECS);
  });

  it("covers all valid Source × Delivery Mode × Playout Priority combinations with 8 required rows", () => {
    const doc = loadScenariosDoc();

    const expectedValid: Array<{
      id: string;
      source: ScenarioSource;
      deliveryMode: ScenarioDeliveryMode;
      playoutPriority?: "Synchronized" | "Interactive";
    }> = [
      { id: "media-file__client-playback", source: "Media File", deliveryMode: "Client Playback" },
      { id: "media-file__server-stream", source: "Media File", deliveryMode: "Server Stream" },
      { id: "external-url__client-playback", source: "External URL", deliveryMode: "Client Playback" },
      {
        id: "virtual-browser__server-stream__synchronized",
        source: "Virtual Browser",
        deliveryMode: "Server Stream",
        playoutPriority: "Synchronized",
      },
      {
        id: "virtual-browser__server-stream__interactive",
        source: "Virtual Browser",
        deliveryMode: "Server Stream",
        playoutPriority: "Interactive",
      },
      {
        id: "host-screen__server-stream__synchronized",
        source: "Host Screen",
        deliveryMode: "Server Stream",
        playoutPriority: "Synchronized",
      },
      {
        id: "host-screen__server-stream__interactive",
        source: "Host Screen",
        deliveryMode: "Server Stream",
        playoutPriority: "Interactive",
      },
    ];

    expect(doc.cards).toHaveLength(expectedValid.length);

    for (const item of expectedValid) {
      const res = lookupScenarioSelection(doc, item);
      expect(res.kind).toBe("valid");
      if (res.kind !== "valid") continue;

      expect(res.card.id).toBe(item.id);
      for (const spec of SCENARIO_FIELD_SPECS) {
        expect(res.card.fields[spec.key].length).toBeGreaterThan(10);
      }
      // Chưa có phép đo runtime end-to-end đầy đủ trên main -> mọi thẻ phải ghi rõ "chưa đo".
      expect(res.card.fields.skew.toLowerCase()).toContain("chưa đo");
    }
  });

  it("records explicit reasons for meaningless combinations and non-applicable Playout Priority", () => {
    const doc = loadScenariosDoc();

    const invalidCases: Array<{ source: ScenarioSource; deliveryMode: ScenarioDeliveryMode }> = [
      { source: "External URL", deliveryMode: "Server Stream" },
      { source: "Virtual Browser", deliveryMode: "Client Playback" },
      { source: "Host Screen", deliveryMode: "Client Playback" },
    ];

    for (const invalid of invalidCases) {
      const res = lookupScenarioSelection(doc, invalid);
      expect(res.kind).toBe("invalid");
      if (res.kind !== "invalid") continue;

      expect(res.matrixEntry?.status).toBe("Không có nghĩa");
      expect(res.reason.length).toBeGreaterThan(20);
    }

    const nonLivePriorities = doc.matrix.filter((row) => row.status === "Không áp dụng");
    expect(nonLivePriorities.map((row) => row.source)).toEqual(["Media File", "External URL"]);
  });

  it("marks Interactive live cards as delay-first without Skew target and possibly exceeding ~100 ms p99", () => {
    const doc = loadScenariosDoc();

    for (const source of ["Virtual Browser", "Host Screen"] as const) {
      const interactive = lookupScenarioSelection(doc, {
        source,
        deliveryMode: "Server Stream",
        playoutPriority: "Interactive",
      });
      expect(interactive.kind).toBe("valid");
      if (interactive.kind !== "valid") continue;

      expect(interactive.card.fields.skew.toLowerCase()).toContain("không đặt mục tiêu skew");
      expect(interactive.card.fields.skew).toContain("100 ms p99");
      expect(interactive.card.fields.perViewerCustomization).toContain("Wait for All");
    }
  });

  it("rejects malformed documents missing any required 8-row field", () => {
    const markdown = readFileSync(SCENARIOS_DOC_PATH, "utf8");
    const broken = markdown.replace(/\|\s*Giới hạn\s*\|/, "| Khác |");
    expect(broken).not.toBe(markdown);

    expect(() => parseScenariosMarkdown(broken)).toThrow();
  });

  it("builds 8 UI pros/cons rows and fixed Delivery Mode lock reasons dynamically from docs/scenarios.md", () => {
    const raw = readFileSync(SCENARIOS_DOC_PATH, "utf8");
    const doc = parseScenariosMarkdown(raw);

    const view = buildProsConsView(
      doc,
      { source: "Media File", deliveryMode: "Client Playback" },
      "Client Playback: 2/2 Viewer phát Original. Skew thực tế của Room này: chưa đo.",
    );
    expect(view).not.toBeNull();
    expect(view!.rows.map((r) => r.label)).toEqual([
      "Skew",
      "Độ trễ",
      "Giữ gốc được gì",
      "Tải server và upload",
      "Yêu cầu máy Viewer",
      "Tốc độ seek / vào giữa chừng",
      "Mức độ chọn riêng",
      "Dự báo cho Room này",
    ]);

    // Sửa nội dung trực tiếp trong bản markdown đầu vào -> thẻ pros/cons và lý do khoá phải đổi theo, chứng minh UI không viết cứng.
    const editedMarkdown = raw.replace("Cao nhất trong các chế độ:", "TÙY CHỈNH TỪ SCENARIOS MD:");
    const editedDoc = parseScenariosMarkdown(editedMarkdown);
    const editedView = buildProsConsView(
      editedDoc,
      { source: "Media File", deliveryMode: "Client Playback" },
      "Dự báo giả lập",
    );
    expect(editedView!.rows.find((r) => r.key === "originalPreservation")?.value).toContain(
      "TÙY CHỈNH TỪ SCENARIOS MD:",
    );

    expect(SCENARIOS_CATALOG.cards).toHaveLength(7);
    const cardSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../../modules/room/components/ScenarioProsConsCard.tsx"),
      "utf8",
    );
    expect(cardSource).toContain("SCENARIOS_CATALOG");
    expect(cardSource).toContain("buildProsConsView");
    expect(cardSource).not.toContain("p50 25 ms, p99 57–87 ms");

    expect(sourceFixedDeliveryReason(doc, "Media File")).toBeNull();
    const extFixed = sourceFixedDeliveryReason(doc, "External URL");
    expect(extFixed?.fixedMode).toBe("Client Playback");
    expect(extFixed?.reason).toContain("bên thứ ba");

    const vbFixed = sourceFixedDeliveryReason(doc, "Virtual Browser");
    expect(vbFixed?.fixedMode).toBe("Server Stream");

    const guidance = parseForecastGuidance(raw);
    expect(guidance.bullets.length).toBeGreaterThanOrEqual(3);
  });
});
