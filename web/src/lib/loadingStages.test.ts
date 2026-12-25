import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ALL_LOADING_STAGE_IDS, WAITING_STAGE_NOTES, getJoinStageId, getLoadingStageNote } from "./loadingStages";
import type { JoinPhase } from "./sync/joining";

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (full.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

describe("loadingStages", () => {
  it("defines a non-empty stage note for every known waiting state including every JoinPhase", () => {
    const joinPhases: JoinPhase[] = ["connecting", "reconnecting", "clock", "waitingForFile", "loading", "merging"];
    for (const phase of joinPhases) {
      expect(getLoadingStageNote(getJoinStageId(phase)).trim().length).toBeGreaterThan(0);
    }

    expect(ALL_LOADING_STAGE_IDS.length).toBeGreaterThanOrEqual(20);
    for (const stage of ALL_LOADING_STAGE_IDS) {
      const note = WAITING_STAGE_NOTES[stage];
      expect(note.trim().length, `Stage '${stage}' must have a non-empty stage note`).toBeGreaterThan(0);
    }
  });

  it("renders stage notes for every loading indicator in TSX components (no silent <Card loading> or raw <Spin>)", () => {
    const srcRoot = path.resolve(import.meta.dirname, "..");
    const uiDirs = [path.join(srcRoot, "modules"), path.join(srcRoot, "shared"), path.join(srcRoot, "app")];
    const allowedRawSpinFiles = new Set(["LoadingStageNote.tsx", "JoiningNotice.tsx"]);

    for (const dir of uiDirs) {
      for (const file of collectTsxFiles(dir)) {
        const content = readFileSync(file, "utf8");
        expect(content, `${file} must not use silent <Card loading>`).not.toMatch(
          /<Card\b[^>]*\bloading(?:\s*=\s*\{?true\}?|\b)/,
        );
        if (!allowedRawSpinFiles.has(path.basename(file))) {
          expect(content, `${file} must use <LoadingStageNote /> instead of bare <Spin />`).not.toMatch(/<Spin\b/);
        }
      }
    }
  });
});
