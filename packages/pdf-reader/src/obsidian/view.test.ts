import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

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

it.skipIf(!testElectron)(
  "shows the source offered to its leaf, keeps it through a state with no offer, replaces it on a new offer, and closes a leaf that has no source",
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

    expect(report.source).toEqual({
      offered: {
        title: "first.pdf",
        header: "first.pdf",
        close: false,
        shown: "first.pdf",
        log: ["mount:first.pdf"],
      },
      kept: {
        title: "first.pdf",
        header: "first.pdf",
        close: false,
        shown: "first.pdf",
        log: [],
      },
      replaced: {
        title: "second.pdf",
        header: "second.pdf",
        close: false,
        shown: "second.pdf",
        log: ["release:first.pdf", "mount:second.pdf"],
      },
      fresh: {
        title: "PDF",
        header: "",
        close: true,
        shown: null,
        log: [],
      },
    });
  },
  120_000,
);
