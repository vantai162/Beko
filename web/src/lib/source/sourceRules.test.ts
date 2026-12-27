import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { parseScenariosMarkdown } from "~/lib/scenarios/scenarios";
import {
  SOURCE_PRIORITY_ORDER,
  resolveDeliveryModeOptions,
  sourceLockedReason,
  usableDeliveryMode,
} from "~/lib/source/sourceRules";

const SCENARIOS_DOC_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../docs/scenarios.md");
const catalog = parseScenariosMarkdown(readFileSync(SCENARIOS_DOC_PATH, "utf8"));

describe("sourceRules", () => {
  it("lists sources in the priority order mandated by overview.md", () => {
    expect(SOURCE_PRIORITY_ORDER).toEqual(["mediaFile", "externalUrl", "virtualBrowser", "hostScreen"]);
  });

  it("locks sources that cannot play yet, with a reason", () => {
    expect(SOURCE_PRIORITY_ORDER.filter((source) => sourceLockedReason(source) !== null)).toEqual([
      "virtualBrowser",
      "hostScreen",
    ]);
  });

  it("allows Delivery Mode choice only for Media File and locks other sources with docs/scenarios.md reasons", () => {
    const mediaOpts = resolveDeliveryModeOptions("mediaFile", "serverStream", catalog);
    expect(mediaOpts.fixed).toBe(false);
    expect(mediaOpts.effectiveMode).toBe("serverStream");
    expect(mediaOpts.fixedReason).toBeNull();
    expect(mediaOpts.options.map((opt) => [opt.value, opt.enabled, opt.lockedReason !== null])).toEqual([
      ["clientPlayback", true, false],
      ["serverStream", false, true],
    ]);
    expect(usableDeliveryMode("mediaFile", "serverStream", catalog)).toBe("clientPlayback");
    expect(usableDeliveryMode("virtualBrowser", "clientPlayback", catalog)).toBe("serverStream");

    const extOpts = resolveDeliveryModeOptions("externalUrl", "serverStream", catalog);
    expect(extOpts.fixed).toBe(true);
    expect(extOpts.effectiveMode).toBe("clientPlayback");
    expect(extOpts.fixedReason).toBeTruthy();
    expect(extOpts.options.find((o) => o.value === "serverStream")?.enabled).toBe(false);
    expect(extOpts.options.find((o) => o.value === "serverStream")?.lockedReason).toBe(extOpts.fixedReason);

    for (const liveSource of ["virtualBrowser", "hostScreen"] as const) {
      const liveOpts = resolveDeliveryModeOptions(liveSource, "clientPlayback", catalog);
      expect(liveOpts.fixed).toBe(true);
      expect(liveOpts.effectiveMode).toBe("serverStream");
      expect(liveOpts.fixedReason).toBeTruthy();
      expect(liveOpts.options.find((o) => o.value === "clientPlayback")?.enabled).toBe(false);
    }
  });
});
