import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { DisplayReport } from "./display.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "chooses a fit in the Display panel with the arrow keys, keeps the panel open, and shows it in the sheet of a phone",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "display.browser-test.ts"),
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
      goneWithTheReader: true,
      phone: { inSheet: true, themed: [false, true], closed: true },
      reports: 0,
    });
  },
  120_000,
);
