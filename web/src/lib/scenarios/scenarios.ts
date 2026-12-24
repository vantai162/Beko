// Parser thuần cho docs/scenarios.md để UI (#35) và test kiểm chứng ma trận dùng chung một nguồn sự thật.

export type ScenarioSource = "Media File" | "External URL" | "Virtual Browser" | "Host Screen";

export type ScenarioDeliveryMode = "Client Playback" | "Server Stream";

export type ScenarioPlayoutPriority = "Không áp dụng" | "Synchronized" | "Interactive";

export type ScenarioMatrixStatus = "Hợp lệ" | "Không có nghĩa" | "Không áp dụng";

export type ScenarioFieldKey =
  | "skew"
  | "latency"
  | "originalPreservation"
  | "serverAndUploadLoad"
  | "viewerRequirements"
  | "seekAndJoinSpeed"
  | "perViewerCustomization"
  | "limits";

// Nguồn docs/research/skew-budget.md §6 & docs/product/skew-targets.md: mốc tham khảo, KHÔNG phải SLO.
export const SPOIL_CEILING_P99_MS = 100;
export const SPOIL_CEILING_IS_SLO = false;
export const SPOIL_CEILING_SOURCE = "docs/research/skew-budget.md";

export const SCENARIO_FIELD_SPECS: ReadonlyArray<{ key: ScenarioFieldKey; label: string }> = [
  { key: "skew", label: "Skew" },
  { key: "latency", label: "Độ trễ" },
  { key: "originalPreservation", label: "Giữ gốc được gì" },
  { key: "serverAndUploadLoad", label: "Tải server và upload" },
  { key: "viewerRequirements", label: "Yêu cầu máy Viewer" },
  { key: "seekAndJoinSpeed", label: "Tốc độ seek / vào giữa chừng" },
  { key: "perViewerCustomization", label: "Mức độ chọn riêng" },
  { key: "limits", label: "Giới hạn" },
];

export type SpoilCeilingMetadata = {
  p99Ms: number;
  isSlo: boolean;
  metric: string;
  source: string;
  note: string;
};

export type ScenarioMatrixEntry = {
  id: string;
  source: string;
  deliveryMode: string;
  playoutPriority: string;
  status: ScenarioMatrixStatus;
  summary: string;
};

export type ScenarioCard = {
  id: string;
  source: ScenarioSource;
  deliveryMode: ScenarioDeliveryMode;
  playoutPriority: ScenarioPlayoutPriority;
  fields: Record<ScenarioFieldKey, string>;
};

export type ScenariosCatalog = {
  schemaVersion: number;
  spoilCeiling: SpoilCeilingMetadata;
  fieldOrder: ReadonlyArray<{ key: ScenarioFieldKey; label: string }>;
  matrix: readonly ScenarioMatrixEntry[];
  cards: readonly ScenarioCard[];
};

