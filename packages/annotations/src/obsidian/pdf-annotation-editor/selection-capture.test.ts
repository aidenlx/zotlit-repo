import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";
import { obsidianSetup, obsidianStandIn } from "@zotlit/pdf-reader/test/vite";

import type { SelectionCaptureReport } from "./__fixtures__/selection-capture.browser.ts";
import type { ClientBox } from "./selection-capture.ts";
import { pdfRectsOf } from "./selection-capture.ts";

const SCALE = 1.5;
const PAGE_HEIGHT = 792;
const PAGE_WIDTH = 612;
const UPRIGHT = [SCALE, 0, 0, -SCALE, 0, PAGE_HEIGHT * SCALE];
const TURNED_ORIGIN = { x: 24, y: 36 };
const QUARTER_TURN = [
  0,
  SCALE,
  SCALE,
  0,
  -TURNED_ORIGIN.y * SCALE,
  -TURNED_ORIGIN.x * SCALE,
];
const PAGE: ClientBox = {
  left: 20,
  top: 0,
  right: 20 + PAGE_WIDTH * SCALE,
  bottom: PAGE_HEIGHT * SCALE,
};

const rounded = (rects: readonly (readonly number[])[]) =>
  rects.map((rect) => rect.map((value) => Math.round(value * 1e3) / 1e3));

it("gives the rectangle that Zotero stores for a box on the page", () => {
  const stored = [58.054, 601.98, 211.489, 610.112] as const;
  const [x1, y1, x2, y2] = stored;
  const box = {
    left: PAGE.left + x1 * SCALE,
    top: (PAGE_HEIGHT - y2) * SCALE,
    right: PAGE.left + x2 * SCALE,
    bottom: (PAGE_HEIGHT - y1) * SCALE,
  };
  expect(rounded(pdfRectsOf(PAGE, UPRIGHT, [box]))).toEqual([[...stored]]);
});

it("cuts a box at the edges of the page, and drops one that is off the page", () => {
  const corner = {
    left: PAGE.left - 500,
    top: PAGE.top - 500,
    right: PAGE.left + 100 * SCALE,
    bottom: PAGE.top + 100 * SCALE,
  };
  const above = { ...corner, bottom: PAGE.top };
  expect(rounded(pdfRectsOf(PAGE, UPRIGHT, [corner, above]))).toEqual([
    [0, PAGE_HEIGHT - 100, 100, PAGE_HEIGHT],
  ]);
});

it("reads a turned page whose box has an origin of its own through the same inverse", () => {
  const page = {
    left: 0,
    top: 0,
    right: PAGE_HEIGHT * SCALE,
    bottom: PAGE_WIDTH * SCALE,
  };
  const box = {
    left: 20 * SCALE,
    top: 10 * SCALE,
    right: 40 * SCALE,
    bottom: 30 * SCALE,
  };
  expect(rounded(pdfRectsOf(page, QUARTER_TURN, [box]))).toEqual([
    [34, 56, 54, 76],
  ]);
});

it("reads a native selection of the text layers of two pages", async () => {
  const entry = resolve(
    import.meta.dirname,
    "__fixtures__/selection-capture.browser.ts",
  );
  const report = (await runInElectron({
    entry,
    name: "selectionCaptureTrial",
    marker: "SELECTION_CAPTURE_RESULT",
    plugins: [obsidianSetup(entry)],
    alias: obsidianStandIn,
  })) as SelectionCaptureReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

  expect(report.onePage).toEqual([
    { pageIndex: 0, start: 4, end: 17, chosen: "ntific visual" },
  ]);
  expect(report.twoPages).toEqual([
    { pageIndex: 1, start: null, end: 11 },
    { pageIndex: 0, start: 2, end: null },
  ]);
  expect(report.boxes).toHaveLength(1);
  expect(report.boxes[0]).toEqual(report.textBox);
  expect(report.wholePageBoxes).toEqual(report.spanTextBoxes);
  expect(report.rects).toHaveLength(3);
  expect(report.rects).toEqual(report.rectsOfBoxes);
  expect(report.pageBox).toEqual(report.insideBorder);
  expect(report.withNoTextLayer).toEqual([]);
}, 60_000);
