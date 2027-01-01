import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { ZoomReport } from "./__fixtures__/zoom.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("zooms with two fingers also when one is on the lower bar", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/zoom.browser.ts"),
    name: "pdfReaderZoomTrial",
    marker: "PDF_READER_ZOOM_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as ZoomReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  const { onThePage, onTheBar, onAButton } = report;
  expect(onThePage).toBeLessThan(0.7);
  expect(onTheBar).toBeCloseTo(onThePage, 1);
  expect(onAButton).toBeCloseTo(onThePage, 1);
}, 90_000);
