import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/scripts/electron-renderer";

import type { ViewStateReport } from "./view.browser-test.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "view.browser-test.ts");

it.skipIf(!testElectron)(
  "keeps a tab's kept values in the view state it saves, through an open of the same file, and drops them for another file",
  async () => {
    const report = (await runInElectron({
      entry,
      name: "pdfReaderViewStateTrial",
      marker: "PDF_READER_VIEW_STATE_RESULT",
      plugins: [binaryAssets, obsidianSetup(entry)],
      alias: { ...readerAlias, ...obsidianStandIn },
      timeoutMs: 90_000,
    })) as ViewStateReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    const kept = { "zotlit-attachment": "SHRDKEY2" };
    expect(report.restored).toMatchObject({ kept });
    expect(report.sameFile).toMatchObject({ kept });
    expect(report.otherFile).not.toHaveProperty("kept");
  },
  120_000,
);
