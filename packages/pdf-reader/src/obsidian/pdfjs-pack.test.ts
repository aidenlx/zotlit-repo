import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { PdfjsPackReport } from "./__fixtures__/pdfjs-pack.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "reads the PDF.js worker, a CJK cMap and the standard fonts from a Resource Pack once, and tells when the pack is damaged",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/pdfjs-pack.browser.ts"),
      name: "pdfReaderPdfjsDataTrial",
      marker: "PDF_READER_PDFJS_DATA_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 60_000,
    })) as PdfjsPackReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.packReads).toBe(1);
    expect(report.cjkText).toBe("示例示示示例文字用于复现表单对象");
    expect(report.packageRequests).toEqual(
      expect.arrayContaining(["FoxitDingbats.pfb", "FoxitSymbol.pfb"]),
    );
    expect(report.pixels.inked).toBeGreaterThan(20_000);
    expect(report.pixels.differing).toBe(0);
    expect(report.fetches).toEqual([]);
    expect(report.outdated).toBe("entry-older");
    expect(report.damaged).toBe("pdfjs-data");
  },
  90_000,
);
