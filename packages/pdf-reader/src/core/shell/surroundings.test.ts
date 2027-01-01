import { resolve } from "node:path";
import { beforeAll, expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { SurroundingsReport } from "./__fixtures__/surroundings.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

let report: SurroundingsReport;

beforeAll(async () => {
  report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/surroundings.browser.ts"),
    name: "pdfReaderSurroundingsTrial",
    marker: "PDF_READER_SURROUNDINGS_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  })) as SurroundingsReport;
}, 150_000);

it("keeps the selected match in the pane above the bar and keyboard when the pane shrinks just before Find next", () => {
  const { top, bottom, paneTop, visibleBottom } = report.match;
  expect(top).toBeGreaterThanOrEqual(paneTop + 1);
  expect(bottom).toBeLessThanOrEqual(visibleBottom);
});

it("follows the size and the place of the pane, what covers its lower end, the pointer in use, and the way behind another tab and back", () => {
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  expect(report).toMatchObject({
    wide: { form: "wide", coveredPx: 30 },
    narrow: { form: "narrow", coveredPx: 75 },
    inAnotherPlace: { form: "wide", coveredPx: 0 },
    phone: { form: "phone", coveredPx: 111 },
    onItsSide: { form: "side", coveredPx: 111 },
    withKeyboard: { form: "phone", coveredPx: 361 },
    searchClearsKeyboard: true,
    paneJustEndsAboveKeyboard: { form: "phone", coveredPx: 81 },
    withKeyboardButton: { form: "phone", coveredPx: 133 },
    embed: { form: "wide", coveredPx: 30 },
    input: { finger: "finger", mouseAtOnce: "finger", mouseLater: "mouse" },
    rootSaysTouch: { desktop: false, phone: true },
    link: {
      behindAnotherTab: { marked: false, said: false },
      inFront: { marked: true, said: true },
    },
  });
});

it("ends the paper before the 20px vertical scrollbar of a 400px embed at x=10", () => {
  expect(report.scrollbar).toBe(390);
});

it("measures the same paper in window coordinates on a half-scale Canvas", () => {
  expect(report.canvas).toBe(200);
});

it("cuts an overhanging embed at the 30px strip covering the window bottom", () => {
  expect(report.clipped).toBe(30);
});

it("clips a Canvas node at 1.5× to the workspace pane on all four sides", () => {
  expect(report.enlarged).toEqual({
    left: 60,
    top: 40,
    right: 400,
    bottom: 460,
  });
});
