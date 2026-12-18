import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { RangedReport } from "./ranged.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "opens a ranged source and shows its first and last pages from a few reads, with no read while idle; a failed read fails the load as unreadable and leaves no rejection unhandled, a disposal during a read delivers nothing, a watched source loads again at its new size, the document gives the whole file from its ranges, and a read that fails after the load shows the error, also before the reader shows the document, except a change that the watcher reloads, which logs no warning",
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
    expect(report.unreadable).toEqual({
      outcome: "unreadable",
      unhandled: [],
    });
    expect(report.disposedDuringRead).toEqual({
      outcome: "engine-disposed",
      delivered: 0,
      errors: [],
    });
    expect(report.watched).toEqual({ before: 3, after: 5 });
    expect(report.surplus).toBe("unreadable");
    expect(report.wholeBytes).toBe(true);
    expect(report.lateFailure).toEqual({
      outcome: "unreadable",
      warnings: 1,
      failedReads: 1,
      painted: null,
      overlay: "unreadable",
    });
    expect(report.lateChangeUnwatched).toEqual({
      outcome: "unreadable",
      warnings: 1,
      failedReads: 1,
      painted: null,
      overlay: "unreadable",
    });
    expect(report.earlyFailure).toEqual({
      outcome: "unreadable",
      overlay: "unreadable",
    });
    expect(report.logs).toEqual({
      opened: [
        "debug document Waiting until the reader is visible",
        "debug document The reader is visible",
        "debug engine Started to load a PDF",
        "debug engine Asked the source for its first range [0, 131072)",
        "debug engine The source gave its first range [0, 131072)",
        "debug engine Started the pdf.js worker",
        "debug engine Asked pdf.js to load a PDF",
        "debug engine pdf.js asked for its first range [0, 131072)",
        "debug engine Gave pdf.js its first range [0, 131072)",
        "debug engine Loaded a PDF",
        "debug document Reading the page labels",
        "debug document Laying out the pages",
        "debug document Opened a PDF",
      ],
      reloaded: [
        "debug document The source changed, so the reader loads it again",
        "debug engine Started to load a PDF",
      ],
      hung: [
        "debug engine Started to load a PDF",
        "debug engine Asked the source for its first range [0, 131072)",
        "debug engine Started the pdf.js worker",
        "debug engine Asked pdf.js to load a PDF",
        "debug engine pdf.js asked for its first range [0, 131072)",
      ],
      failedRanges: [
        "debug engine A read of a range failed [0, 131072)",
        expect.stringMatching(
          /^debug engine A read of a range failed \[\d+, \d+\)$/,
        ),
      ],
      waitsForReload: [
        "debug document A read found the PDF changed, so the reader waits for the source to reload it",
      ],
    });
    expect(report.lateChange).toEqual({
      outcome: "still ready",
      warnings: 0,
      failedReads: 1,
      painted: false,
      overlay: null,
    });
  },
  90_000,
);
