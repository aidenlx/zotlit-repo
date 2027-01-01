import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { TabStopsReport } from "./__fixtures__/tab-stops.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("goes with Tab from the page to its links in view, then to the reader's controls, and back to a page with a focus ring, while the page stays", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/tab-stops.browser.ts"),
    name: "pdfReaderTabStopsTrial",
    marker: "PDF_READER_TAB_STOPS_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as TabStopsReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

  expect(report.textLayersAtPage20).toContain(1);
  const stay = { pageIndex: 19, moved: 0 };
  expect(report.forward).toEqual([
    { at: "page 20: https://example.com/in-view", ...stay },
    { at: "display", ...stay },
  ]);
  expect(report.back).toEqual([
    { at: "page 20: https://example.com/in-view", ...stay },
    { at: "scroller", ...stay },
  ]);
  expect(report.ring).toEqual({
    opened: "none",
    tabbed: "2px solid",
    pxAboveBar: 0,
  });
  expect(report.secondPage).toEqual([
    { at: "page 2: https://example.com/second", pageIndex: 1, moved: 0 },
    { at: "display", pageIndex: 1, moved: 0 },
  ]);
}, 90_000);