export type ScenarioLookupResult =
  | { kind: "valid"; card: ScenarioCard; matrixEntry: ScenarioMatrixEntry }
  | { kind: "invalid"; reason: string; matrixEntry: ScenarioMatrixEntry | null };

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripBackticks(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("`") && trimmed.endsWith("`")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) {
    throw new Error(`Invalid Markdown table row: ${line}`);
  }
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function isSeparatorRow(cells: readonly string[]): boolean {
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function parseFrontMatter(lines: readonly string[]): {
  schemaVersion: number;
  spoilCeiling: SpoilCeilingMetadata;
  fieldOrder: Array<{ key: ScenarioFieldKey; label: string }>;
  bodyStartLine: number;
} {
  if (lines[0]?.trim() !== "---") {
    throw new Error("docs/scenarios.md must begin with YAML front matter (---)");
  }
  const endIdx = lines.indexOf("---", 1);
  if (endIdx < 0) {
    throw new Error("Unterminated YAML front matter in docs/scenarios.md");
  }

  const fmLines = lines.slice(1, endIdx);
  let section: "root" | "spoilCeiling" | "fields" = "root";
  let schemaVersion = 0;
  let p99Ms = 0;
  let isSlo = true;
  let metric = "";
  let source = "";
  let note = "";
  const fieldOrder: Array<{ key: ScenarioFieldKey; label: string }> = [];
  let pendingKey: ScenarioFieldKey | null = null;

  for (const rawLine of fmLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (!rawLine.startsWith(" ")) {
      pendingKey = null;
      if (trimmed === "spoilCeiling:") {
        section = "spoilCeiling";
        continue;
      }
      if (trimmed === "fields:") {
        section = "fields";
        continue;
      }
      section = "root";
      const [k, ...rest] = trimmed.split(":");
      if (k === "schemaVersion") {
        schemaVersion = Number(rest.join(":").trim());
      }
      continue;
    }

    if (section === "spoilCeiling") {
      const idx = trimmed.indexOf(":");
      if (idx < 0) continue;
      const k = trimmed.slice(0, idx).trim();
      const v = unquoteYaml(trimmed.slice(idx + 1));
      if (k === "p99Ms") p99Ms = Number(v);
      else if (k === "isSlo") isSlo = v === "true";
      else if (k === "metric") metric = v;
      else if (k === "source") source = v;
      else if (k === "note") note = v;
      continue;
    }

    if (section === "fields") {
      const cleaned = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed;
      const idx = cleaned.indexOf(":");
      if (idx < 0) continue;
      const k = cleaned.slice(0, idx).trim();
      const v = unquoteYaml(cleaned.slice(idx + 1));
      if (k === "key") {
        pendingKey = v as ScenarioFieldKey;
      } else if (k === "label" && pendingKey) {
        fieldOrder.push({ key: pendingKey, label: v });
        pendingKey = null;
      }
    }
  }

  return {
    schemaVersion,
    spoilCeiling: { p99Ms, isSlo, metric, source, note },
    fieldOrder,
    bodyStartLine: endIdx + 1,
  };
}

function parseMatrixSection(lines: readonly string[]): ScenarioMatrixEntry[] {
  const startIdx = lines.findIndex((line) => line.trim() === "## Ma trận tổ hợp");
  if (startIdx < 0) {
    throw new Error("Missing '## Ma trận tổ hợp' section");
  }

  const tableLines: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("## ")) break;
    if (trimmed.startsWith("|")) tableLines.push(trimmed);
  }
  if (tableLines.length < 3) {
    throw new Error("Matrix table in docs/scenarios.md is missing rows");
  }

  const rows: ScenarioMatrixEntry[] = [];
  for (let i = 1; i < tableLines.length; i += 1) {
    const cells = splitTableRow(tableLines[i]);
    if (isSeparatorRow(cells)) continue;
    if (cells.length !== 6) {
      throw new Error(`Expected 6 columns in matrix row, got ${cells.length}: ${tableLines[i]}`);
    }
    const status = cells[4] as ScenarioMatrixStatus;
    if (status !== "Hợp lệ" && status !== "Không có nghĩa" && status !== "Không áp dụng") {
      throw new Error(`Unsupported matrix status '${cells[4]}' in row ${cells[0]}`);
    }
    rows.push({
      id: stripBackticks(cells[0]),
      source: cells[1],
      deliveryMode: cells[2],
      playoutPriority: cells[3],
      status,
      summary: cells[5],
    });
  }
  return rows;
}

function parseCardMetadata(metaLine: string): {
  source: ScenarioSource;
  deliveryMode: ScenarioDeliveryMode;
  playoutPriority: ScenarioPlayoutPriority;
} {
  const extract = (label: string): string => {
    const pattern = new RegExp(`\\*\\*${label}\\*\\*:\\s*([^·]+)`);
    const match = metaLine.match(pattern);
    if (!match) {
      throw new Error(`Missing '${label}' in scenario card metadata: ${metaLine}`);
    }
    return match[1].trim();
  };

  return {
    source: extract("Source") as ScenarioSource,
    deliveryMode: extract("Delivery Mode") as ScenarioDeliveryMode,
    playoutPriority: extract("Playout Priority") as ScenarioPlayoutPriority,
  };
}

