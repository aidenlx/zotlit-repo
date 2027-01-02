import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { TextSelectionReport } from "./__fixtures__/text-selection.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("selects the words under a finger, moves the ends, and leaves the menus and the selection of the system alone", async () => {
  const report = (await runInElectron({
    entry: resolve(
      import.meta.dirname,
      "__fixtures__/text-selection.browser.ts",
    ),
    name: "pdfReaderTextSelectionTrial",
    marker: "PDF_READER_TEXT_SELECTION_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 240_000,
  })) as TextSelectionReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  const {
    turned,
    columns,
    besideLineEnd,
    bracket,
    fromEdge,
    systemEdge,
    menus,
    onHighlight,
    fileReplacedBehindAnotherTab,
    ...gestures
  } = report;
  expect(gestures).toEqual({
    sentences: {
      selections: [
        "And the next.",
        "A claim with its source [16].",
        "A claim with its",
        "mass",
      ],
      noticesAtRelease: [0, 1],
    },
    word: "resume",
    wordAgain: "naive",
    whileDragging: null,
    dragged: "and the Fox",
    whileMovingEnd: "adjusting",
    movedEnd: "and the Fox.",
    crossed: "The fox",
    afterLostTouch: "foxes",
    inEmptySpace: "foxes",
    scrolled: "foxes",
    pinched: "foxes",
    tapped: null,
    strip: { whileDragging: false, afterLift: true, whileMovingEnd: false },
    mouse: "foxes are",
    clickAllowedAfter: { longPress: false, movedEnd: false, tap: true },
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
    handlesUnderStrip: 0,
  });
  expect(besideLineEnd).toEqual({
    pastStamp:
      "another wide line that is as wide as the whole column short right end. Stamp that runs up the margin of the page Another page begins",
    droppedByStamp:
      "Stamp that runs up the margin of the page Another page begins",
    grabbedAgain:
      "another wide line that is as wide as the whole column short right end. Stamp that runs up the margin of the page Another page begins",
    pastShortLine: "Second column starts",
    byNextColumn: "end.",
    besideStamp: "Stamp that runs up the margin",
    onTurnedPage:
      "more. Running header of a page with a wide table  Table of the numbers that need a wide page First row",
    pressedByStamp: "short",
  });
  expect(bracket).toEqual({
    forward: "claim with its source [16]",
    backward: "claim with its source [16]",
  });
  const wholeLine = {
    text: "that is as wide as the whole column",
    scrolled: 0,
  };
  expect(fromEdge).toEqual({
    alongTopLine: wholeLine,
    alongLastLine: wholeLine,
    backToLastLine: wholeLine,
    upScrolls: true,
    downScrolls: true,
  });
  expect(systemEdge).toEqual({
    startClear: true,
    startMovedIn: "goes",
    endClear: true,
    endMovedIn: "another",
    leavesWithText: true,
  });
  expect(menus).toEqual({
    afterSelecting: 0,
    copied: "resume",
    more: ["search-words", "copy-as-quote", "copy-selection-link"],
    link: expect.stringMatching(
      /#page=1&exact=resume&.*&selection=3,5,3,11\|p\.\u00a0i · resume\]\]$/u,
    ) as unknown,
    quoted: expect.stringContaining(
      "chrome.pdf#page=1&exact=resume&prefix=",
    ) as unknown,
    onAnnotation: ["copy-annotation-link"],
    selectedOnAnnotation: null,
    saidAfterCopy: true,
  });
  expect(onHighlight).toEqual({
    held: "sentence",
    cardAfterHold: false,
    heldAgain: {
      selected: "sentence",
      menu: [
        "copy",
        "copy-as-quote",
        "copy-selection-link",
        "copy-annotation",
        "copy-annotation-link",
      ],
      card: false,
    },
    dragged: "highlighted sentence",
    adjusted: "sentence",
    keptByTap: "sentence",
    cardAfterKeptTap: false,
    tapped: null,
    cardAfterTap: true,
    cardStaysAfterSecondTap: true,
  });
  expect(fileReplacedBehindAnotherTab).toEqual({
    chosen: "resume",
    left: null,
    takesBack: { before: true, after: false },
    takesEscape: false,
  });
}, 270_000);
