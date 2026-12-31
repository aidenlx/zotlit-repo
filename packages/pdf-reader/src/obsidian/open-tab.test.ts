import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { OpenTabReport } from "./__fixtures__/open-tab.browser.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "__fixtures__/open-tab.browser.ts");

it.skipIf(!testElectron)(
  "shows the tab that an active open goes into, so its PDF loads; loads a PDF asked for in a hidden tab once the PDF in front is no longer on its way to its first page, up to its own first page, which draws with no answer from the network once the tab is shown, and holds none of its images till then; stops its reads when the hidden tab closes, and draws it after Try again when a read failed there; and reads a file of the vault in a hidden tab, but not in a hidden embed",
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
      readWhileHidden: true,
      shownByOpen: false,
      outcome: "ready",
    });
    expect(report.hiddenBeforeAnswer).toEqual({
      waiting: 0,
      readWhileHidden: true,
      drawnWithNoNetwork: true,
    });
    expect(report.hiddenAtPage3).toEqual({
      waiting: 2,
      readWhileHidden: true,
      drawnWithNoNetwork: true,
    });
    expect(report.sourceAtPage3).toBe(2);
    expect(report.threeInARow).toEqual({
      hiddenReadsWhileFrontLoads: [0, 0],
      hiddenWaiting: [0, 0],
    });
    const loadsAfterFront = { hiddenReadsWhileFrontLoads: 0, hiddenWaiting: 0 };
    expect(report.frontEnds).toEqual({
      left: loadsAfterFront,
      closed: loadsAfterFront,
      failed: loadsAfterFront,
      gone: loadsAfterFront,
      password: loadsAfterFront,
      canvas: loadsAfterFront,
    });
    expect(report.frontTriesAgain).toEqual({
      hiddenWaitingWhileFrontStalls: 0,
      ...loadsAfterFront,
    });
    expect(report.imagesHeldWhileHidden).toBe(0);
    expect(report.closedWhileHidden).toEqual({ asked: true, allAborted: true });
    expect(report.failedWhileHidden).toEqual({
      status:
        "Some pages could not be loaded. Check your internet connection and try again.",
      drawnAfterRetry: true,
    });
    expect(report.vaultReadsWhileHidden).toEqual({ view: 1, embed: 0 });
  },
  90_000,
);