function parseCardsSection(lines: readonly string[]): ScenarioCard[] {
  const startIdx = lines.findIndex((line) => line.trim() === "## Chi tiết từng tổ hợp");
  if (startIdx < 0) {
    throw new Error("Missing '## Chi tiết từng tổ hợp' section");
  }

  const cards: ScenarioCard[] = [];
  let i = startIdx + 1;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("## ")) break;
    if (!trimmed.startsWith("### ")) {
      i += 1;
      continue;
    }

    const id = stripBackticks(trimmed.slice(4));
    let metaLine = "";
    const tableLines: string[] = [];
    i += 1;
    while (i < lines.length) {
      const inner = lines[i].trim();
      if (inner.startsWith("### ") || inner.startsWith("## ")) break;
      if (inner.startsWith("- **Source**:")) metaLine = inner;
      else if (inner.startsWith("|")) tableLines.push(inner);
      i += 1;
    }

    if (!metaLine) {
      throw new Error(`Scenario card '${id}' is missing its Source/Delivery Mode metadata line`);
    }
    const meta = parseCardMetadata(metaLine);
    const labelToKey = new Map(SCENARIO_FIELD_SPECS.map((f) => [f.label, f.key]));
    const parsedFields: Partial<Record<ScenarioFieldKey, string>> = {};

    for (let r = 1; r < tableLines.length; r += 1) {
      const cells = splitTableRow(tableLines[r]);
      if (isSeparatorRow(cells)) continue;
      if (cells.length !== 2) {
        throw new Error(`Expected 2 columns in card '${id}', got ${cells.length}`);
      }
      const key = labelToKey.get(cells[0]);
      if (!key) {
        throw new Error(`Unknown row label '${cells[0]}' in scenario card '${id}'`);
      }
      if (!cells[1]) {
        throw new Error(`Empty value for '${cells[0]}' in scenario card '${id}'`);
      }
      parsedFields[key] = cells[1];
    }

    for (const spec of SCENARIO_FIELD_SPECS) {
      if (!parsedFields[spec.key]) {
        throw new Error(`Scenario card '${id}' is missing required field '${spec.label}'`);
      }
    }

    cards.push({
      id,
      source: meta.source,
      deliveryMode: meta.deliveryMode,
      playoutPriority: meta.playoutPriority,
      fields: parsedFields as Record<ScenarioFieldKey, string>,
    });
  }

  return cards;
}

/**
 * Đọc và kiểm tra cấu trúc máy đọc được của `docs/scenarios.md` (front matter + ma trận + thẻ 8 dòng).
 */
export function parseScenariosMarkdown(markdown: string): ScenariosCatalog {
  const lines = markdown.split(/\r?\n/);
  const { schemaVersion, spoilCeiling, fieldOrder, bodyStartLine } = parseFrontMatter(lines);
  const bodyLines = lines.slice(bodyStartLine);
  const matrix = parseMatrixSection(bodyLines);
  const cards = parseCardsSection(bodyLines);

  const cardById = new Map(cards.map((c) => [c.id, c]));
  for (const row of matrix) {
    if (row.status === "Hợp lệ" && !cardById.has(row.id)) {
      throw new Error(`Matrix row '${row.id}' is marked Hợp lệ but has no detailed 8-row card`);
    }
  }

  return {
    schemaVersion,
    spoilCeiling,
    fieldOrder,
    matrix,
    cards,
  };
}

/**
 * Tra cứu thẻ pros/cons hoặc lý do bị khoá theo (Source, Delivery Mode, Playout Priority) cho UI #35.
 */
