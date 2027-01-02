import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { PageLineReport } from "./__fixtures__/page-line.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("goes through the paper with the line at the side and at the foot, and to a page with the panel of the page number", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/page-line.browser.ts"),
    name: "pdfReaderPageLineTrial",
    marker: "PDF_READER_PAGE_LINE_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 90_000,
  })) as PageLineReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  const last = { pageIndex: 2, atEnd: true };
  expect(report).toEqual({
    side: {
      start: "Page i",
      pressOnThumbMoves: 0,
      pulledToEnd: last,
      end: "Page 2, Methods",
      ring: "2px solid",
      keys: [0, 1, 2, 1, 2],
      wheel: { moved: -100, zoomTakesCtrl: true, scale: 1.1 },
    },
    panel: {
      fieldHasFocus: true,
      label: 1,
      focusOnPaper: true,
      movedByNothingTyped: 0,
      focusOnPaperAfterEscape: true,
      unknown: { pageIndex: 1, answer: "There is no page 99" },
      placeInFile: 2,
      links: ["[[document.pdf#page=2|chrome, page 2]]"],
    },
    foot: {
      tappedPast: 1,
      pulledToEnd: last,
      workInAFrame: { writes: 1, readsAfterWrite: false, writesOnResize: 1 },
      knobAtEnds: [0, 50, 100, 0, 50, 100].map((percent) => ({
        percent,
        pastPane: 0,
        reached: true,
      })),
      ring: "2px solid",
      paperUpToTheLine: true,
      roomUnderTarget: 25,
      fitsAFinger: [true, true],
      goWithNoEnter: 1,
      noticeAboveTheLine: true,
    },
    row: {
      label: 1,
      answerToNothing: "",
      countIsCut: false,
      pageInFileIsCut: false,
      focusOnPaper: { afterGo: true, afterClose: true },
    },
    hover: { text: "i", opens: false },
  });
}, 120_000);
