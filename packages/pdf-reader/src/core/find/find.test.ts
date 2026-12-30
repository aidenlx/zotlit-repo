import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { FindReport } from "./find.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "finds with each option, wraps next and previous, caps the count at 1000, and keeps the options",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "find.browser-test.ts"),
      name: "pdfReaderFindTrial",
      marker: "PDF_READER_FIND_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 120_000,
    })) as FindReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });

    expect(report.opened).toEqual({ focused: true });
    expect(report.phases).toEqual(
      expect.arrayContaining(["idle", "pending", "found", "not-found"]),
    );
    expect(report.fox).toEqual({ current: 1, total: 4, capped: false });
    expect(report.highlights).toBeGreaterThanOrEqual(4);
    expect(report.cycle).toEqual([2, 3, 4, 1]);
    expect(report.back).toBe(4);
    expect(report.composing).toEqual({ open: true, next: 1 });
    expect(report.whole?.total).toBe(3);
    expect(report.caseAndWhole?.total).toBe(2);
    expect(report.loose?.total).toBe(2);
    expect(report.strict?.total).toBe(1);
    expect(report.missing).toBe("not-found");
    expect(report.saved).toEqual({
      caseSensitive: true,
      highlightAll: false,
      matchDiacritics: true,
      entireWord: false,
    });
    expect(report.restored).toEqual({
      caseSensitive: true,
      highlightAll: false,
      matchDiacritics: true,
      entireWord: false,
    });
    expect(report.closed).toEqual({
      escape: true,
      open: false,
      highlights: 0,
      again: false,
    });
    expect(report.capped).toMatchObject({ total: 1000, capped: true });
    const stored = {
      caseSensitive: false,
      highlightAll: false,
      matchDiacritics: false,
      entireWord: false,
    };
    const anyNumber: unknown = expect.any(Number);
    expect(report.hash).toEqual({
      open: true,
      query: "sampling",
      highlightAll: false,
      highlights: anyNumber,
      stored,
      storedAfterToggle: { ...stored, caseSensitive: true },
    });
    expect(report.hash.highlights).toBeGreaterThanOrEqual(2);
    expect(report.reloaded.phases).toEqual(
      expect.arrayContaining(["idle", "pending", "found"]),
    );
    expect(report.reloaded.result).toEqual({
      current: 1,
      total: 4,
      capped: false,
    });
    expect(report.reloaded.highlights).toBeGreaterThanOrEqual(4);
    expect(report.otherScript?.total).toBe(24);
    expect(report.overPageEnd).toEqual({
      result: { current: 1, total: 1, capped: false },
      selected: {
        2: "There",
        3: "is a large difference between observing",
      },
    });
    const one = { current: 1, total: 1, capped: false };
    expect(report.pastNotes).toEqual({
      sentence: {
        result: one,
        selected: { 1: "sand past the old", 2: "stone bridge" },
      },
      note: { result: one, selected: { 1: "gauge stood dry" } },
      caption: { result: one, selected: { 2: "weight of the sand" } },
    });
  },
  150_000,
);
