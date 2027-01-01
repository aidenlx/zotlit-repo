import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { DisplayReport } from "./__fixtures__/display.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "chooses a fit and the zoom in the Display panel, closes it with Escape, Back and a press outside, keeps it in a narrow pane, takes it to another window, closes it when its reader moves, fits the page above the bar, and shows it in the sheet of a phone",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/display.browser.ts"),
      name: "pdfReaderDisplayTrial",
      marker: "PDF_READER_DISPLAY_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 90_000,
    })) as DisplayReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });
    expect(report).toEqual({
      keys: {
        reachedByArrow: "Whole page",
        zoomAfterEnter: "page-fit",
        pressed: ["Whole page", "Single page"],
        open: true,
      },
      zoom: { zoomedIn: true, backOut: true, percent: "page-width" },
      closedBy: { escape: true, back: true, outside: true },
      narrow: { pane: [408, 681], panel: [416, 673] },
      moved: { leftBehind: false, inTheNewWindow: true },
      closedByATransform: true,
      focus: ["display", "display"],
      fits: {
        "Whole page": { inside: true, fillsTheRoom: true },
        "Fit height": { inside: true, fillsTheRoom: true },
      },
      covered: {
        fitsAboveABar: true,
        keyboard: {
          keepsTheFit: true,
          keepsItAtANewSize: true,
          fitsOnceClosed: true,
          fitsAPaneThatItLeftAsItWas: true,
        },
      },
      goneWithTheReader: true,
      phone: { inSheet: true, themed: [false, true], closed: true },
      reports: 0,
    });
  },
  120_000,
);
