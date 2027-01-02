import { resolve } from "node:path";
import { beforeAll, expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { ZoomReport } from "./__fixtures__/zoom.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

let report: ZoomReport;

beforeAll(async () => {
  report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/zoom.browser.ts"),
    name: "pdfReaderZoomTrial",
    marker: "PDF_READER_ZOOM_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 60_000,
  })) as ZoomReport;
}, 90_000);

const showReport = () =>
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

it("zooms with two fingers also when one starts on the lower bar or a thumb rests there", () => {
  showReport();
  const { onThePage } = report.pinches;
  expect(onThePage.scaleFactor).toBeLessThan(0.7);
  for (const { scaleFactor, events } of Object.values(report.pinches)) {
    expect(scaleFactor).toBeCloseTo(onThePage.scaleFactor, 1);
    expect(events).toMatch(/^s+S?M+$/);
  }
});

it("scrolls by the page finger alone with a thumb on the bar in either order", () => {
  showReport();
  for (const { distance, scaleFactor } of Object.values(report.scrolls)) {
    expect(distance).toBe(120);
    expect(scaleFactor).toBe(1);
  }
});

it("leaves the gesture to the browser when a finger rests outside the reader", () => {
  showReport();
  expect(report.besideTheReader.scaleFactor).toBe(1);
  expect(report.besideTheReader.events).toMatch(/mm$/);
});

it("prevents no event of a scroll on iOS, which would then not scroll at all", () => {
  showReport();
  for (const { scaleFactor, events } of report.thumbRestsOnIos) {
    expect(scaleFactor).toBe(1);
    expect(events).toMatch(/^ssm+$/);
  }
});

it("keeps the paper in place between a column button press and its click", () => {
  expect(report.columns.after).toBe(report.columns.before);
});

it("fits the nearer column after a sideways swipe finishes coasting", () => {
  expect(report.columns.swiped).toBeCloseTo(316, 0);
});

it("stays in the left column when scrolling back up through the paper", () => {
  expect(report.columns.returned.pageIndex).toBe(0);
  expect(report.columns.returned.left).toBeCloseTo(64, 0);
});

it("gives the page its next press after a pinch from the bar", () => {
  showReport();
  expect(report.pressAfterAPinch).toBe(true);
});
