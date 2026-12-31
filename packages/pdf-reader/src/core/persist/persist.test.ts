import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { PersistReport } from "./__fixtures__/persist.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

let persistRun: Promise<PersistReport> | null = null;

const trial = async () => {
  persistRun ??= runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/persist.browser.ts"),
    name: "pdfReaderPersistTrial",
    marker: "PDF_READER_PERSIST_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 90_000,
  }) as Promise<PersistReport>;
  const report = await persistRun;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  return report;
};

it.skipIf(!testElectron)(
  "reopens a file at its page with its spread, keeps the tab and width of the list and the theme for every view, resets the zoom to fit width, and saves the position of a scroll while the view stays open",
  async () => {
    const report = await trial();

    const list = { panel: "outline", width: 220 };
    const sidebar = { ...list, open: false };
    expect(report.before).toMatchObject({
      spread: "odd",
      sidebar: { ...list, open: true },
      zoom: 1.5,
      scale: 1.5,
      themed: true,
    });
    expect(report.before.pageIndex).toBeGreaterThanOrEqual(4);
    const anyNumber: unknown = expect.any(Number);
    expect(report.reopened).toEqual({
      pageIndex: report.before.pageIndex,
      spread: "odd",
      sidebar,
      zoom: "page-width",
      themed: true,
      rootThemed: true,
      top: anyNumber,
    });
    expect(Math.abs(report.reopened.top - report.before.top)).toBeLessThan(2);
    expect(report.stored).toMatchObject({
      pageIndex: report.before.pageIndex,
      spread: "odd",
    });
    expect(
      Math.abs((report.stored as { top: number }).top - report.before.top),
    ).toBeLessThan(2);
    expect(report.otherFile).toEqual({
      spread: "none",
      sidebar,
      pageIndex: 0,
    });
    expect(report.embed).toMatchObject({
      spread: "none",
      sidebarOpen: false,
      positionsAfter: 0,
    });
    expect(report.twoViews).toEqual({ pageIndex: 4 });
    expect(Math.abs(report.scrolled.stored - report.scrolled.top)).toBeLessThan(
      2,
    );
  },
  120_000,
);

it.skipIf(!testElectron)(
  "returns to a file from Back or Forward at the zoom and the place inside the page that the history entry holds, whatever position the reader kept for the file; a link to the page and a fresh open still show it at fit width",
  async () => {
    const { returns } = await trial();
    const { left } = returns;
    expect(left).toMatchObject({ pageIndex: 1, zoom: 1.6 });
    expect(left.pageTop - left.top).toBeGreaterThan(20);
    for (const back of [
      returns.returned,
      returns.keptElsewhere,
      returns.unkept,
    ]) {
      expect(back).toMatchObject({ pageIndex: 1, zoom: 1.6 });
      expect(Math.abs(back.top - left.top)).toBeLessThan(2);
    }
    expect(returns.opened).toMatchObject({ pageIndex: 1, zoom: "page-width" });
    expect(Math.abs(returns.opened.top - left.top)).toBeLessThan(2);
    expect(returns.aimed).toMatchObject({ pageIndex: 1, zoom: "page-width" });
    expect(Math.abs(returns.aimed.top - returns.aimed.pageTop)).toBeLessThan(2);
  },
  120_000,
);
