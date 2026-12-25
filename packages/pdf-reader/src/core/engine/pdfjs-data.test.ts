import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { PdfjsDataReport } from "./pdfjs-data.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "reads CJK text through an embedded cMap and draws the standard fonts from the embedded font files as from the files of the package, with no fetch",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "pdfjs-data.browser-test.ts"),
      name: "pdfReaderPdfjsDataTrial",
      marker: "PDF_READER_PDFJS_DATA_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 60_000,
    })) as PdfjsDataReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.cjkText).toBe("示例示示示例文字用于复现表单对象");
    expect(report.packageRequests).toEqual(
      expect.arrayContaining(["FoxitDingbats.pfb", "FoxitSymbol.pfb"]),
    );
    expect(report.pixels.inked).toBeGreaterThan(20_000);
    expect(report.pixels.differing).toBe(0);
    expect(report.fetches).toEqual([]);
  },
  90_000,
);
