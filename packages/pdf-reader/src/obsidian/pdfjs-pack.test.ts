import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { PdfjsPackReport } from "./pdfjs-pack.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "reads the PDF.js worker, a CJK cMap and the standard fonts from a Resource Pack once, and asks for the pack when it has none",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "pdfjs-pack.browser-test.ts"),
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
    expect(report.prompt).toEqual({
      reason: "pack-absent",
      page: "obsidian://show-plugin?id=zotlit-resources",
      reloaded: true,
    });
  },
  90_000,
);
