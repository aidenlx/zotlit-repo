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

it("scrolls by the page finger alone when a thumb landed on the bar first", () => {
  showReport();
  expect(report.thumbFirst).toEqual([
    { distance: 120, scaleFactor: 1 },
    { distance: 120, scaleFactor: 1 },
  ]);
});

it("leaves the gesture to the browser when the second finger rests, moves too late or is beside the reader", () => {
  showReport();
  const events = expect.stringMatching(/mm$/) as string;
  const scroll = { scaleFactor: 1, events };
  expect(report.scrolls).toEqual({
    thumbRests: scroll,
    thumbSlipsLater: scroll,
    besideTheReader: scroll,
  });
});

it("prevents no event of a scroll on iOS, which would then not scroll at all", () => {
  showReport();
  const { scaleFactor, events } = report.thumbRestsOnIos;
  expect(scaleFactor).toBe(1);
  expect(events).toMatch(/^ssm+$/);
});

it("gives the page its next press after a pinch from the bar", () => {
  showReport();
  expect(report.pressAfterAPinch).toBe(true);
});