export function lookupScenarioSelection(
  catalog: ScenariosCatalog,
  query: {
    source: ScenarioSource;
    deliveryMode: ScenarioDeliveryMode;
    playoutPriority?: "Synchronized" | "Interactive";
  },
): ScenarioLookupResult {
  const isLive = query.source === "Virtual Browser" || query.source === "Host Screen";
  const effectivePriority: ScenarioPlayoutPriority = isLive
    ? (query.playoutPriority ?? "Synchronized")
    : "Không áp dụng";

  const matchedCard = catalog.cards.find(
    (card) =>
      card.source === query.source &&
      card.deliveryMode === query.deliveryMode &&
      card.playoutPriority === effectivePriority,
  );
  if (matchedCard) {
    const matrixEntry = catalog.matrix.find((row) => row.id === matchedCard.id);
    if (!matrixEntry) {
      throw new Error(`Card '${matchedCard.id}' missing corresponding matrix row`);
    }
    return { kind: "valid", card: matchedCard, matrixEntry };
  }

  const invalidEntry =
    catalog.matrix.find(
      (row) =>
        row.status === "Không có nghĩa" && row.source === query.source && row.deliveryMode === query.deliveryMode,
    ) ?? null;

  return {
    kind: "invalid",
    reason: invalidEntry?.summary ?? "Tổ hợp Source và Delivery Mode này không hợp lệ.",
    matrixEntry: invalidEntry,
  };
}

export type ProsConsRow = {
  key: Exclude<ScenarioFieldKey, "limits"> | "roomForecast";
  label: string;
  value: string;
};

export type ScenarioCardView = {
  cardId: string;
  spoilCeilingNote: string;
  spoilCeilingP99Ms: number;
  isSlo: boolean;
  rows: readonly ProsConsRow[];
  limits: string;
};

// Lấy lý do Delivery Mode cố định trực tiếp từ bảng ma trận của docs/scenarios.md (thao tác bị khoá kèm lý do).
export function sourceFixedDeliveryReason(
  catalog: ScenariosCatalog,
  source: ScenarioSource,
): { fixedMode: ScenarioDeliveryMode; reason: string } | null {
  if (source === "Media File") {
    return null;
  }
  const invalidEntry = catalog.matrix.find((row) => row.status === "Không có nghĩa" && row.source === source);
  if (!invalidEntry) {
    return null;
  }
  const fixedMode: ScenarioDeliveryMode =
    invalidEntry.deliveryMode === "Server Stream" ? "Client Playback" : "Server Stream";
  return { fixedMode, reason: invalidEntry.summary };
}

export type ForecastGuidance = {
  intro: string;
  bullets: readonly string[];
};

export function parseForecastGuidance(markdown: string): ForecastGuidance {
  const lines = markdown.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => line.trim().startsWith("## Dự báo cho Room đang tạo"));
  if (startIdx < 0) {
    return { intro: "", bullets: [] };
  }
  let intro = "";
  const bullets: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("## ")) break;
    if (!trimmed) continue;
    if (trimmed.startsWith("- ")) {
      bullets.push(trimmed.slice(2).trim());
    } else if (!intro) {
      intro = trimmed;
    }
  }
  return { intro, bullets };
}

// Dựng đủ 8 dòng cho thẻ pros/cons (#35, quality.md mục 31): 7 dòng đầu + Dự báo cho Room này (lấy từ docs/scenarios.md).
export function buildProsConsView(
  catalog: ScenariosCatalog,
  query: {
    source: ScenarioSource;
    deliveryMode: ScenarioDeliveryMode;
    playoutPriority?: "Synchronized" | "Interactive";
  },
  roomForecast: string,
): ScenarioCardView | null {
  const lookup = lookupScenarioSelection(catalog, query);
  if (lookup.kind !== "valid") {
    return null;
  }
  const orderedKeys: ReadonlyArray<Exclude<ScenarioFieldKey, "limits">> = [
    "skew",
    "latency",
    "originalPreservation",
    "serverAndUploadLoad",
    "viewerRequirements",
    "seekAndJoinSpeed",
    "perViewerCustomization",
  ];
  const rows: ProsConsRow[] = orderedKeys.map((key) => {
    const label = catalog.fieldOrder.find((f) => f.key === key)?.label ?? key;
    return { key, label, value: lookup.card.fields[key] };
  });
  rows.push({
    key: "roomForecast",
    label: "Dự báo cho Room này",
    value: roomForecast,
  });

  return {
    cardId: lookup.card.id,
    spoilCeilingNote: catalog.spoilCeiling.note,
    spoilCeilingP99Ms: catalog.spoilCeiling.p99Ms,
    isSlo: catalog.spoilCeiling.isSlo,
    rows,
    limits: lookup.card.fields.limits,
  };
}
