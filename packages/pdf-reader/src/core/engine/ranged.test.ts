import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { RangedReport } from "./ranged.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "opens a ranged source and shows its first and last pages from a few reads, with no read while idle; a failed read fails the load as unreadable, and a disposal during a read delivers nothing",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "ranged.browser-test.ts"),
      name: "pdfReaderRangedTrial",
      marker: "PDF_READER_RANGED_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 60_000,
    })) as RangedReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.size).toBeGreaterThan(20_000_000);
    expect(report.pages).toBe(1000);
    expect(report.firstPage.reads).toBeLessThanOrEqual(9);
    expect(report.firstPage.bytes).toBeLessThan(report.size * 0.02);
    expect(report.idle).toEqual({ reads: 0, bytes: 0 });
    expect(report.lastPage.reads).toBeGreaterThan(report.firstPage.reads);
    expect(report.lastPage.bytes).toBeLessThan(report.size * 0.05);
    expect(report.unreadable).toBe("unreadable");
    expect(report.disposedDuringRead).toEqual({
      outcome: "engine-disposed",
      delivered: 0,
      errors: [],
    });
  },
  90_000,
);
