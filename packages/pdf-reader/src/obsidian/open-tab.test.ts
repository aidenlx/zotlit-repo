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
  "shows the tab that an active open goes into, so its PDF loads; loads a PDF asked for in a hidden tab once the PDF in front has drawn, up to its first page, which draws with no answer from the network once the tab is shown; stops its reads when the hidden tab closes, and draws it after Try again when a read failed there; and reads nothing for a restored tab or an embed until it is shown, also for a file of the vault",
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
    expect(report.restoredHidden).toEqual({
      readWhileHidden: false,
      outcome: "ready",
    });
    expect(report.threeInARow).toEqual({
      hiddenReadsWhileFrontLoads: [0, 0],
      hiddenWaiting: [0, 0],
    });
    expect(report.frontLeft).toEqual({
      hiddenReadsWhileFrontLoads: 0,
      hiddenWaiting: 0,
    });
    expect(report.closedWhileHidden).toEqual({ asked: true, allAborted: true });
    expect(report.failedWhileHidden).toEqual({
      status:
        "Some pages could not be loaded. Check your internet connection and try again.",
      drawnAfterRetry: true,
    });
    expect(report.vaultReadsWhileHidden).toEqual({
      asked: 1,
      restored: 0,
      embed: 0,
    });
  },
  90_000,
);
