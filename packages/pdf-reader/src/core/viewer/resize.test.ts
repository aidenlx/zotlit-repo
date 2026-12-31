import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { ResizeReport } from "./resize.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "draws the pages that a larger reader shows, shows the same place of an embed after it left its note and came back, and fits the pages once at the edge of a scrollbar",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "resize.browser-test.ts"),
      name: "pdfReaderResizeTrial",
      marker: "PDF_READER_RESIZE_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 90_000,
    })) as ResizeReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    const painted = { settled: "settled", painted: 4 };
    expect(report.grown).toEqual({ width: painted, fixed: painted });
    for (const { pageIndex, movedPoints } of Object.values(report.returned)) {
      expect(pageIndex).toBe(2);
      expect(movedPoints).toBeLessThan(2);
    }
    const still = { settled: "settled", changes: 0, sideways: 0 };
    expect(report.fitted).toMatchObject({
      width: still,
      embed: still,
      height: { settled: "settled", changes: 0 },
    });
  },
  120_000,
);
