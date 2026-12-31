import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import {
  OBSIDIAN_RUNTIME_VERSION,
  missingObsidianRuntime,
} from "@zotlit/scripts/obsidian-runtime";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { LegacySelectionReport } from "./__fixtures__/legacy-selection.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

const obsidianPdfJs = resolve(
  await getWorkspaceRoot(import.meta.dirname),
  `node_modules/.ob-rev-${OBSIDIAN_RUNTIME_VERSION}/lib/pdfjs`,
);

it.skipIf(!testElectron)(
  "reads and writes #selection= links in the indexes of Obsidian 1.16.2's PDF.js from the one open document",
  async () => {
    if (!existsSync(obsidianPdfJs)) {
      throw new Error(missingObsidianRuntime(obsidianPdfJs));
    }
    const report = (await runInElectron({
      entry: resolve(
        import.meta.dirname,
        "__fixtures__/legacy-selection.browser.ts",
      ),
      name: "pdfReaderLegacySelectionTrial",
      marker: "PDF_READER_LEGACY_SELECTION_RESULT",
      plugins: [binaryAssets],
      alias: { ...readerAlias, "@obsidian-pdfjs": obsidianPdfJs },
      timeoutMs: 180_000,
    })) as LegacySelectionReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.large).toMatchObject({ opens: 1, status: "ready" });
    expect(Math.max(...report.large.requests)).toBeLessThanOrEqual(1024 * 1024);
    expect(report.version).toBe("5.3.34");
    const once = { opens: 1, sourceReads: 1 };
    expect(report.read["mock-form p1"]).toMatchObject({
      obsidianItems: 243,
      forkItems: 154,
      selections: 10,
      matched: 10,
      identityWrong: 10,
      ...once,
    });
    expect(report.read["sakimas-song p5"]).toMatchObject({
      selections: 10,
      matched: 10,
      ...once,
    });
    expect(report.read["sakimas-song p5"]!.identityWrong).toBeGreaterThan(0);
    expect(report.write).toEqual({
      selections: 5,
      sameText: 5,
      differentIndexes: 5,
      quotesWithLink: 5,
      relanded: 5,
      opens: 1,
    });
    expect(report.fallbacks.outOfRange).toEqual({ marks: "", opens: 1 });
    const pageOnly = {
      marks: "",
      items: ["copy", "copy-as-quote"],
      copied: [
        expect.stringMatching(
          /\n\n\[\[pdf-reader\/mock-form\.pdf#page=1\|mock-form, page 1\]\]$/,
        ),
      ],
      reports: [],
    };
    expect(report.fallbacks.otherText).toEqual(pageOnly);
    expect(report.fallbacks.unreadable).toEqual({
      ...pageOnly,
      reports: ["legacy-selection"],
    });
    expect(report.lifecycle).toEqual({
      relanded: [true, true],
      opens: 2,
      sourceReads: 2,
      reports: [],
    });
  },
  240_000,
);
