import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { PopoverReport } from "./__fixtures__/popover.browser.ts";

import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

const entry = resolve(import.meta.dirname, "__fixtures__/popover.browser.ts");

it("stands where the reader places it, follows its area, stays open when the reader refuses to close it, gives the focus back once closed, and closes the Display panel for a press on the paper but not for one inside", async () => {
  const report = (await runInElectron({
    entry,
    name: "pdfReaderPopoverTrial",
    marker: "PDF_READER_POPOVER_RESULT",
    plugins: [binaryAssets, obsidianSetup(entry)],
    alias: { ...readerAlias, ...obsidianStandIn },
    timeoutMs: 60_000,
  })) as PopoverReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });

  expect(report).toEqual({
    opened: { boxes: [230, 160, 120, 40], focused: true },
    moved: { boxes: [230, 80, 120, 40] },
    openAfterRefusal: true,
    closed: { open: false, focusBack: true, openAfterReposition: false },
    calls: ["escape", "escape", "hidden"],
    displayPanel: {
      openAfterPressInside: true,
      openAfterPressOnPaper: false,
    },
  });
}, 90_000);
