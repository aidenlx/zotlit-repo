import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";

import type { SurroundingsReport } from "./__fixtures__/surroundings.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it("follows the size and the place of the pane, what covers its lower end, the pointer in use, and the way behind another tab and back", async () => {
  const report = (await runInElectron({
    entry: resolve(import.meta.dirname, "__fixtures__/surroundings.browser.ts"),
    name: "pdfReaderSurroundingsTrial",
    marker: "PDF_READER_SURROUNDINGS_RESULT",
    plugins: [binaryAssets],
    alias: readerAlias,
  })) as SurroundingsReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  expect(report).toEqual({
    wide: { form: "wide", coveredPx: 30 },
    narrow: { form: "narrow", coveredPx: 75 },
    inAnotherPlace: { form: "wide", coveredPx: 0 },
    phone: { form: "phone", coveredPx: 111 },
    onItsSide: { form: "side", coveredPx: 111 },
    withKeyboard: { form: "phone", coveredPx: 361 },
    searchClearsKeyboard: true,
    paneJustEndsAboveKeyboard: { form: "phone", coveredPx: 81 },
    withKeyboardButton: { form: "phone", coveredPx: 133 },
    embed: { form: "wide", coveredPx: 0 },
    input: { finger: "finger", mouseAtOnce: "finger", mouseLater: "mouse" },
    rootSaysTouch: { desktop: false, phone: true },
    link: {
      behindAnotherTab: { marked: false, said: false },
      inFront: { marked: true, said: true },
    },
  });
}, 60_000);
