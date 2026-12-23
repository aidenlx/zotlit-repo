import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { TextSelectionReport } from "./text-selection.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "selects the words under a finger, moves the ends, and leaves the menus and the selection of the system alone",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "text-selection.browser-test.ts"),
      name: "pdfReaderTextSelectionTrial",
      marker: "PDF_READER_TEXT_SELECTION_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 120_000,
    })) as TextSelectionReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });
    const { turned, columns, menus, ...gestures } = report;
    expect(gestures).toEqual({
      word: "resume",
      wordAgain: "naive",
      whileDragging: null,
      dragged: "and the Fox",
      movedEnd: "and the Fox.",
      crossed: "The fox",
      afterLostTouch: "foxes",
      inEmptySpace: "foxes",
      scrolled: "foxes",
      pinched: "foxes",
      tapped: null,
      mouse: "foxes are",
      atEdge: { lastLine: true, scrollsOn: false },
      nextPage: {
        text: "foxes are not a fox Visit the project page Go to page three Methods",
        pages: [0, 1],
      },
      native: "",
    });
    expect(turned.got).toBe(turned.wanted);
    expect(turned.offBy).toBeLessThan(3);
    expect(columns).toEqual({
      endsAboveStart: true,
      handlesUnderBar: 0,
      overCoveredSpace: false,
    });
    expect(menus).toEqual({
      afterSelecting: 0,
      copied: "resume",
      more: ["copy", "copy-as-quote", "copy-selection-link"],
      link: "[[pdf-reader/chrome.pdf#page=1&selection=3,5,3,11|chrome, page 1]]",
      onAnnotation: ["copy-annotation-link"],
      selectedOnAnnotation: null,
      barWithOtherControls: false,
      barAfter: true,
    });
  },
  150_000,
);
