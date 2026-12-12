import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { OpenTabReport } from "./open-tab.browser-test.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "open-tab.browser-test.ts");

it.skipIf(!testElectron)(
  "shows the tab that an active open goes into, so its PDF loads, and loads a background open only once its tab is shown",
  async () => {
    const report = (await runInElectron({
      entry,
      name: "pdfReaderOpenTabTrial",
      marker: "PDF_READER_OPEN_TAB_RESULT",
      plugins: [binaryAssets, obsidianSetup(entry)],
      alias: { ...readerAlias, ...obsidianStandIn },
      timeoutMs: 60_000,
    })) as OpenTabReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.activeHidden).toEqual({
      outcome: "ready",
      shown: true,
      read: true,
    });
    expect(report.background).toEqual({
      readWhileHidden: false,
      shownByOpen: false,
      outcome: "ready",
    });
  },
  90_000,
);
