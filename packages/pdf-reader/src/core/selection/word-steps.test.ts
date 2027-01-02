import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { WordStepsReport } from "./__fixtures__/word-steps.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("chooses words with a mouse or the keyboard, and marks them with one press", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/word-steps.browser.ts"),
    name: "pdfReaderWordStepsTrial",
    marker: "PDF_READER_WORD_STEPS_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
    timeoutMs: 120_000,
  })) as WordStepsReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  expect(report).toEqual({
    drag: {
      whileDragging: "adjusting",
      stripWhileDragging: false,
      words: "resume",
      stripAfterLift: true,
      afterCollapse: null,
    },
    keyboard: ["adjusting", "resume"],
    twoPages: [0, 1],
    page: [1],
    keys: {
      marked: ["resume #5fb236"],
      stripAfterMark: false,
      selectionAfterMark: "",
      ignored: [],
    },
    underlines: {
      key: { underlined: ["resume"], words: null, strip: false },
      menu: { underlined: ["resume"], words: null, strip: false },
      refused: { underlined: ["resume"], words: "resume", strip: true },
    },
    failed: { asked: 1, words: "resume", strip: true },
    row: {
      marked: ["resume #ffd400"],
      moved: [],
      colors: 8,
      chosen: ["#ffd400", "#2ea8e5"],
      recolored: ["#2ea8e5"],
      commented: 1,
    },
    form: {
      wide: [
        "selection-comment",
        "selection-copy",
        "selection-more",
        "selection-close",
      ],
      chosen: ["#ffd400", "#2ea8e5"],
      recolored: ["#2ea8e5"],
      off: [false, false],
    },
    grip: { clear: true, overLine: true, wordsHidden: false },
    foot: { beside: true, hidden: false },
    open: [8, 8],
    sentence: [
      true,
      false,
      "Replication is the cornerstone of a cumulative science [1]. #5fb236",
    ],
    copies: [
      "visualization would",
      "visualization would",
      "visualization would",
      "visualization would",
    ],
    alone: ["selection-copy", "selection-more", "selection-close"],
    blocked: ["selection-help", "selection-copy", "selection-close"],
    reports: 0,
  } satisfies WordStepsReport);
}, 150_000);
