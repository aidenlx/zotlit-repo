import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { PlaceReport } from "./__fixtures__/place.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("stays at the page of a link that is wider than the pages beside it, also while the pane changes its width, and fits that page; keeps the scroll of a popup for the keyboard", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/place.browser.ts"),
    name: "pdfReaderPlaceTrial",
    marker: "PDF_READER_PLACE_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as PlaceReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

  const { jump, narrowed, widened, movedAfterPopupScroll } = report;
  for (const landing of [jump, narrowed, widened]) {
    expect(landing.pageIndex).toBe(1);
    expect(landing.movedPoints).toBeLessThan(2);
  }
  expect(narrowed.fittedWidth).toBeCloseTo(792, 0);
  expect(widened.fittedWidth).toBeCloseTo(792, 0);
  expect(movedAfterPopupScroll).toBe(0);
}, 90_000);
